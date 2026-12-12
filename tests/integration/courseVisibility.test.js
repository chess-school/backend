// Integration: область видимости и управление доступом к курсам (Module 1)
// Проверяет фильтрацию GET /api/v2/courses и прямой доступ GET /api/v2/courses/:id по ролям
// (admin / coach-автор / coach-посторонний / ученик в allowedUsers / ученик в группе / ученик без доступа / гость).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../helpers/pgTestDb');
const { newId } = require('../../v2/lib/id');

process.env.JWT_SECRET = 'integration-test-secret';
process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || 'sk_test_dummy';

let server, API, repos;
const users = {};
const course = {};
let annaCoach, borisCoach, group;

const call = async (method, url, who, body) => {
    const res = await fetch(API + url, {
        method,
        headers: { ...(who ? { authorization: `Bearer ${users[who].token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json().catch(() => null) };
};

// id'шники курсов, видимых в выдаче GET /courses
const idsOf = (data) => (data || []).map((c) => String(c._id)).sort();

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
        coach: require('../../v2/repositories/coach.repo'),
        course: require('../../v2/repositories/course.repo'),
        group: require('../../v2/repositories/group.repo'),
    };

    const mk = async (key, roles) => {
        const u = await repos.user.create({ firstName: key, lastName: 'T', email: `${key.toLowerCase()}@school.io`, password: 'secret123', roles });
        users[key] = { u, id: String(u._id), token: jwt.sign({ id: String(u._id), uuid: u.uuid, roles, sessionTokenVersion: 0 }, process.env.JWT_SECRET, { expiresIn: '1h' }) };
    };
    await mk('Anna', ['USER', 'COACH']);   // автор курсов
    await mk('Boris', ['USER', 'COACH']);  // посторонний тренер
    await mk('Stud1', ['USER']);           // в allowedUsers приватного курса
    await mk('Stud2', ['USER']);           // в группе группового курса
    await mk('Stud3', ['USER']);           // без доступа
    await mk('Admin', ['USER', 'ADMIN']);

    annaCoach = await repos.coach.upsertByUser(users.Anna.id, { set: { isVerified: true, headline: { en: 'A' } } });
    borisCoach = await repos.coach.upsertByUser(users.Boris.id, { set: { isVerified: true, headline: { en: 'B' } } });

    group = await repos.group.create({ name: 'Grp', coach: annaCoach._id, members: [users.Stud2.id] });

    const mkCourse = async (key, extra) => {
        const c = await repos.course.create({
            title: key, description: 'd', price: { amount: 0, currency: 'USD' },
            authors: [annaCoach._id], ...extra,
        });
        course[key] = c;
        return c;
    };
    await mkCourse('public', { visibility: 'public' });
    await mkCourse('draft', { visibility: 'draft' });
    await mkCourse('private', { visibility: 'private', allowedUsers: [users.Stud1.id] });
    await mkCourse('group', { visibility: 'group', allowedGroups: [group._id] });
    await mkCourse('archived', { visibility: 'public', isArchived: true });
    // Приватный курс Бориса, куда персонально добавлена Anna (тренер, но не автор)
    course.borisPrivate = await repos.course.create({
        title: 'borisPrivate', description: 'd', price: { amount: 0, currency: 'USD' },
        authors: [borisCoach._id], visibility: 'private', allowedUsers: [users.Anna.id],
    });
    // Легаси-курс: status === 'published', visibility не задан. В PG колонка visibility NOT NULL
    // (дефолт 'draft', миграция переносит отсутствующее поле как 'draft'), поэтому легаси-ветки
    // «опубликован без visibility» больше нет: такой курс — черновик автора (виден автору и админу).
    const legacyRow = await db.prisma.course.create({ data: {
        id: newId(), title: 'legacy', description: 'd', priceAmount: 0, priceCurrency: 'USD',
        authorIds: [annaCoach._id], status: 'published', createdAt: new Date(0),
    } });
    course.legacy = { _id: legacyRow.id };
});

test.after(async () => {
    if (server) await new Promise((r) => server.close(r));
    await db.teardown();
});

// ---------------------- GET /courses (каталог) ----------------------

test('гость видит только публичные (без draft/private/group/archived и без легаси status=published)', async () => {
    const { status, data } = await call('GET', '/courses?limit=100');
    assert.equal(status, 200);
    // PG: легаси-курс без visibility = 'draft' → гостю не виден (раньше в Mongo был виден по status)
    assert.deepEqual(idsOf(data.data), [String(course.public._id)]);
});

test('админ видит все курсы', async () => {
    const { status, data } = await call('GET', '/courses?limit=100', 'Admin');
    assert.equal(status, 200);
    assert.equal(data.data.length, 7); // public, draft, private, group, archived, borisPrivate, legacy
});

test('тренер-автор видит свои (любые статусы+архив) + публичные + чужие где он в allowedUsers', async () => {
    const { status, data } = await call('GET', '/courses?limit=100', 'Anna');
    assert.equal(status, 200);
    const ids = idsOf(data.data);
    // свои: public, draft, private, group, archived, legacy + чужой borisPrivate (в allowedUsers)
    for (const k of ['public', 'draft', 'private', 'group', 'archived', 'borisPrivate', 'legacy']) {
        assert.ok(ids.includes(String(course[k]._id)), `ожидался курс ${k}`);
    }
    assert.equal(ids.length, 7);
});

test('посторонний тренер видит публичные + свой borisPrivate, но не чужие приватные/черновики', async () => {
    const { status, data } = await call('GET', '/courses?limit=100', 'Boris');
    assert.equal(status, 200);
    const ids = idsOf(data.data);
    assert.ok(ids.includes(String(course.public._id)));
    assert.ok(ids.includes(String(course.borisPrivate._id)));
    assert.ok(!ids.includes(String(course.draft._id)));
    assert.ok(!ids.includes(String(course.private._id)));
    assert.ok(!ids.includes(String(course.group._id)));
});

test('ученик в allowedUsers видит публичные + свой приватный, не групповой и не чужой приватный', async () => {
    const { data } = await call('GET', '/courses?limit=100', 'Stud1');
    const ids = idsOf(data.data);
    assert.ok(ids.includes(String(course.public._id)));
    assert.ok(ids.includes(String(course.private._id)));
    assert.ok(!ids.includes(String(course.group._id)));
    assert.ok(!ids.includes(String(course.borisPrivate._id)));
    assert.ok(!ids.includes(String(course.draft._id)));
});

test('ученик в группе видит публичные + групповой, не приватный', async () => {
    const { data } = await call('GET', '/courses?limit=100', 'Stud2');
    const ids = idsOf(data.data);
    assert.ok(ids.includes(String(course.group._id)));
    assert.ok(!ids.includes(String(course.private._id)));
});

test('ученик без доступа видит только публичные (легаси-курс в PG — черновик)', async () => {
    const { data } = await call('GET', '/courses?limit=100', 'Stud3');
    assert.deepEqual(idsOf(data.data), [String(course.public._id)]);
});

// ---------------------- GET /courses/:id (прямой доступ) ----------------------

test('гость: публичный курс — 200', async () => {
    const { status } = await call('GET', `/courses/${course.public._id}`);
    assert.equal(status, 200);
});

test('гость: приватный курс — 403', async () => {
    const { status, data } = await call('GET', `/courses/${course.private._id}`);
    assert.equal(status, 403);
    assert.equal(data.code, 'COURSE_FORBIDDEN');
});

test('ученик из allowedUsers: приватный курс — 200', async () => {
    const { status } = await call('GET', `/courses/${course.private._id}`, 'Stud1');
    assert.equal(status, 200);
});

test('посторонний ученик: приватный курс — 403', async () => {
    const { status } = await call('GET', `/courses/${course.private._id}`, 'Stud3');
    assert.equal(status, 403);
});

test('админ: черновик — 200', async () => {
    const { status } = await call('GET', `/courses/${course.draft._id}`, 'Admin');
    assert.equal(status, 200);
});

test('несуществующий курс — 404, кривой id — 400', async () => {
    const fakeId = newId();
    const notFound = await call('GET', `/courses/${fakeId}`, 'Admin');
    assert.equal(notFound.status, 404);
    const bad = await call('GET', '/courses/not-an-id', 'Admin');
    assert.equal(bad.status, 400);
});

// ---------------------- создание/обновление с visibility ----------------------

test('createCourse принимает visibility/allowedUsers, updateCourse меняет видимость', async () => {
    const created = await call('POST', '/courses', 'Anna', {
        title: 'New', description: 'd', price: { amount: 0, currency: 'USD' },
        visibility: 'private', allowedUsers: [users.Stud1.id],
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.visibility, 'private');
    assert.equal(created.data.allowedUsers.length, 1);

    const upd = await call('PUT', `/courses/${created.data._id}`, 'Anna', { visibility: 'public' });
    assert.equal(upd.status, 200);
    assert.equal(upd.data.visibility, 'public');
});

test('createCourse с кривым visibility — 400', async () => {
    const bad = await call('POST', '/courses', 'Anna', {
        title: 'X', description: 'd', price: { amount: 0, currency: 'USD' }, visibility: 'nonsense',
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.data.code, 'INVALID_VISIBILITY');
});

test('публикация: курс без уроков → 422 COURSE_EMPTY; с уроком — публикуется', async () => {
    const empty = await repos.course.create({ title: 'Empty', description: 'd', authors: [annaCoach._id], status: 'draft', visibility: 'public', modules: { version: 1, chapters: [] } });
    const r = await call('PATCH', `/courses/${empty._id}/status`, 'Anna', { status: 'published' });
    assert.equal(r.status, 422);
    assert.equal(r.data.code, 'COURSE_EMPTY');

    const full = await repos.course.create({
        title: 'Full', description: 'd', authors: [annaCoach._id], status: 'draft', visibility: 'public',
        modules: { version: 1, chapters: [{ id: 'ch1', title: 'Intro', blocks: [{ id: 'b1', type: 'text', text: 'Hello' }] }] },
    });
    const ok = await call('PATCH', `/courses/${full._id}/status`, 'Anna', { status: 'published' });
    assert.equal(ok.status, 200);
});
