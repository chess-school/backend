// Unit: автогенерация страниц сайта. Тестируем чистые функции (промпт/парс) и полный цикл
// generatePages с ИНЪЕКЦИЕЙ claude (без реального запроса к API) и фейковым репозиторием.
const test = require('node:test');
const assert = require('node:assert/strict');
const svc = require('../../v2/services/siteGenerate.service');

test('buildPrompt: содержит имя клуба, язык и схему', () => {
  const p = svc.buildPrompt({ text: 'Hello', urls: ['https://x.test/a'], clubName: 'Hetman', lang: 'pl' });
  assert.match(p, /Hetman/);
  assert.match(p, /Polish/);
  assert.match(p, /"pages"/);
  assert.match(p, /https:\/\/x\.test\/a/);
});

test('parseGenerated: срезает ```json-ограждение и достаёт pages', () => {
  const raw = 'Here you go:\n```json\n{"pages":{"home":{"title":"H","blocks":[]}}}\n```\nDone.';
  const pages = svc.parseGenerated(raw);
  assert.ok(pages.home);
  assert.equal(pages.home.title, 'H');
});

test('parseGenerated: достаёт объект без ограждения (по первой { и последней })', () => {
  const pages = svc.parseGenerated('prefix {"pages":{"about":{"blocks":[]}}} suffix');
  assert.ok(pages.about);
});

test('parseGenerated: бросает, если нет pages', () => {
  assert.throws(() => svc.parseGenerated('{"foo":1}'), /pages/);
});

test('generatePages: цикл промпт→claude→санитайз→upsert черновиков', async () => {
  const modelJson = {
    pages: {
      home: { title: 'Welcome', blocks: [
        { type: 'heading', props: { text: 'Hi', level: 1, align: 'center' } },
        { type: 'text', props: { text: 'Join us' } },
        { type: 'script', props: { text: '<script>bad</script>' } }, // неизвестный тип → выбросится
      ] },
      about: { title: 'About', blocks: [{ type: 'text', props: { text: 'We teach chess' } }] },
      coaches: { title: 'Coaches', blocks: [] }, // пустые — пропускаем
    },
  };
  const runClaude = async () => '```json\n' + JSON.stringify(modelJson) + '\n```';

  const calls = [];
  const repo = {
    getVersion: async () => 0,
    upsertDraft: async (clubId, slug, data) => { calls.push({ clubId, slug, data }); return { slug, ...data }; },
  };

  const summary = await svc.generatePages({
    clubId: 'club1', text: 'source', urls: [], clubName: 'Hetman', lang: 'en', updatedBy: 'u1', repo, runClaude,
  });

  // home (2 валидных блока, script выброшен) + about (1); coaches пустой — не сохранён
  assert.deepEqual(summary, { pages: [{ slug: 'home', blocks: 2 }, { slug: 'about', blocks: 1 }], unreadable: [] });
  const home = calls.find((c) => c.slug === 'home');
  assert.equal(home.data.title, 'Welcome');
  assert.equal(home.data.version, 1);
  assert.equal(home.data.blocks.length, 2);
  assert.equal(home.data.blocks[0].type, 'heading');
  // текст-строка превратилась в многоязычный объект (sanitizeBlocks)
  assert.equal(typeof home.data.blocks[0].props.text, 'object');
  assert.ok(home.data.blocks[0].props.text.en || home.data.blocks[0].props.text.pl);
});

test('generatePages: мусор вместо JSON → SiteGenError GEN_EMPTY (502)', async () => {
  const repo = { getVersion: async () => 0, upsertDraft: async () => ({}) };
  await assert.rejects(
    svc.generatePages({ clubId: 'c', text: 't', urls: [], repo, runClaude: async () => 'no json here' }),
    (e) => e instanceof svc.SiteGenError && e.statusCode === 502 && e.code === 'GEN_EMPTY',
  );
});

test('fetchableHosts: только публичные домены, без IP/localhost, www срезается', () => {
  assert.deepEqual(
    svc.fetchableHosts(['https://www.Club.pl/a', 'http://127.0.0.1/x', 'http://localhost:3000', 'https://fb.com/p', 'bad url']),
    ['club.pl', 'fb.com'],
  );
});

// Фейковый клиент SDK: отдаёт заготовленные ответы по очереди и запоминает параметры запросов.
const fakeClient = (responses) => {
  const calls = [];
  return {
    calls,
    beta: { messages: { stream: (params) => {
      calls.push(JSON.parse(JSON.stringify(params)));
      const r = responses.shift();
      return { finalMessage: async () => r };
    } } },
  };
};

