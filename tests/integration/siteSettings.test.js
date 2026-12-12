// Integration: публичные настройки сайта клуба (#7, шаг 1) — GET /api/v2/site/settings.
// Проверяем: публичный доступ по slug, нейтральные дефолты (без «Mind Over Board»),
// перенос контента MOB, ограничение фактов до 3 и изоляцию по X-Club-Id (чужой клуб не читается).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../helpers/pgTestDb');

process.env.JWT_SECRET = 'integration-test-secret';
process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || 'sk_test_dummy';

let server, API, repos;
const users = {};
const clubs = {};

const call = async (method, url, who, body, clubId) => {
    const res = await fetch(API + url, {
        method,
        headers: {
            ...(who ? { authorization: `Bearer ${users[who].token}` } : {}),
            ...(clubId ? { 'x-club-id': String(clubId) } : {}),
            ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json().catch(() => null) };
};

const mkUser = async (key, roles) => {
    const u = await repos.user.create({ firstName: key, lastName: 'T', email: `${key}@t.io`, password: 'secret123', roles });
    users[key] = { u, id: String(u._id), token: jwt.sign({ id: String(u._id), uuid: u.uuid, roles, sessionTokenVersion: 0 }, process.env.JWT_SECRET) };
    return u;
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
    await mkUser('Stranger', ['USER']);

    // Клуб MOB — с перенесёнными настройками
    clubs.mob = await repos.club.create({ name: 'Mind Over Board', slug: 'mob', owner: users.Owner.id, brand: { primaryColor: '#8A2B2B' } });
    await repos.siteSettings.upsertByClub(clubs.mob._id, {
        siteName: 'Mind Over Board',
        tagline: 'An online platform for strategic growth.',
        auth: {
            promoTitle: 'Think deeper. Play sharper.',
            promoSubtitle: 'Train with titled coaches.',
            facts: [
                { value: 'GM & IM', label: 'titled coaches' },
                { value: '50k+', label: 'tactics' },
                { value: '+250', label: 'avg. gain' },
            ],
        },
        footer: { legalName: 'Mind Over Board' },
    });

    // Клуб Chess Cocks — БЕЗ настроек (нейтральный шаблон)
    clubs.cocks = await repos.club.create({ name: 'Chess Cocks', slug: 'chess-cocks', owner: users.Stranger.id, brand: { primaryColor: '#E23' } });
    // Stranger — участник только Chess Cocks
    await repos.membership.upsert(clubs.cocks._id, users.Stranger.id, { setOnInsert: { role: 'owner', status: 'active' } });
});

test.after(async () => {
    if (server) await new Promise((r) => server.close(r));
    await db.teardown();
});

test('публичный доступ без входа; неизвестный slug → дефолты платформы (без MOB)', async () => {
    const res = await call('GET', '/site/settings?slug=does-not-exist');
    assert.equal(res.status, 200);
    assert.equal(res.data.data.isClub, false);
    assert.equal(res.data.data.siteName, 'debiut');
    assert.equal(res.data.data.footer.legalName, 'debiut');
    assert.deepEqual(res.data.data.auth.facts, []);
});

test('клуб MOB: переносит тексты и обрезает факты до 3', async () => {
    const res = await call('GET', '/site/settings?slug=mob');
    assert.equal(res.status, 200);
    assert.equal(res.data.data.isClub, true);
    assert.equal(res.data.data.siteName, 'Mind Over Board');
    assert.equal(res.data.data.auth.promoTitle, 'Think deeper. Play sharper.');
    assert.equal(res.data.data.auth.facts.length, 3);
    assert.equal(res.data.data.auth.facts[0].value, 'GM & IM');
    assert.equal(res.data.data.primaryColor, '#8A2B2B');
});

test('клуб без настроек (Chess Cocks): своё имя, факты скрыты, нигде нет «Mind Over Board»', async () => {
    const res = await call('GET', '/site/settings?slug=chess-cocks');
    assert.equal(res.status, 200);
    assert.equal(res.data.data.siteName, 'Chess Cocks');
    assert.equal(res.data.data.footer.legalName, 'Chess Cocks');
    assert.deepEqual(res.data.data.auth.facts, []);
    assert.deepEqual(res.data.data.socials, {});
    assert.ok(!JSON.stringify(res.data.data).includes('Mind Over Board'), 'в ответе нет MOB');
});

test('изоляция: чужой X-Club-Id (не участник) не отдаёт настройки клуба — дефолты', async () => {
    // Owner НЕ участник Chess Cocks. Пробует прочитать его настройки через заголовок X-Club-Id.
    const res = await call('GET', '/site/settings', 'Owner', null, clubs.cocks._id);
    assert.equal(res.status, 200);
    assert.equal(res.data.data.isClub, false, 'чужой клуб по X-Club-Id не резолвится');
    assert.equal(res.data.data.siteName, 'debiut');
});

test('свой X-Club-Id (участник) отдаёт настройки его клуба', async () => {
    const res = await call('GET', '/site/settings', 'Stranger', null, clubs.cocks._id);
    assert.equal(res.status, 200);
    assert.equal(res.data.data.isClub, true);
    assert.equal(res.data.data.siteName, 'Chess Cocks');
});

test('admin GET: владелец видит сырые настройки своего клуба (пустые)', async () => {
    const res = await call('GET', '/site/settings/admin', 'Stranger', null, clubs.cocks._id);
    assert.equal(res.status, 200);
    assert.equal(res.data.data.club.name, 'Chess Cocks');
    assert.equal(res.data.data.settings, null, 'у клуба ещё нет сохранённых настроек');
});

test('PATCH: владелец сохраняет настройки; меняется публичная витрина и цвет', async () => {
    const res = await call('PATCH', '/site/settings', 'Stranger', {
        siteName: 'Chess Cocks Academy',
        tagline: 'Szczecin chess for everyone',
        primaryColor: '#DC2626',
        auth: { promoTitle: 'Join us', facts: [{ value: '20', label: 'kids' }, { value: '', label: '' }] },
        socials: { instagram: 'https://instagram.com/cocks', facebook: '' },
    }, clubs.cocks._id);
    assert.equal(res.status, 200);
    assert.equal(res.data.data.public.siteName, 'Chess Cocks Academy');
    assert.equal(res.data.data.public.primaryColor, '#DC2626');
    assert.equal(res.data.data.public.auth.facts.length, 1, 'пустой факт отфильтрован');
    assert.equal(res.data.data.public.socials.instagram, 'https://instagram.com/cocks');
    assert.ok(!('facebook' in res.data.data.public.socials), 'пустая соцсеть не отдаётся');

    // Публичный GET теперь отдаёт обновлённое
    const pub = await call('GET', '/site/settings?slug=chess-cocks');
    assert.equal(pub.data.data.siteName, 'Chess Cocks Academy');
});

test('PATCH изоляция: не-участник клуба → 403 NOT_CLUB_MEMBER (resolveClub)', async () => {
    // Owner не состоит в Chess Cocks
    const res = await call('PATCH', '/site/settings', 'Owner', { siteName: 'Hacked' }, clubs.cocks._id);
    assert.equal(res.status, 403);
    assert.equal(res.data.code, 'NOT_CLUB_MEMBER');
});

test('PATCH роль: участник-не-владелец → 403 NOT_CLUB_OWNER', async () => {
    // Делаем Owner тренером (не владельцем) в Chess Cocks
    await repos.membership.upsert(clubs.cocks._id, users.Owner.id, { setOnInsert: { role: 'trainer', status: 'active' } });
    const res = await call('PATCH', '/site/settings', 'Owner', { siteName: 'Hacked' }, clubs.cocks._id);
    assert.equal(res.status, 403);
    assert.equal(res.data.code, 'NOT_CLUB_OWNER');
    // И настройки не изменились
    const pub = await call('GET', '/site/settings?slug=chess-cocks');
    assert.equal(pub.data.data.siteName, 'Chess Cocks Academy');
});

test('offer: по умолчанию none; владелец ставит скидку, смена вида убирает старые поля, мусор отбрасывается', async () => {
    const def = await call('GET', '/site/settings?slug=chess-cocks');
    assert.deepEqual(def.data.data.offer, { kind: 'none' });

    const disc = await call('PATCH', '/site/settings', 'Stranger', { offer: { kind: 'discount', discountPercent: 30, note: '  For siblings too  ' } }, clubs.cocks._id);
    assert.equal(disc.status, 200);
    assert.deepEqual(disc.data.data.public.offer, { kind: 'discount', discountPercent: 30, note: 'For siblings too' });

    const trial = await call('PATCH', '/site/settings', 'Stranger', { offer: { kind: 'free_trial' } }, clubs.cocks._id);
    assert.deepEqual(trial.data.data.public.offer, { kind: 'free_trial' }, 'discountPercent и note не остались от прошлого');

    const junk = await call('PATCH', '/site/settings', 'Stranger', { offer: { kind: 'free_money', discountPercent: 999 } }, clubs.cocks._id);
    assert.deepEqual(junk.data.data.public.offer, { kind: 'none' });

    for (const bad of [500, 101, 0, -5, '', null, 'abc', 12.5]) {
        const badPct = await call('PATCH', '/site/settings', 'Stranger', { offer: { kind: 'discount', discountPercent: bad } }, clubs.cocks._id);
        assert.equal(badPct.status, 422, `процент ${JSON.stringify(bad)} отклоняется`);
        assert.equal(badPct.data.code, 'BAD_DISCOUNT');
    }
    const after = await call('GET', '/site/settings?slug=chess-cocks');
    assert.deepEqual(after.data.data.offer, { kind: 'none' }, 'отклонённый PATCH ничего не записал');

    // Другие поля настроек PATCH с offer не трогает
    const pub = await call('GET', '/site/settings?slug=chess-cocks');
    assert.equal(pub.data.data.siteName, 'Chess Cocks Academy');
});
