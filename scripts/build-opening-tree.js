// Построение деревьев вариантов (таблица opening_stats) из партий таблицы games.
// Запуск:  node scripts/build-opening-tree.js [--plies=30] [--minGames=2] [--workers=5] [--limit=N]
//   --plies=N     сколько полуходов каждой партии учитывать (по умолчанию 30).
//   --minGames=N  ход попадает в дерево, если в своей корзине сыгран минимум в N партиях (по умолчанию 2):
//                 одиночные продолжения раздувают таблицу в разы и в дереве не нужны.
//   --workers=N   число параллельных процессов (партии делятся по hashtext(id) % N).
//   --limit=N     на каждый процесс — остановиться после N партий (для пробного прогона).
//
// Ключ: (fen, db, bucket). fen — только расстановка (fen.split(' ')[0]); db = games.source
// (masters | online); bucket — средний рейтинг пары, округлённый вниз до 100 (0 — рейтинга нет).
// m = [{ s:SAN, g, w:победы белых, d:ничьи, l:победы чёрных }], t = всего партий через позицию.
//
// Схема: каждый процесс агрегирует в памяти и сбрасывает частичные суммы в UNLOGGED-таблицу
// opening_stage; в конце один SQL GROUP BY собирает итог и в одной транзакции заменяет
// содержимое opening_stats. Повторный запуск строит деревья заново.

require('dotenv').config();
const { fork } = require('child_process');
const { Pool } = require('pg');
const { Chess } = require('chess.js');

const arg = (k, d) => {
  const a = process.argv.find((x) => x.startsWith(`--${k}=`));
  return a ? a.slice(k.length + 3) : d;
};
const PLIES = parseInt(arg('plies', '30'), 10);
const MIN_GAMES = parseInt(arg('minGames', '2'), 10);
const WORKERS = parseInt(arg('workers', '5'), 10);
const LIMIT = arg('limit', '') ? parseInt(arg('limit', ''), 10) : Infinity;
const FLUSH_AT = 1_500_000; // записей (позиция+ход) в памяти процесса до сброса в stage
const PAGE = 5000;

const pool = () => new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });

const { sanTokens } = require('../v2/utils/pgnMoves');

// Средний рейтинг пары → корзина по 100 (2457 → 2400). Известен один — берём его; ни одного — 0.
const bucketOf = (we, be) => {
  const r = we && be ? (we + be) / 2 : we || be || 0;
  return r ? Math.floor(r / 100) * 100 : 0;
};

// ---------- процесс-обработчик ----------
async function runWorker(shard) {
  const db = pool();
  const chess = new Chess();
  // Кэш переходов: полный FEN + SAN → [следующий полный FEN, канонический SAN].
  // Дебютные позиции повторяются тысячи раз — кэш снимает основную стоимость chess.js.
  let cache = new Map();
  const agg = new Map(); // "db\tbucket\tboardFen\tSAN" → [g, w, d, l]
  let games = 0, bad = 0, lastId = '';

  const flush = async () => {
    if (!agg.size) return;
    const dbs = [], bk = [], f = [], s = [], g = [], w = [], d = [], l = [];
    for (const [k, v] of agg) {
      const [kdb, kb, kf, ks] = k.split('\t');
      dbs.push(kdb); bk.push(Number(kb)); f.push(kf); s.push(ks); g.push(v[0]); w.push(v[1]); d.push(v[2]); l.push(v[3]);
    }
    agg.clear();
    for (let i = 0; i < f.length; i += 20000) {
      const sl = (a) => a.slice(i, i + 20000);
      await db.query(
        'INSERT INTO opening_stage SELECT * FROM unnest($1::text[], $2::int[], $3::text[], $4::text[], $5::int[], $6::int[], $7::int[], $8::int[])',
        [sl(dbs), sl(bk), sl(f), sl(s), sl(g), sl(w), sl(d), sl(l)],
      );
    }
  };

  for (;;) {
    const { rows } = await db.query(
      `SELECT id, sans, an, result, source, "whiteElo", "blackElo" FROM games
       WHERE id > $1 AND abs(hashtext(id)) % $2 = $3 AND source IS NOT NULL ORDER BY id LIMIT $4`,
      [lastId, WORKERS, shard, PAGE],
    );
    if (!rows.length) break;
    for (const r of rows) {
      lastId = r.id;
      const res = r.result === '1-0' ? 1 : r.result === '0-1' ? 3 : r.result === '1/2-1/2' ? 2 : 0;
      if (!res || !(r.sans || r.an)) { bad++; continue; }
      const prefix = `${r.source}\t${bucketOf(r.whiteElo, r.blackElo)}\t`;
      let fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
      let ply = 0;
      const toks = r.sans ? r.sans.trim().split(' ') : sanTokens(r.an);
      for (const tok of toks) {
        if (ply >= PLIES) break;
        // Счётчики ходов на легальность не влияют — убираем их из ключа кэша.
        const fenKey = fen.split(' ').slice(0, 4).join(' ');
        const ck = fenKey + '|' + tok;
        let hit = cache.get(ck);
        if (!hit) {
          try {
            chess.load(fenKey + ' 0 1');
            const mv = chess.move(tok);
            hit = [chess.fen(), mv.san];
          } catch { hit = null; }
          if (!hit) break; // нелегальный/битый ход — дальше партию не учитываем
          if (cache.size > 2_000_000) cache = new Map();
          cache.set(ck, hit);
        }
        const k = prefix + fen.split(' ')[0] + '\t' + hit[1];
        let v = agg.get(k);
        if (!v) { v = [0, 0, 0, 0]; agg.set(k, v); }
        v[0]++; v[res]++;
        fen = hit[0];
        ply++;
      }
      games++;
      if (games >= LIMIT) break;
    }
    if (agg.size > FLUSH_AT) await flush();
    if (games % 100000 < PAGE) process.send({ shard, games, bad });
    if (games >= LIMIT) break;
  }
  await flush();
  process.send({ shard, games, bad, done: true });
  await db.end();
}

