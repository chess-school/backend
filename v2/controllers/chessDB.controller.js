// controllers/chessDB.controller.js

const gameRepo = require('../repositories/game.repo'); // шов play (mongo|pg по PLAY_DB)
const openingRepo = require('../repositories/opening.repo');
const { sanTokens, toSansKey, SANS_PLIES } = require('../utils/pgnMoves');

const DBS = ['masters', 'online'];
const MAX_ELO = 4000;

// Общие фильтры деревьев: база и диапазон рейтинга пары «от N до N».
const treeFilters = (q) => {
    const db = DBS.includes(q.db) ? q.db : 'masters';
    let min = Number.parseInt(q.min, 10);
    let max = Number.parseInt(q.max, 10);
    if (!Number.isFinite(min) || min < 0) min = 0;
    if (!Number.isFinite(max) || max > MAX_ELO) max = MAX_ELO;
    if (min > max) [min, max] = [max, min];
    return { db, min, max };
};

// Линия ходов от начальной позиции: массив SAN или строка/PGN → ключ для поиска по games.sans.
const lineKey = (moves) => {
    const toks = Array.isArray(moves) ? moves.map(String) : sanTokens(String(moves || '').replace(/\[.*?\]\s*/g, ''));
    return toSansKey(toks.slice(0, SANS_PLIES), SANS_PLIES);
};

/**
 * @desc    Дерево вариантов: ходы позиции по базе (masters | online) и рейтингу пары.
 * @route   GET /api/v2/chessdb/book/:fen?db=masters&min=2200&max=2500
 * @access  Public
 */
const getOpeningBookByFen = async (req, res) => {
    try {
        const boardFen = String(req.params.fen || '').split(' ')[0];
        const { db, min, max } = treeFilters(req.query);
        const data = await openingRepo.bookStats(boardFen, db, min, max);
        res.status(200).json({ success: true, data: { fen: boardFen, db, min, max, ...data } });
    } catch (err) {
        console.error('Ошибка в контроллере getOpeningBookByFen:', err.message);
        res.status(500).json({ success: false, message: req.t('controllers.chessDB.serverError') });
    }
};

// Диапазоны рейтинга баз меняются только при пересборке деревьев — кэшируем на 10 минут.
let rangesCache = null;
/**
 * @desc    Какие рейтинги есть в каждой базе (для ползунка «от N до N») и сколько в ней партий.
 * @route   GET /api/v2/chessdb/ranges
 */
const getRanges = async (req, res) => {
    try {
        if (!rangesCache || rangesCache.at < Date.now() - 10 * 60 * 1000) {
            const data = {};
            for (const db of DBS) data[db] = await openingRepo.ratingRange(db);
            rangesCache = { at: Date.now(), data };
        }
        res.status(200).json({ success: true, data: rangesCache.data });
    } catch (err) {
        console.error('Ошибка в контроллере getRanges:', err.message);
        res.status(500).json({ success: false, message: req.t('controllers.chessDB.serverError') });
    }
};

/**
 * @desc    Поиск игрока по началу имени (для вкладки «Игрок»).
 * @route   GET /api/v2/chessdb/players?q=carl
 */
const searchPlayers = async (req, res) => {
    try {
        const q = String(req.query.q || '').trim().slice(0, 60);
        if (q.length < 3) return res.status(200).json({ success: true, data: [] });
        res.status(200).json({ success: true, data: await openingRepo.searchPlayers(q) });
    } catch (err) {
        console.error('Ошибка в контроллере searchPlayers:', err.message);
        res.status(500).json({ success: false, message: req.t('controllers.chessDB.serverError') });
    }
};

/**
 * @desc    Дерево игрока: что он играл после линии moves выбранным цветом.
 * @route   GET /api/v2/chessdb/player-tree?name=Carlsen,M&color=white&moves=e4 c5&source=masters
 */
const getPlayerTree = async (req, res) => {
    try {
        const name = String(req.query.name || '').trim().slice(0, 100);
        if (!name) return res.status(422).json({ success: false, message: 'name is required', code: 'VALIDATION_ERROR' });
        const color = req.query.color === 'black' ? 'black' : 'white';
        const source = DBS.includes(req.query.source) ? req.query.source : null;
        const data = await openingRepo.playerTree(name, color, lineKey(String(req.query.moves || '').split(/\s+/).filter(Boolean)), source);
        res.status(200).json({ success: true, data: { name, color, ...data } });
    } catch (err) {
        console.error('Ошибка в контроллере getPlayerTree:', err.message);
        res.status(500).json({ success: false, message: req.t('controllers.chessDB.serverError') });
    }
};

/**
 * @desc    Найти партии по имени игрока
 * @route   GET /api/v2/chessdb/player/:name
 * @access  Public
 */
const getPlayerGames = async (req, res) => {
    try {
        const playerName = req.params.name;
        // Экранируем ввод и ограничиваем длину — защита от regex-инъекции / ReDoS
        const safeName = String(playerName).slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const playerRegex = new RegExp(safeName, 'i');
        
        const games = await gameRepo.findByPlayer(playerRegex, 100);

        res.status(200).json({ success: true, data: games });
    } catch (err) {
        console.error("Ошибка в контроллере getPlayerGames:", err.message);
        res.status(500).json({ success: false, message: req.t('controllers.chessDB.serverError') });
    }
};

/**
 * @desc    Найти партии, в которых встретилась указанная позиция
 * @route   GET /api/v2/chessdb/games/:fen
 * @access  Public
 */
const getGamesByPgnHistory = async (req, res) => {
    try {
        const b = req.body || {};
        const { db, min, max } = treeFilters(b);
        const player = typeof b.player === 'string' && b.player.trim() ? b.player.trim().slice(0, 100) : null;
        const games = await openingRepo.gamesByLine({
            sansKey: lineKey(Array.isArray(b.moves) ? b.moves : b.pgn),
            db, minElo: min, maxElo: max, player, color: b.color === 'black' ? 'black' : 'white',
        });
        res.status(200).json({ success: true, data: games });
    } catch (err) {
        console.error('Ошибка в контроллере getGamesByPgnHistory:', err.message);
        res.status(500).json({ success: false, message: req.t('controllers.chessDB.serverError') });
    }
};

module.exports = {
    getOpeningBookByFen,
    getPlayerGames,
    getGamesByPgnHistory,
    getRanges,
    searchPlayers,
    getPlayerTree,
};