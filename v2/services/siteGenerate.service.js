// Автогенерация страниц сайта клуба через Claude API (официальный SDK). Модель читает присланный
// текст + публичные ссылки (серверный web_fetch на стороне Anthropic — у модели нет доступа к нашему
// серверу, файлам или shell) и возвращает СТРОГИЙ JSON по нашей схеме блоков; мы прогоняем его через
// sanitizeBlocks (срезает HTML/мусор/неизвестные типы) и кладём черновиками. Владелец потом правит/публикует.
// Ключ — ANTHROPIC_API_KEY в .env; без него генерация отключена (503 AI_DISABLED).
const { sanitizeBlocks } = require('./sitePage.service');

const PAGES = ['home', 'about', 'coaches', 'achievements'];
const MODEL = process.env.SITE_GEN_MODEL || 'claude-opus-5-5';
const CLAUDE_TIMEOUT = Number(process.env.SITE_GEN_TIMEOUT_MS || 300000); // 5 мин на запрос к API
const MAX_RESUMES = 5; // pause_turn: серверный цикл инструментов упёрся в лимит итераций — продолжаем

class SiteGenError extends Error {
  constructor(statusCode, code, message, extra) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.extra = extra;
  }
}

// Строгий промпт: Claude возвращает ТОЛЬКО JSON нашей схемы (plain-строки, без картинок).
const buildPrompt = ({ text = '', urls = [], clubName = 'the club', clubSlug = '' }) => {
  const urlBlock = urls.length
    ? `\nAlso fetch and read these public URLs with the web_fetch tool, extract anything useful, and SKIP any you cannot access (login-walled feeds like a private Facebook timeline will not work — just ignore them):\n${urls.map((u) => `- ${u}`).join('\n')}\n`
    : '';
  const textBlock = text ? `\nSource material provided by the club owner:\n"""\n${String(text).slice(0, 20000)}\n"""\n` : '';
  // CTA баннера ведёт на запись именно в ЭТОТ клуб (а не на общую регистрацию платформы).
  const joinUrl = clubSlug ? `/register?club=${clubSlug}` : '/register';
  return `You are generating public website content for a chess club called "${clubName}".
The site is shown in three languages: Polish (pl), Ukrainian (uk) and English (en). Every visible text value is an object
{"pl":"...","uk":"...","en":"..."} with the SAME content written natively in each language (translate the source material as needed;
never copy one language into the other fields).
${textBlock}${urlBlock}
Produce content for four pages: home, about, coaches, achievements.
Output ONLY a single JSON object — no prose, no explanations, no markdown code fences — with EXACTLY this shape:
{"pages":{"home":{"title":"...","blocks":[BLOCK,...]},"about":{"title":"...","blocks":[...]},"coaches":{"title":"...","blocks":[...]},"achievements":{"title":"...","blocks":[...]}}}
"title" is a short internal page name in Polish (plain string). In the blocks below, T means {"pl":"...","uk":"...","en":"..."}.
Each BLOCK is one of:
{"type":"heading","props":{"text":T,"level":1,"align":"left"}}   (level 1|2|3; align left|center|right)
{"type":"text","props":{"text":T,"align":"left"}}
{"type":"quote","props":{"text":T,"author":"..."}}   (author is a plain string: a name as written in the source)
{"type":"banner","props":{"title":T,"subtitle":T,"buttonLabel":T,"buttonUrl":"${joinUrl}","bgColor":"#2B50E0"}}
{"type":"divider","props":{}}
Rules:
- All text is PLAIN text. No HTML, no markdown.
- NEVER invent facts. Do not make up images, photos, names of real people, coach titles (GM/IM/FM), ratings, numbers, prices, awards, achievements, quotes or testimonials. Use ONLY what appears in the source material above.
- If the source lacks a specific fact, simply OMIT that block or sentence — do NOT write filler. NEVER write placeholder or instructional copy addressed to the editor (forbidden: "this is a starting point", "placeholder", "ready for you to edit", "add your story/logo/photo here", "lorem ipsum", "edit this"). Every block must read as finished, public-facing copy.
- A block with nothing real to say must be dropped entirely rather than filled with generic text.
- 4 to 10 blocks per page. Headlines are benefits, not labels (e.g. "Learn to think three moves ahead", not "About us").
- The public site header already shows the club name and city, so do NOT open the home page by repeating the club name as the first heading — open with a value-proposition headline instead.
- Start each page with a heading (level 1 for home, level 2 for others).
- Use a banner (with its "${joinUrl}" button) only on the home page.
- If a URL could not be fetched, do not guess its content.`;
};

// Домены для allowed_domains web_fetch: только обычные публичные имена (без IP, localhost и т.п.).
const fetchableHosts = (urls = []) => {
  const hosts = new Set();
  for (const u of urls) {
    let h;
    try { h = new URL(u).hostname.toLowerCase(); } catch { continue; }
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(h)) continue; // отсекает IP, localhost, однословные имена
    hosts.add(h.replace(/^www\./, ''));
  }
  return [...hosts].slice(0, 64);
};

// Сравнение ссылок без хвостового слэша/якоря/регистра хоста.
const normUrl = (u) => {
  try {
    const x = new URL(u);
    x.hash = '';
    return `${x.protocol}//${x.hostname.toLowerCase().replace(/^www\./, '')}${x.pathname.replace(/\/+$/, '')}${x.search}`;
  } catch { return String(u).trim(); }
};

