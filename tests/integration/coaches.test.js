// Integration: страница «Тренеры» — список/поиск GET /api/v2/coaches и заявки ученик -> тренер
// (отправка, свои заявки, список тренера, одобрение с записью на курс, отклонение) на настоящих роутах.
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
let anna, boris, unverified, course;

const call = async (method, url, who, body) => {
    const res = await fetch(API + url, {
        method,
        headers: { ...(who ? { authorization: `Bearer ${users[who].token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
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
        coach: require('../../v2/repositories/coach.repo'),
        course: require('../../v2/repositories/course.repo'),
        group: require('../../v2/repositories/group.repo'),
    };

    const mk = async (key, firstName, lastName, roles) => {
        const u = await repos.user.create({ firstName, lastName, email: `${key.toLowerCase()}@school.io`, password: 'secret123', roles });
        users[key] = { u, id: String(u._id), token: jwt.sign({ id: String(u._id), uuid: u.uuid, roles, sessionTokenVersion: 0 }, process.env.JWT_SECRET, { expiresIn: '1h' }) };
    };
    await mk('Anna', 'Anna', 'Kowalska', ['USER', 'COACH']);
    await mk('Boris', 'Boris', 'Spassky', ['USER', 'COACH']);
    await mk('Hidden', 'Hidden', 'Coach', ['USER', 'COACH']);
    await mk('Student', 'Ivan', 'Petrov', ['USER']);
    await mk('Admin', 'Root', 'Admin', ['USER', 'ADMIN']);

    anna = await repos.coach.upsertByUser(users.Anna.id, { set: { isVerified: true, headline: { en: 'Endgame expert' }, bio: { en: 'FIDE trainer' }, platformRating: { average: 4.9, count: 10 } } });
    boris = await repos.coach.upsertByUser(users.Boris.id, { set: { isVerified: true, headline: { en: 'Openings' }, platformRating: { average: 4.1, count: 3 } } });
    unverified = await repos.coach.upsertByUser(users.Hidden.id, { set: { isVerified: false, headline: { en: 'Hidden' } } });
    // Курс Анны (важны только автор, цена и статус); title в PG — строка
    course = await repos.course.create({ title: 'Endgames', description: '', authors: [anna._id], price: { amount: 0, currency: 'USD' }, status: 'published' });
});

test.after(async () => {
    if (server) await new Promise((r) => server.close(r));
    await db.teardown();
});

test('список: только верифицированные, рейтинг по убыванию, объект { data, pagination }; поиск по имени', async () => {
    const list = await call('GET', '/coaches');
    assert.equal(list.status, 200);
    assert.ok(Array.isArray(list.data.data), 'data — массив (страница ждёт его, а не объект)');
    assert.deepEqual(list.data.data.map((c) => c.user.firstName), ['Anna', 'Boris']);
    assert.equal(list.data.data[0].headline, 'Endgame expert');
    assert.equal(list.data.pagination.totalCoaches, 2);
    assert.equal(list.data.data[0].payoutInfo, undefined, 'финансовые данные не утекают');

    const found = await call('GET', '/coaches?q=kowal');
    assert.deepEqual(found.data.data.map((c) => c.user.lastName), ['Kowalska']);
    const twoWords = await call('GET', '/coaches?q=boris%20spa');
    assert.deepEqual(twoWords.data.data.map((c) => c.user.firstName), ['Boris']);
    const special = await call('GET', '/coaches?q=' + encodeURIComponent('(.*'));
    assert.equal(special.status, 200, 'спецсимволы в поиске экранируются');
    assert.deepEqual(special.data.data, []);
    assert.equal((await call('GET', '/coaches?limit=500')).status, 422);
});

test('заявка: отправка, повтор — 409, себе — 422, неверифицированному — 404, валидация', async () => {
    const sent = await call('POST', `/coaches/${anna._id}/requests`, 'Student', { experience: 'Intermediate', goals: 'Хочу 2000 к лету' });
    assert.equal(sent.status, 201, JSON.stringify(sent.data));
    assert.equal(sent.data.data.status, 'pending');
    const again = await call('POST', `/coaches/${anna._id}/requests`, 'Student', { experience: 'Beginner' });
    assert.equal(again.status, 409);
    assert.equal(again.data.code, 'REQUEST_PENDING');

    assert.equal((await call('POST', `/coaches/${anna._id}/requests`, 'Anna', { experience: 'Advanced' })).data.code, 'SELF_REQUEST');
    assert.equal((await call('POST', `/coaches/${unverified._id}/requests`, 'Student', { experience: 'Advanced' })).status, 404);
    assert.equal((await call('POST', `/coaches/${anna._id}/requests`, null, { experience: 'Advanced' })).status, 401);
    const bad = await call('POST', `/coaches/${boris._id}/requests`, 'Student', { experience: 'Grandmaster' });
    assert.equal(bad.status, 422);
    assert.equal(bad.data.details[0].field, 'experience');
    assert.equal((await call('POST', '/coaches/not-an-id/requests', 'Student', { experience: 'Advanced' })).status, 400);

    const mine = await call('GET', '/coaches/requests/sent', 'Student');
    assert.deepEqual(mine.data.data.map((r) => [r.coach.user.firstName, r.status]), [['Anna', 'pending']]);
    const notified = await db.prisma.notification.findFirst({ where: { recipientId: users.Anna.id, type: 'COACH_REQUEST' } });
    assert.ok(notified, 'тренер получил уведомление');
});

test('тренер видит только свои заявки; одобрение записывает ученика (выбранный курс или персональный)', async () => {
    const annaList = await call('GET', '/coaches/me/requests', 'Anna');
    assert.equal(annaList.data.data.length, 1);
    assert.equal(annaList.data.data[0].student.firstName, 'Ivan');
    assert.equal((await call('GET', '/coaches/me/requests', 'Boris')).data.data.length, 0);
    assert.equal((await call('GET', '/coaches/me/requests', 'Student')).status, 403);

    const id = annaList.data.data[0]._id;
    assert.equal((await call('PATCH', `/coaches/me/requests/${id}`, 'Boris', { status: 'rejected' })).status, 404, 'чужая заявка');

    // Явно выбранный курс — ученик записывается на него
    const approved = await call('PATCH', `/coaches/me/requests/${id}`, 'Anna', { status: 'approved', courseId: String(course._id) });
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    assert.equal(approved.data.data.status, 'approved');
    const contract = await db.prisma.trainingContract.findFirst({ where: { studentId: users.Student.id, coachId: anna._id } });
    assert.ok(contract, 'создана запись на курс — ученик в «Моих учениках»');
    assert.equal(String(contract.courseId), String(course._id));
    assert.equal(String(approved.data.data.enrollment), String(contract.id));

    const twice = await call('PATCH', `/coaches/me/requests/${id}`, 'Anna', { status: 'rejected' });
    assert.equal(twice.data.code, 'REQUEST_ALREADY_DECIDED');
    // Уже ученик — новая заявка тому же тренеру не нужна
    assert.equal((await call('POST', `/coaches/${anna._id}/requests`, 'Student', { experience: 'Advanced' })).data.code, 'ALREADY_STUDENT');
    assert.ok(await db.prisma.notification.findFirst({ where: { recipientId: users.Student.id, type: 'COACH_REQUEST_DECIDED' } }));

    // Без courseId — ученик записывается на персональный курс тренера (создаётся автоматически)
    assert.equal((await call('POST', `/coaches/${anna._id}/requests`, 'Admin', { experience: 'Advanced' })).status, 201);
    const pending = (await call('GET', '/coaches/me/requests?status=pending', 'Anna')).data.data;
    const adminReq = pending.find((r) => r.student.firstName === 'Root');
    const auto = await call('PATCH', `/coaches/me/requests/${adminReq._id}`, 'Anna', { status: 'approved' });
    assert.equal(auto.status, 200, JSON.stringify(auto.data));
    const personal = await db.prisma.course.findFirst({ where: { authorIds: { has: anna._id }, title: 'Individual lessons' } });
    assert.ok(personal, 'создан персональный курс тренера');
    const adminContract = await db.prisma.trainingContract.findFirst({ where: { studentId: users.Admin.id, coachId: anna._id } });
    assert.ok(adminContract, 'ученик записан без выбора курса');
    assert.equal(String(adminContract.courseId), String(personal.id), 'запись на персональный курс');
});

test('отклонение; админ видит заявки всех тренеров; повторная заявка после отказа разрешена', async () => {
    const sent = await call('POST', `/coaches/${boris._id}/requests`, 'Student', { experience: 'Beginner' });
    const rejected = await call('PATCH', `/coaches/me/requests/${sent.data.data._id}`, 'Boris', { status: 'rejected' });
    assert.equal(rejected.data.data.status, 'rejected');
    assert.equal((await call('GET', '/coaches/me/requests', 'Admin')).data.data.length, 3);
    assert.equal((await call('GET', '/coaches/me/requests?status=pending', 'Admin')).data.data.length, 0);
    assert.equal((await call('POST', `/coaches/${boris._id}/requests`, 'Student', { experience: 'Beginner' })).status, 201);
});
