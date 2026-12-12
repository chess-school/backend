// Разбор movetext PGN в список SAN и нормализованная строка ходов для поиска по префиксу.
// Общий для импорта партий, построения дерева вариантов и API дерева игрока.

const SANS_PLIES = 60; // сколько полуходов хранить в games.sans

// Убираем комментарии {..} и ;.., варианты (..) любой вложенности, NAG $n, номера ходов, результат.
function sanTokens(an) {
  let s = String(an || '').replace(/\{[^}]*\}/g, ' ').replace(/;[^\n]*/g, ' ');
  let prev;
  do { prev = s; s = s.replace(/\([^()]*\)/g, ' '); } while (s !== prev);
  const out = [];
  for (let t of s.split(/\s+/)) {
    if (!t) continue;
    t = t.replace(/^\d+\.+/, ''); // "12." / "12..." / "1.e4"
    if (!t || t[0] === '$' || t === '1-0' || t === '0-1' || t === '1/2-1/2' || t === '*') continue;
    t = normSan(t);
    if (t) out.push(t);
  }
  return out;
}

// Один ход SAN к единому виду: без !? и знаков шаха/мата, рокировка буквой O.
// Шах убираем, чтобы ходы из PGN и из chess.js (с «+») совпадали при поиске по префиксу.
function normSan(t) {
  return String(t).replace(/[!?]+$/, '').replace(/[+#]+$/, '')
    .replace(/^0-0-0/, 'O-O-O').replace(/^0-0/, 'O-O');
}

// Строка для games.sans: каждый ход с пробелом в конце — префикс 'e4 c5 ' не совпадёт с 'e4 c55'.
const toSansKey = (tokens, plies = SANS_PLIES) => tokens.slice(0, plies).map((t) => `${normSan(t)} `).join('');

module.exports = { sanTokens, normSan, toSansKey, SANS_PLIES };
