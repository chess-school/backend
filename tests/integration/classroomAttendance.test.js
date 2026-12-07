// Посещаемость live-сессии: одновременные входы не должны затирать друг друга
// (раньше attendance правился read-modify-write без блокировки — последний писатель побеждал).
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../helpers/pgTestDb');
const { newId } = require('../../v2/lib/id');

let repo;

test.before(async () => {
    await db.setup();
    repo = require('../../v2/repositories/classroomSession.repo');
});

test.after(async () => {
    await db.teardown();
});

test('20 одновременных входов → 20 записей присутствия', async () => {
    const session = await repo.ensureLive({ schedule: newId(), group: newId(), coach: newId() });
    const now = new Date();
    const userIds = Array.from({ length: 20 }, () => newId());

    await Promise.all(userIds.map((u) => repo.joinAttendance(session._id, u, 'student', now)));

    const saved = await repo.findById(session._id);
    assert.equal(saved.attendance.length, 20);
    assert.deepEqual(new Set(saved.attendance.map((a) => a.user)), new Set(userIds));
});

test('одновременные выход и вход разных учеников не теряют ни одного события', async () => {
    const session = await repo.ensureLive({ schedule: newId(), group: newId(), coach: newId() });
    const now = new Date();
    const [a, b] = [newId(), newId()];
    await repo.joinAttendance(session._id, a, 'student', now);

    await Promise.all([repo.markLeft(session._id, a, now), repo.joinAttendance(session._id, b, 'student', now)]);

    const saved = await repo.findById(session._id);
    const byUser = Object.fromEntries(saved.attendance.map((x) => [x.user, x]));
    assert.ok(byUser[a].leftAt, 'выход a сохранён');
    assert.ok(byUser[b], 'вход b сохранён');
    assert.equal(byUser[b].leftAt, null);
});

test('end идемпотентен и проставляет leftAt всем', async () => {
    const session = await repo.ensureLive({ schedule: newId(), group: newId(), coach: newId() });
    const now = new Date();
    await repo.joinAttendance(session._id, newId(), 'student', now);

    const [first, second] = await Promise.all([repo.end(session._id, now), repo.end(session._id, now)]);
    assert.equal(first.status, 'ended');
    assert.equal(second.status, 'ended');
    const saved = await repo.findById(session._id);
    assert.ok(saved.attendance.every((x) => x.leftAt));
});

test('операции над несуществующей сессией ничего не делают', async () => {
    await repo.joinAttendance(newId(), newId(), 'student', new Date());
    await repo.markLeft(newId(), newId(), new Date());
    assert.equal(await repo.end(newId(), new Date()), null);
});
