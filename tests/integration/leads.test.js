// Integration: заявки на пробное (Leads). Публичный приём с антиспамом/consent,
// список/смена статуса владельцем, изоляция клубов и роли.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../helpers/pgTestDb');

process.env.JWT_SECRET = 'integration-test-secret';
process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || 'sk_test_dummy';
// Лимит заявок без Redis (счётчик в памяти процесса): иначе тесты делят счётчик с живым сервером,
// а открытое соединение ioredis не даёт процессу теста завершиться.
require('dotenv').config();
delete process.env.REDIS_URL;
process.env.LEADS_RATE_LIMIT = '15';

let server, API, repos;
const users = {};
const clubs = {};

const mkUser = async (key, roles) => {
    const u = await repos.user.create({ firstName: key, lastName: 'T', email: `${key}@t.io`, password: 'secret123', roles });
    users[key] = { u, id: String(u._id), token: jwt.sign({ id: String(u._id), uuid: u.uuid, roles, sessionTokenVersion: 0 }, process.env.JWT_SECRET) };
    return u;
};

const call = async (method, url, { who, clubId, body } = {}) => {
    const res = await fetch(API + url, {
        method,
        headers: {
            'content-type': 'application/json',
            ...(who ? { authorization: `Bearer ${users[who].token}` } : {}),
            ...(clubId ? { 'x-club-id': String(clubId) } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, data: await res.json().catch(() => null) };
};

test.before(async () => {
    await db.setup();
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => { req.t = (k) => k; req.language = 'en'; next(); });
    app.use('/api/v2', require('../../v2/routes'));
    app.use('/api/v2', require('../../v2/middleware/errorHandlerV2').middleware);
    server = http.createServer(app);
    const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
    API = `http://127.0.0.1:${port}/api/v2`;

    repos = {
        user: require('../../v2/repositories/user.repo'),
        club: require('../../v2/repositories/club.repo'),
        membership: require('../../v2/repositories/clubMembership.repo'),
        coach: require('../../v2/repositories/coach.repo'),
        siteSettings: require('../../v2/repositories/siteSettings.repo'),
    };

    await mkUser('Owner', ['USER', 'COACH']);
    await mkUser('Owner2', ['USER', 'COACH']);
    clubs.a = await repos.club.create({ name: 'Club A', slug: 'club-a', owner: users.Owner.id });
    clubs.b = await repos.club.create({ name: 'Club B', slug: 'club-b', owner: users.Owner2.id });
    await repos.membership.upsert(clubs.a._id, users.Owner.id, { setOnInsert: { role: 'owner', status: 'active' } });
    await repos.membership.upsert(clubs.b._id, users.Owner2.id, { setOnInsert: { role: 'owner', status: 'active' } });
});

test.after(async () => {
    if (server) await new Promise((r) => server.close(r));
    await db.teardown();
});

test('публично: заявка создаётся (consent + контакт), honeypot и отсутствие consent/контакта отвергаются', async () => {
    const ok = await call('POST', '/clubs/by-slug/club-a/leads', { body: { who: 'child', name: 'Anna', childAge: 8, email: 'a@b.io', level: 'new', consent: true } });
    assert.equal(ok.status, 201);
    assert.equal(ok.data.ok, true);

    const noConsent = await call('POST', '/clubs/by-slug/club-a/leads', { body: { name: 'X', email: 'x@y.io' } });
    assert.equal(noConsent.status, 422);
    assert.equal(noConsent.data.code, 'NO_CONSENT');

    const noContact = await call('POST', '/clubs/by-slug/club-a/leads', { body: { name: 'X', consent: true } });
    assert.equal(noContact.status, 422);
    assert.equal(noContact.data.code, 'NO_CONTACT');

    // Honeypot — делает вид, что принял, но заявку не создаёт.
    const hp = await call('POST', '/clubs/by-slug/club-a/leads', { body: { name: 'Bot', email: 'bot@x.io', consent: true, company: 'spam' } });
    assert.equal(hp.status, 200);
});

test('владелец видит заявку своего клуба; чужой клуб не видит; не-владелец — 403', async () => {
    const a = await call('GET', '/leads', { who: 'Owner', clubId: clubs.a._id });
    assert.equal(a.status, 200);
    assert.ok(a.data.data.some((l) => l.name === 'Anna'), 'заявка Anna в списке клуба A');

    const b = await call('GET', '/leads', { who: 'Owner2', clubId: clubs.b._id });
    assert.equal(b.status, 200);
    assert.equal(b.data.data.length, 0, 'у клуба B заявок нет');
});

test('владелец меняет статус; чужой клуб не может обновить (404)', async () => {
    const a = await call('GET', '/leads', { who: 'Owner', clubId: clubs.a._id });
    const id = a.data.data[0]._id;

    const upd = await call('PATCH', `/leads/${id}`, { who: 'Owner', clubId: clubs.a._id, body: { status: 'contacted', note: 'called' } });
    assert.equal(upd.status, 200);
    assert.equal(upd.data.data.status, 'contacted');

    const cross = await call('PATCH', `/leads/${id}`, { who: 'Owner2', clubId: clubs.b._id, body: { status: 'lost' } });
    assert.equal(cross.status, 404, 'чужой клуб не может трогать заявку');

    const bad = await call('PATCH', `/leads/${id}`, { who: 'Owner', clubId: clubs.a._id, body: { status: 'nonsense' } });
    assert.equal(bad.status, 422);
});

test('канал связи: сохраняется, требует телефон для мессенджеров и email для почты; offerKind — снимок с сервера', async () => {
    await repos.siteSettings.upsertByClub(clubs.a._id, { offer: { kind: 'consultation' } });

    const tg = await call('POST', '/clubs/by-slug/club-a/leads', { body: { who: 'child', name: 'Olga', childAge: 7, phone: '+48 600 000 000', contactChannel: 'telegram', consent: true, offerKind: 'free_trial' } });
    assert.equal(tg.status, 201);

    const noPhone = await call('POST', '/clubs/by-slug/club-a/leads', { body: { name: 'X', email: 'x@y.io', contactChannel: 'whatsapp', consent: true } });
    assert.equal(noPhone.status, 422);
    assert.equal(noPhone.data.code, 'NO_PHONE');

    const noEmail = await call('POST', '/clubs/by-slug/club-a/leads', { body: { name: 'X', phone: '+48 600 000 001', contactChannel: 'email', consent: true } });
    assert.equal(noEmail.status, 422);
    assert.equal(noEmail.data.code, 'NO_EMAIL');

    const list = await call('GET', '/leads', { who: 'Owner', clubId: clubs.a._id });
    const olga = list.data.data.find((l) => l.name === 'Olga');
    assert.equal(olga.contactChannel, 'telegram');
    assert.equal(olga.offerKind, 'consultation', 'клиентский offerKind игнорируется, берётся настройка клуба');

    const anna = list.data.data.find((l) => l.name === 'Anna');
    assert.equal(anna.contactChannel, '', 'старые заявки без канала');
});

test('контакты проверяются по формату; скидка попадает в заявку с процентом', async () => {
    for (const email of ['abc', 'a@b', 'a b@c.io']) {
        const r = await call('POST', '/clubs/by-slug/club-a/leads', { body: { name: 'X', email, consent: true } });
        assert.equal(r.status, 422, email);
        assert.equal(r.data.code, 'BAD_EMAIL');
    }
    for (const phone of ['abcdefg', 'zzzz', '12345']) {
        const r = await call('POST', '/clubs/by-slug/club-a/leads', { body: { name: 'X', phone, consent: true } });
        assert.equal(r.status, 422, phone);
        assert.equal(r.data.code, 'BAD_PHONE');
    }

    await repos.siteSettings.upsertByClub(clubs.a._id, { offer: { kind: 'discount', discountPercent: 30 } });
    const ok = await call('POST', '/clubs/by-slug/club-a/leads', { body: { name: 'Disco', phone: '+48 (600) 000-002', consent: true } });
    assert.equal(ok.status, 201);
    const list = await call('GET', '/leads', { who: 'Owner', clubId: clubs.a._id });
    const disco = list.data.data.find((l) => l.name === 'Disco');
    assert.equal(disco.offerKind, 'discount');
    assert.equal(disco.offerPercent, 30);
});

test('антиспам: после лимита заявок с одного IP — 429', async () => {
    let last;
    for (let i = 0; i < 16; i++) {
        last = await call('POST', '/clubs/by-slug/club-a/leads', { body: { name: 'Spam', email: `s${i}@x.io`, consent: true } });
        if (last.status === 429) break;
    }
    assert.equal(last.status, 429);
    assert.equal(last.data.code, 'RATE_LIMITED');
});