// ---------- координатор ----------
async function main() {
  const db = pool();
  const t0 = Date.now();
  console.log(`[opening-tree] plies=${PLIES} minGames=${MIN_GAMES} workers=${WORKERS} limit=${LIMIT}`);
  await db.query('DROP TABLE IF EXISTS opening_stage');
  await db.query('CREATE UNLOGGED TABLE opening_stage (db text, bucket int, fen text, san text, g int, w int, d int, l int)');

  const totals = {};
  await Promise.all(Array.from({ length: WORKERS }, (_, i) => new Promise((resolve, reject) => {
    const ch = fork(__filename, process.argv.slice(2).concat(`--shard=${i}`));
    ch.on('message', (m) => {
      totals[m.shard] = m;
      const sum = Object.values(totals).reduce((a, x) => a + x.games, 0);
      const mins = ((Date.now() - t0) / 60000).toFixed(1);
      console.log(`[opening-tree] ${mins} мин: партий ${sum}${m.done ? ` (процесс ${m.shard} готов)` : ''}`);
    });
    ch.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`процесс ${i} вышел с кодом ${code}`))));
  })));

  console.log('[opening-tree] агрегирую и заменяю opening_stats…');
  const client = await db.connect();
  try {
    await client.query("SET work_mem = '512MB'");
    await client.query('BEGIN');
    await client.query('DELETE FROM opening_stats');
    const r = await client.query(`
      INSERT INTO opening_stats (fen, db, bucket, t, m)
      SELECT fen, db, bucket, sum(g)::int,
             jsonb_agg(jsonb_build_object('s', san, 'g', g, 'w', w, 'd', d, 'l', l) ORDER BY g DESC)
               FILTER (WHERE g >= $1)
      FROM (SELECT db, bucket, fen, san, sum(g)::int g, sum(w)::int w, sum(d)::int d, sum(l)::int l
            FROM opening_stage GROUP BY db, bucket, fen, san) a
      GROUP BY fen, db, bucket
      HAVING max(g) >= $1`, [MIN_GAMES]);
    await client.query('COMMIT');
    console.log(`[opening-tree] позиций записано: ${r.rowCount}`);
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  await db.query('DROP TABLE opening_stage');
  await db.end();
  console.log(`[opening-tree] ГОТОВО за ${((Date.now() - t0) / 60000).toFixed(1)} мин`);
}

if (require.main === module) {
  const shardArg = arg('shard', '');
  if (shardArg !== '') runWorker(parseInt(shardArg, 10)).catch((e) => { console.error(e); process.exit(1); });
  else main().catch((e) => { console.error('[opening-tree] ОШИБКА:', e); process.exit(1); });
}

module.exports = { bucketOf };