let defaultClient = null;
const getClient = () => {
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new SiteGenError(503, 'AI_DISABLED', 'AI site generation is not configured.');
  }
  if (!defaultClient) {
    const Anthropic = require('@anthropic-ai/sdk');
    defaultClient = new Anthropic({ timeout: CLAUDE_TIMEOUT, maxRetries: 2 });
  }
  return defaultClient;
};

// Возвращает текст ответа модели. client инъектируется в тестах.
async function runClaudeRaw(prompt, { urls = [], client } = {}) {
  const api = client || getClient();
  const hosts = fetchableHosts(urls);
  const tools = hosts.length
    ? [{ type: 'web_fetch_20260318', name: 'web_fetch', allowed_domains: hosts, max_uses: 15, max_content_tokens: 30000 }]
    : undefined;
  const messages = [{ role: 'user', content: prompt }];
  let container;
  // Какие ссылки модель реально прочитала: server_tool_use (id → url) + web_fetch_tool_result без ошибки.
  const fetchUrlById = new Map();
  const fetchedOk = new Set();
  const collectFetches = (content) => {
    for (const b of content || []) {
      if (b.type === 'server_tool_use' && b.name === 'web_fetch' && b.input && b.input.url) fetchUrlById.set(b.id, b.input.url);
      if (b.type === 'web_fetch_tool_result' && b.content && b.content.type !== 'web_fetch_tool_error') {
        const u = fetchUrlById.get(b.tool_use_id);
        if (u) fetchedOk.add(normUrl(u));
      }
    }
  };

  for (let i = 0; i <= MAX_RESUMES; i++) {
    const msg = await api.beta.messages.stream({
      model: MODEL,
      max_tokens: 32000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default', // отказ классификатора → API сам повторяет запрос на запасной модели
      output_config: { effort: 'medium' },
      messages,
      ...(tools ? { tools } : {}),
      ...(container ? { container } : {}),
    }).finalMessage();

    if (msg.container && msg.container.id) container = msg.container.id;
    collectFetches(msg.content);
    if (msg.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: msg.content });
      continue;
    }
    if (msg.stop_reason === 'refusal') {
      throw new SiteGenError(422, 'GEN_REFUSED', 'The AI declined to generate content from this material.');
    }
    if (msg.stop_reason === 'max_tokens') {
      throw new SiteGenError(502, 'GEN_TRUNCATED', 'The AI response was cut off. Try shorter source material.');
    }
    const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    return { text, unreadable: urls.filter((u) => !fetchedOk.has(normUrl(u))) };
  }
  throw new SiteGenError(502, 'GEN_TIMEOUT', 'The AI took too many steps reading the links.');
}

// Из текста модели достаём JSON-объект (срезаем ```-ограждения / прелюдию/эпилог).
const parseGenerated = (resultStr) => {
  let s = String(resultStr).trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  else {
    const i = s.indexOf('{');
    const j = s.lastIndexOf('}');
    if (i >= 0 && j > i) s = s.slice(i, j + 1);
  }
  const obj = JSON.parse(s);
  const pages = obj && obj.pages;
  if (!pages || typeof pages !== 'object') throw new Error('generated JSON has no "pages" object');
  return pages;
};

// Полный цикл: промпт → claude → парс → санитайз → апсерт черновиков.
// repo и runClaude инъектируются (в проде — sitePage.repo и runClaudeRaw).
const generatePages = async ({ clubId, text, urls = [], clubName, clubSlug, updatedBy, repo, runClaude = runClaudeRaw }) => {
  const prompt = buildPrompt({ text, urls, clubName, clubSlug });
  const raw = await runClaude(prompt, { urls });
  // runClaude отдаёт { text, unreadable } (в тестах допускаем и просто строку — тогда все ссылки считаем прочитанными).
  const resultText = typeof raw === 'string' ? raw : raw.text;
  const unreadable = typeof raw === 'string' ? [] : raw.unreadable || [];
  // Ничего, кроме ссылок, не дали, и ни одна не открылась: страницы были бы общими словами — не пишем их.
  if (!String(text || '').trim() && urls.length && unreadable.length === urls.length) {
    throw new SiteGenError(422, 'URLS_UNREADABLE', 'None of the links could be read. Check that they are public, or paste the text instead.', { unreadable });
  }
  let pages;
  try {
    pages = parseGenerated(resultText);
  } catch {
    throw new SiteGenError(502, 'GEN_EMPTY', 'The AI did not return usable content. Try adding more text or a clearer document.');
  }

  const summary = [];
  for (const slug of PAGES) {
    const p = pages[slug];
    if (!p || typeof p !== 'object') continue;
    const blocks = sanitizeBlocks(Array.isArray(p.blocks) ? p.blocks : []);
    if (!blocks.length) continue;
    const title = typeof p.title === 'string' ? p.title.trim().slice(0, 160) : '';
    const existingVersion = await repo.getVersion(clubId, slug);
    const version = (existingVersion || 0) + 1;
    await repo.upsertDraft(clubId, slug, { title, blocks, version, updatedBy });
    summary.push({ slug, blocks: blocks.length });
  }
  return { pages: summary, unreadable };
};

module.exports = { normUrl, buildPrompt, parseGenerated, generatePages, runClaudeRaw, fetchableHosts, SiteGenError, PAGES };
