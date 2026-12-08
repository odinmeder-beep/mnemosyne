/**
 * Run: node --test apps-script/autocat.test.js
 * Loads logic.js and Code.gs into a fake Apps Script runtime (sheet, properties,
 * UrlFetchApp, triggers) and checks the AI auto-categorize flow end to end.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const HEADERS = ['id', 'url', 'platform', 'title', 'summary', 'note', 'category', 'tags', 'createdAt', 'updatedAt', 'image'];
const CATS = ['AI的👩‍💻', '好笑的😄', '好吃的😋'];

function makeRuntime(options) {
  const opts = options || {};
  const props = Object.assign({ MNEMOSYNE_KEY: 'k' }, opts.props || {});
  const itemRows = (opts.items || []).map((it) => HEADERS.map((h) => {
    if (h === 'category') return (it.category || []).join('; ');
    if (h === 'tags') return (it.tags || []).join(', ');
    return it[h] == null ? '' : String(it[h]);
  }));
  const sheets = {
    items: { values: [HEADERS.slice()].concat(itemRows) },
    categories: { values: [['name', 'color', 'parent', 'createdAt']].concat(CATS.map((c) => [c, '#000000', '', '2026-01-01T00:00:00.000Z'])) },
  };
  const writes = [];
  function sheetApi(name) {
    const sh = sheets[name];
    return {
      getLastRow: () => sh.values.length,
      getMaxRows: () => 1000,
      setFrozenRows() {},
      getRange(r, c, nr, nc) {
        nr = nr || 1;
        nc = nc || 1;
        return {
          getValues: () => {
            const out = [];
            for (let i = 0; i < nr; i++) out.push((sh.values[r - 1 + i] || []).slice(c - 1, c - 1 + nc).map((v) => (v === undefined ? '' : v)));
            return out;
          },
          setValues: (vals) => {
            writes.push({ sheet: name, row: r, values: vals });
            for (let i = 0; i < nr; i++) {
              sh.values[r - 1 + i] = sh.values[r - 1 + i] || [];
              for (let j = 0; j < nc; j++) sh.values[r - 1 + i][c - 1 + j] = vals[i][j];
            }
          },
          setNumberFormat() {},
          setFontWeight() {},
          setValue() {},
        };
      },
    };
  }
  const triggers = [];
  const calls = [];
  const cacheStore = {};
  const ctx = {
    console: { log() {}, error() {} },
    JSON, Date, Math, Object, Array, String, Number, Error, isFinite, parseInt, RegExp,
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: (n) => (sheets[n] ? sheetApi(n) : null) }) },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (k in props ? props[k] : null),
        setProperty: (k, v) => { props[k] = v; },
      }),
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cacheStore[k] || null, getAll: () => ({}), putAll() {}, remove: (k) => { delete cacheStore[k]; } }) },
    Utilities: { getUuid: () => 'uuid-' + Math.random().toString(36).slice(2) },
    ContentService: { createTextOutput: (t) => ({ setMimeType: () => t }), MimeType: { JSON: 'json' } },
    ScriptApp: {
      getProjectTriggers: () => triggers.map((h) => ({ getHandlerFunction: () => h })),
      newTrigger: (h) => ({ timeBased: () => ({ everyDays: () => ({ atHour: () => ({ create: () => { triggers.push(h); } }) }) }) }),
    },
    UrlFetchApp: {
      fetch(url, o) {
        calls.push({ url, options: o });
        return opts.fetch ? opts.fetch(url, o, calls.length) : { getResponseCode: () => 500, getContentText: () => '', getHeaders: () => ({}) };
      },
    },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'logic.js'), 'utf8') + '\nthis.Mnemosyne = Mnemosyne;', ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'Code.gs'), 'utf8'), ctx);
  return { ctx, sheets, writes, props, triggers, calls };
}

function item(id, extra) {
  return Object.assign({ id, url: 'https://example.com/' + id, platform: 'web', title: '標題' + id, summary: '摘要' + id, note: '私人筆記' + id, category: [], tags: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }, extra || {});
}

function reply(code, rows) {
  return { getResponseCode: () => code, getContentText: () => (typeof rows === 'string' ? rows : JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(rows) }] } }] })), getHeaders: () => ({}) };
}

function categoryOf(rt, id) {
  const row = rt.sheets.items.values.find((r) => r[0] === id);
  return row[6];
}

function tagsOf(rt, id) {
  const row = rt.sheets.items.values.find((r) => r[0] === id);
  return row[7];
}

test('autoCategorize fills only uncategorized items with existing categories and leaves unsure ones blank', () => {
  const rt = makeRuntime({
    props: { GEMINI_API_KEY: 'fake-gemini-key-0123456789' },
    items: [item('u1', { tags: ['台中'] }), item('u2'), item('u3'), item('done', { category: ['好吃的😋'], tags: ['舊標'] })],
    fetch: () => reply(200, [
      { n: 1, category: '好笑的😄', confidence: 0.9 },
      { n: 2, category: '自創分類', confidence: 0.99 },
      { n: 3, category: '', confidence: 0 },
    ]),
  });
  const res = rt.ctx.runAutoCategorize_({ ignoreSkip: true });
  assert.equal(res.ok, true);
  assert.equal(res.classified, 1);
  assert.equal(res.unsure, 2);
  assert.equal(res.stopped, '');
  assert.equal(categoryOf(rt, 'u1'), '好笑的😄');
  assert.equal(tagsOf(rt, 'u1'), '台中, AI自動分類');
  assert.equal(categoryOf(rt, 'u2'), '');
  assert.equal(tagsOf(rt, 'u2'), '');
  assert.equal(categoryOf(rt, 'u3'), '');
  assert.equal(tagsOf(rt, 'u3'), '');
  assert.equal(categoryOf(rt, 'done'), '好吃的😋');
  assert.equal(tagsOf(rt, 'done'), '舊標');
  // categories sheet is never written
  assert.equal(rt.writes.some((w) => w.sheet === 'categories'), false);
  // only title/summary/platform/category names are sent: no notes, no ids, key in header only
  assert.equal(rt.calls.length, 1);
  const sent = rt.calls[0].options.payload;
  assert.equal(sent.includes('私人筆記'), false);
  assert.equal(sent.includes('標題u1'), true);
  assert.equal(rt.calls[0].url.includes('fake-gemini-key'), false);
  assert.equal(rt.calls[0].options.headers['x-goog-api-key'], 'fake-gemini-key-0123456789');
  // unsure items are remembered so the daily run does not ask again
  const again = rt.ctx.runAutoCategorize_({ ignoreSkip: false });
  assert.equal(again.classified, 0);
  assert.equal(rt.calls.length, 1);
});

test('autoCategorize does not overwrite a category the user picked while Gemini was thinking', () => {
  let rt;
  rt = makeRuntime({
    props: { GEMINI_API_KEY: 'fake-gemini-key-0123456789' },
    items: [item('u1'), item('u2')],
    fetch: () => {
      const row = rt.sheets.items.values.find((r) => r[0] === 'u1');
      row[6] = '景點的🌸';
      return reply(200, [
        { n: 1, category: '好笑的😄', confidence: 0.9 },
        { n: 2, category: '好吃的😋', confidence: 0.9 },
      ]);
    },
  });
  const res = rt.ctx.runAutoCategorize_({ ignoreSkip: true });
  assert.equal(res.classified, 1);
  assert.equal(categoryOf(rt, 'u1'), '景點的🌸');
  assert.equal(tagsOf(rt, 'u1'), '');
  assert.equal(categoryOf(rt, 'u2'), '好吃的😋');
  assert.equal(tagsOf(rt, 'u2'), 'AI自動分類');
});

test('a 429 stops quietly without writing anything', () => {
  const rt = makeRuntime({
    props: { GEMINI_API_KEY: 'fake-gemini-key-0123456789' },
    items: [item('u1'), item('u2')],
    fetch: () => reply(429, '{"error":{}}'),
  });
  const res = rt.ctx.runAutoCategorize_({ ignoreSkip: true });
  assert.equal(res.ok, true);
  assert.equal(res.stopped, 'rate_limit');
  assert.equal(res.classified, 0);
  assert.equal(rt.writes.length, 0);
  assert.equal(rt.calls.length, 1);
  // daily entry point never throws
  rt.ctx.autoCategorizeDaily();
});

test('server errors, broken JSON and network failures stop quietly', () => {
  const cases = [
    () => reply(500, 'oops'),
    () => reply(200, '<html>not json</html>'),
    () => reply(200, 'text that is not an array'),
    () => { throw new Error('network down'); },
  ];
  cases.forEach((fetch) => {
    const rt = makeRuntime({ props: { GEMINI_API_KEY: 'fake-gemini-key-0123456789' }, items: [item('u1')], fetch });
    const res = rt.ctx.runAutoCategorize_({ ignoreSkip: true });
    assert.equal(res.ok, true);
    assert.equal(res.stopped, 'error');
    assert.equal(res.classified, 0);
    assert.equal(rt.writes.length, 0);
    rt.ctx.autoCategorizeDaily();
  });
});

test('a retired model (404) falls back to the next model', () => {
  const rt = makeRuntime({
    props: { GEMINI_API_KEY: 'fake-gemini-key-0123456789' },
    items: [item('u1')],
    fetch: (url) => (url.includes('gemini-3.1-flash-lite') ? reply(404, 'gone') : reply(200, [{ n: 1, category: 'AI的👩‍💻', confidence: 0.9 }])),
  });
  const res = rt.ctx.runAutoCategorize_({ ignoreSkip: true });
  assert.equal(res.classified, 1);
  assert.equal(rt.calls.length, 2);
});

test('without a Gemini key nothing is called', () => {
  const rt = makeRuntime({ items: [item('u1')] });
  const res = rt.ctx.runAutoCategorize_({ ignoreSkip: true });
  assert.deepEqual(JSON.parse(JSON.stringify(res)), { ok: false, error: 'no_gemini_key' });
  assert.equal(rt.calls.length, 0);
});

test('large backlogs are processed in batches of 25, at most 4 batches per run', () => {
  const many = [];
  for (let i = 0; i < 130; i++) many.push(item('m' + i));
  const rt = makeRuntime({
    props: { GEMINI_API_KEY: 'fake-gemini-key-0123456789' },
    items: many,
    fetch: (url, o) => {
      const n = (JSON.parse(o.payload).contents[0].parts[0].text.match(/"n":/g) || []).length;
      const rows = [];
      for (let i = 1; i <= n; i++) rows.push({ n: i, category: '好笑的😄', confidence: 0.9 });
      return reply(200, rows);
    },
  });
  const res = rt.ctx.runAutoCategorize_({ ignoreSkip: true });
  assert.equal(rt.calls.length, 4);
  assert.equal(res.classified, 100);
  assert.equal(res.remaining, 30);
});

test('setGeminiKey stores the key in script properties and never echoes it', () => {
  const rt = makeRuntime({});
  assert.deepEqual(JSON.parse(JSON.stringify(rt.ctx.handleSetGeminiKey_({ geminiKey: 'short' }))), { ok: false, error: 'bad_request' });
  const res = rt.ctx.handleSetGeminiKey_({ geminiKey: 'fake-gemini-key-0123456789' });
  assert.deepEqual(JSON.parse(JSON.stringify(res)), { ok: true });
  assert.equal(rt.props.GEMINI_API_KEY, 'fake-gemini-key-0123456789');
  const status = rt.ctx.handleAutoCategoryStatus_();
  assert.equal(status.hasKey, true);
  assert.equal(JSON.stringify(status).includes('fake-gemini-key'), false);
});

test('installDailyTrigger is idempotent', () => {
  const rt = makeRuntime({});
  assert.equal(rt.ctx.handleEnsureAutoTrigger_().created, true);
  assert.equal(rt.ctx.handleEnsureAutoTrigger_().created, false);
  assert.equal(rt.triggers.length, 1);
  assert.equal(rt.triggers[0], 'autoCategorizeDaily');
});

test('add with guess:true fills a category from the fetched title only when none was chosen', () => {
  const train = [];
  for (let i = 0; i < 6; i++) {
    train.push(item('f' + i, { title: '台中火鍋美食推薦 ' + i, summary: '好吃的火鍋店 湯頭濃郁', category: ['好吃的😋'] }));
    train.push(item('a' + i, { title: 'Claude 寫程式技巧 ' + i, summary: '用 Claude 做網站 提示詞', category: ['AI的👩‍💻'] }));
  }
  const htmlFor = (url) => {
    const title = String(url).includes('new4') ? '今天天氣不錯' : '新開的火鍋店 湯頭很好吃';
    return '<html><head><title>' + title + '</title></head></html>';
  };
  const fetch = (url) => ({ getResponseCode: () => 200, getContentText: () => htmlFor(url), getHeaders: () => ({ 'Content-Type': 'text/html' }) });
  const rt = makeRuntime({ items: train, fetch });
  const guessed = rt.ctx.handleAdd_({ url: 'https://example.org/new1', guess: true, tags: ['台中'] });
  assert.equal(guessed.ok, true);
  assert.deepEqual(Array.from(guessed.item.category), ['好吃的😋']);
  assert.deepEqual(Array.from(guessed.item.tags), ['台中', 'AI自動分類']);
  const chosen = rt.ctx.handleAdd_({ url: 'https://example.org/new2', guess: true, category: ['好笑的😄'], tags: ['自己選'] });
  assert.deepEqual(Array.from(chosen.item.category), ['好笑的😄']);
  assert.deepEqual(Array.from(chosen.item.tags), ['自己選']);
  const noFlag = rt.ctx.handleAdd_({ url: 'https://example.org/new3' });
  assert.deepEqual(Array.from(noFlag.item.category), []);
  assert.deepEqual(Array.from(noFlag.item.tags), []);
  const unclear = rt.ctx.handleAdd_({ url: 'https://example.org/new4', guess: true });
  assert.deepEqual(Array.from(unclear.item.category), []);
  assert.deepEqual(Array.from(unclear.item.tags), []);
});

test('add stores a client title, keeps the fetched summary and image, and still guesses from the page', () => {
  const train = [];
  for (let i = 0; i < 6; i++) {
    train.push(item('f' + i, { title: '台中火鍋美食推薦 ' + i, summary: '好吃的火鍋店 湯頭濃郁', category: ['好吃的😋'] }));
    train.push(item('a' + i, { title: 'Claude 寫程式技巧 ' + i, summary: '用 Claude 做網站 提示詞', category: ['AI的👩‍💻'] }));
  }
  const html = '<html><head>'
    + '<meta property="og:title" content="新開的火鍋店 湯頭很好吃">'
    + '<meta property="og:description" content="湯頭濃郁的火鍋">'
    + '<meta property="og:image" content="https://cdn.example/pot.jpg">'
    + '<title>ignored</title></head></html>';
  const fetch = () => ({ getResponseCode: () => 200, getContentText: () => html, getHeaders: () => ({ 'Content-Type': 'text/html' }) });
  const rt = makeRuntime({ items: train, fetch });
  const before = rt.calls.length;
  const saved = rt.ctx.handleAdd_({
    url: 'https://example.org/titled',
    title: '  新開的火鍋店 湯頭很好吃  ',
    note: '備註',
    tags: ['台中'],
    guess: true,
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.duplicate, false);
  assert.equal(saved.item.title, '新開的火鍋店 湯頭很好吃');
  assert.equal(saved.item.summary, '湯頭濃郁的火鍋');
  assert.equal(saved.item.image, 'https://cdn.example/pot.jpg');
  assert.deepEqual(Array.from(saved.item.category), ['好吃的😋']);
  assert.deepEqual(Array.from(saved.item.tags), ['台中', 'AI自動分類']);
  assert.equal(rt.calls.length, before + 1);
  const row = rt.sheets.items.values.find((r) => r[1] === 'https://example.org/titled');
  assert.equal(row[3], '新開的火鍋店 湯頭很好吃');
  assert.equal(row[4], '湯頭濃郁的火鍋');
  assert.equal(row[10], 'https://cdn.example/pot.jpg');

  const custom = rt.ctx.handleAdd_({ url: 'https://example.org/custom', title: '我打的標題' });
  assert.equal(custom.item.title, '我打的標題');
  assert.equal(custom.item.summary, '湯頭濃郁的火鍋');
  assert.equal(custom.item.image, 'https://cdn.example/pot.jpg');
  assert.deepEqual(Array.from(custom.item.category), []);

  const omitted = rt.ctx.handleAdd_({ url: 'https://example.org/omitted' });
  assert.equal(omitted.item.title, '新開的火鍋店 湯頭很好吃');
  assert.equal(omitted.item.summary, '湯頭濃郁的火鍋');

  const blank = rt.ctx.handleAdd_({ url: 'https://example.org/blank', title: '   ' });
  assert.equal(blank.item.title, '新開的火鍋店 湯頭很好吃');

  const dup = rt.ctx.handleAdd_({ url: 'https://example.org/titled/', title: '別的標題' });
  assert.equal(dup.ok, true);
  assert.equal(dup.duplicate, true);
  assert.equal(dup.item.title, '新開的火鍋店 湯頭很好吃');
  assert.equal(rt.ctx.handleAdd_({ url: 'https://example.org/bad-title', title: 1 }).error, 'bad_request');
});