test('runClaudeRaw: web_fetch только при ссылках, домены ограничены, pause_turn продолжается с container', async () => {
  const client = fakeClient([
    { stop_reason: 'pause_turn', container: { id: 'cnt_1' }, content: [{ type: 'server_tool_use', id: 's1', name: 'web_fetch', input: { url: 'https://www.club.pl/about/' } }] },
    { stop_reason: 'end_turn', content: [
      { type: 'web_fetch_tool_result', tool_use_id: 's1', content: { type: 'web_fetch_result', url: 'https://club.pl/about' } },
      { type: 'text', text: '{"pages":' }, { type: 'text', text: '{}}' },
    ] },
  ]);
  const out = await svc.runClaudeRaw('P', { urls: ['https://club.pl/about'], client });
  assert.deepEqual(out, { text: '{"pages":{}}', unreadable: [] });
  assert.equal(client.calls.length, 2);
  assert.equal(client.calls[0].model, 'claude-opus-5-5');
  assert.deepEqual(client.calls[0].tools[0].allowed_domains, ['club.pl']);
  assert.equal(client.calls[0].tools[0].type, 'web_fetch_20260318');
  assert.equal(client.calls[1].container, 'cnt_1');
  assert.equal(client.calls[1].messages.length, 2); // ответ с паузой добавлен как assistant без лишнего "continue"
  assert.equal(client.calls[1].messages[1].role, 'assistant');
});

test('runClaudeRaw: без ссылок инструментов нет', async () => {
  const client = fakeClient([{ stop_reason: 'end_turn', content: [{ type: 'text', text: 'x' }] }]);
  await svc.runClaudeRaw('P', { urls: [], client });
  assert.equal(client.calls[0].tools, undefined);
});

test('runClaudeRaw: refusal и max_tokens → понятные ошибки', async () => {
  await assert.rejects(
    svc.runClaudeRaw('P', { client: fakeClient([{ stop_reason: 'refusal', content: [] }]) }),
    (e) => e.code === 'GEN_REFUSED' && e.statusCode === 422,
  );
  await assert.rejects(
    svc.runClaudeRaw('P', { client: fakeClient([{ stop_reason: 'max_tokens', content: [] }]) }),
    (e) => e.code === 'GEN_TRUNCATED',
  );
});

test('runClaudeRaw: без ANTHROPIC_API_KEY → 503 AI_DISABLED', async () => {
  const saved = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  try {
    await assert.rejects(svc.runClaudeRaw('P'), (e) => e.code === 'AI_DISABLED' && e.statusCode === 503);
  } finally {
    if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved;
  }
});

test('runClaudeRaw: ссылка с ошибкой web_fetch или вовсе не открытая попадает в unreadable', async () => {
  const client = fakeClient([
    { stop_reason: 'end_turn', content: [
      { type: 'server_tool_use', id: 's1', name: 'web_fetch', input: { url: 'https://club.pl/404' } },
      { type: 'web_fetch_tool_result', tool_use_id: 's1', content: { type: 'web_fetch_tool_error', error_code: 'url_not_accessible' } },
      { type: 'text', text: '{"pages":{}}' },
    ] },
  ]);
  const out = await svc.runClaudeRaw('P', { urls: ['https://club.pl/404', 'https://other.pl/x'], client });
  assert.deepEqual(out.unreadable, ['https://club.pl/404', 'https://other.pl/x']);
});

test('generatePages: только ссылки, и ни одна не прочиталась → 422 URLS_UNREADABLE, черновики не пишутся', async () => {
  const writes = [];
  const repo = { getVersion: async () => 0, upsertDraft: async (...a) => { writes.push(a); } };
  const runClaude = async () => ({ text: '{"pages":{"home":{"title":"H","blocks":[{"type":"text","props":{"text":"generic"}}]}}}', unreadable: ['https://bad.pl'] });
  await assert.rejects(
    svc.generatePages({ clubId: 'c', text: '', urls: ['https://bad.pl'], repo, runClaude }),
    (e) => e.code === 'URLS_UNREADABLE' && e.statusCode === 422 && e.extra.unreadable[0] === 'https://bad.pl',
  );
  assert.equal(writes.length, 0);

  // Есть текст — страницы пишутся, а нечитаемая ссылка возвращается для предупреждения.
  const ok = await svc.generatePages({ clubId: 'c', text: 'about us', urls: ['https://bad.pl'], repo, runClaude });
  assert.deepEqual(ok.unreadable, ['https://bad.pl']);
  assert.equal(writes.length, 1);
});

test('buildPrompt: тексты просим на трёх языках', () => {
  const p = svc.buildPrompt({ text: 'x', clubName: 'H' });
  assert.match(p, /"pl":"\.\.\.","uk":"\.\.\.","en":"\.\.\."/);
});
