// Integration: деревья вариантов по базам (masters | online), фильтр рейтинга «от N до N»,
// дерево игрока и партии позиции по префиксу ходов.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const express = require('express');
const db = require('../helpers/pgTestDb');
const { toSansKey, sanTokens } = require('../../v2/utils/pgnMoves');

let server, API, prisma;
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';

const get = async (url) => {
    const res = await fetch(API + url);
    return { status: res.status, data: (await res.json()).data };
};
const post = async (url, body) => {
    const res = await fetch(API + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, data: (await res.json()).data };
};

const mv = (s, g, w, d, l) => ({ s, g, w, d, l });

test.before(async () => {
    prisma = await db.setup();
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => { req.t = (k) => k; next(); });
    app.use('/api/v2', require('../../v2/routes'));
    server = http.createServer(app);
    const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
    API = `http://127.0.0.1:${port}/api/v2`;

    await prisma.openingStat.createMany({ data: [
        { fen: START, db: 'masters', bucket: 2500, t: 10, m: [mv('e4', 6, 3, 2, 1), mv('d4', 4, 2, 2, 0)] },
        { fen: START, db: 'masters', bucket: 2700, t: 5, m: [mv('d4', 5, 1, 4, 0)] },
        { fen: START, db: 'online', bucket: 2200, t: 100, m: [mv('e4', 70, 35, 5, 30), mv('Nf3', 30, 15, 0, 15)] },
        { fen: START, db: 'online', bucket: 2900, t: 8, m: [mv('d4', 8, 4, 0, 4)] },
    ] });

    const game = (id, white, black, result, source, we, be, an) => ({
        id, white, black, result, source, whiteElo: we, blackElo: be, an, sans: toSansKey(sanTokens(an)),
    });
    await prisma.game.createMany({ data: [
        game('g1', 'Carlsen, Magnus', 'Nepo', '1-0', 'masters', 2850, 2790, '1. e4 e5 2. Nf3 Nc6 1-0'),
        game('g2', 'Carlsen, Magnus', 'Ding', '1/2-1/2', 'masters', 2850, 2780, '1. e4 c5 2. Nf3 d6 1/2-1/2'),
        game('g3', 'Carlsen, Magnus', 'Caruana', '0-1', 'masters', 2840, 2800, '1. d4 Nf6 0-1'),
        game('g4', 'Nepo', 'Carlsen, Magnus', '0-1', 'masters', 2790, 2850, '1. e4 c5 0-1'),
        game('g5', 'DrNykterstein', 'x', '1-0', 'online', 3200, 2600, '1. e4+ e5 2. Nf3 1-0'),
        game('g6', 'weak', 'weaker', '1-0', 'online', 2210, 2200, '1. e4 e5 1-0'),
    ] });
});

test.after(async () => {
    if (server) await new Promise((r) => server.close(r));
    await db.teardown();
});

test('дерево мастеров и онлайн — раздельные; рейтинг «от N до N» суммирует корзины', async () => {
    const m = await get(`/chessdb/book/${encodeURIComponent(START + ' w KQkq - 0 1')}?db=masters`);
    assert.equal(m.data.total_games, 15);
    assert.deepEqual(m.data.moves.map((x) => [x.san, x.games]), [['d4', 9], ['e4', 6]]);

    const top = await get(`/chessdb/book/${encodeURIComponent(START)}?db=masters&min=2600&max=2800`);
    assert.equal(top.data.total_games, 5);
    assert.deepEqual(top.data.moves.map((x) => x.san), ['d4']);

    const on = await get(`/chessdb/book/${encodeURIComponent(START)}?db=online&min=2200&max=2299`);
    assert.equal(on.data.total_games, 100);
    assert.equal(on.data.moves[0].san, 'e4');
    assert.equal(on.data.moves[0].wins, 35);

    const junk = await get(`/chessdb/book/${encodeURIComponent(START)}?db=hack&min=abc&max=-1`);
    assert.equal(junk.status, 200);
    assert.equal(junk.data.db, 'masters');
});

test('ranges: границы рейтинга по базам', async () => {
    const r = await get('/chessdb/ranges');
    assert.deepEqual(r.data.masters, { min: 2500, max: 2799, games: 15 });
    assert.deepEqual(r.data.online, { min: 2200, max: 2999, games: 108 });
});

test('поиск игрока и его дерево по цвету', async () => {
    const p = await get('/chessdb/players?q=carl');
    assert.deepEqual(p.data[0], { name: 'Carlsen, Magnus', games: 4 });
    assert.deepEqual((await get('/chessdb/players?q=ca')).data, [], 'короче 3 символов — пусто');

    const w = await get(`/chessdb/player-tree?name=${encodeURIComponent('carlsen, magnus')}&color=white`);
    assert.equal(w.data.total_games, 3);
    assert.deepEqual(w.data.moves.map((x) => [x.san, x.games]), [['e4', 2], ['d4', 1]]);

    const afterE4 = await get(`/chessdb/player-tree?name=${encodeURIComponent('Carlsen, Magnus')}&color=white&moves=e4`);
    assert.deepEqual(afterE4.data.moves.map((x) => x.san).sort(), ['c5', 'e5']);

    const b = await get(`/chessdb/player-tree?name=${encodeURIComponent('Carlsen, Magnus')}&color=black&moves=e4`);
    assert.deepEqual(b.data.moves.map((x) => [x.san, x.losses]), [['c5', 1]]);
});

test('партии позиции: по линии ходов (шах в SAN не мешает), базе и рейтингу', async () => {
    const all = await post('/chessdb/games-by-history', { moves: ['e4', 'e5'], db: 'online' });
    assert.deepEqual(all.data.map((g) => g._id), ['g5', 'g6'], 'сильнейшие сверху');

    const range = await post('/chessdb/games-by-history', { pgn: '1. e4 e5', db: 'online', min: 2800, max: 3000 });
    assert.deepEqual(range.data.map((g) => g._id), ['g5']);

    const masters = await post('/chessdb/games-by-history', { moves: ['e4', 'c5'], db: 'masters' });
    assert.deepEqual(masters.data.map((g) => g._id).sort(), ['g2', 'g4']);

    const player = await post('/chessdb/games-by-history', { moves: ['e4'], player: 'Carlsen, Magnus', color: 'black' });
    assert.deepEqual(player.data.map((g) => g._id), ['g4']);
});
