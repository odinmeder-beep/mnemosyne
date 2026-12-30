/**
 * Run: node --test apps-script/ledger.test.js
 * Loads logic.js and Code.gs into a fake Apps Script runtime and checks
 * ledger actions, first-use sheet creation, and that bookmark actions still work.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const HEADERS = ['id', 'url', 'platform', 'title', 'summary', 'note', 'category', 'tags', 'createdAt', 'updatedAt', 'image'];
const TEST_KEY = 'test-key-not-real';

function makeRuntime(options) {
  const opts = options || {};
  const props = Object.assign({ MNEMOSYNE_KEY: TEST_KEY }, opts.props || {});
  const itemRows = (opts.items || []).map((it) => HEADERS.map((h) => {
    if (h === 'category') return (it.category || []).join('; ');
    if (h === 'tags') return (it.tags || []).join(', ');
    return it[h] == null ? '' : String(it[h]);
  }));
  const sheets = {
    items: { values: [HEADERS.slice()].concat(itemRows) },
    categories: { values: [['name', 'color', 'parent', 'createdAt']] },
  };
  if (opts.ledger) sheets['記帳'] = { values: opts.ledger };
  if (opts.ledgerCategories) sheets['記帳分類'] = { values: opts.ledgerCategories };

  function sheetApi(name) {
    const sh = sheets[name];
    return {
      getLastRow: () => sh.values.length,
      getMaxRows: () => 1000,
      setFrozenRows() {},
      appendRow(row) {
        sh.values.push(row.slice());
      },
      deleteRow(rowNumber) {
        sh.values.splice(rowNumber - 1, 1);
      },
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
            for (let i = 0; i < nr; i++) {
              sh.values[r - 1 + i] = sh.values[r - 1 + i] || [];
              for (let j = 0; j < nc; j++) sh.values[r - 1 + i][c - 1 + j] = vals[i][j];
            }
          },
          setNumberFormat() {},
          setFontWeight() {},
          setValue(value) {
            sh.values[r - 1] = sh.values[r - 1] || [];
            sh.values[r - 1][c - 1] = value;
          },
        };
      },
    };
  }

  const cacheStore = {};
  const ctx = {
    console: { log() {}, error() {} },
    JSON, Date, Math, Object, Array, String, Number, Error, isFinite, parseInt, RegExp,
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({
        getSheetByName: (n) => (sheets[n] ? sheetApi(n) : null),
        insertSheet: (n) => {
          sheets[n] = { values: [[]] };
          return sheetApi(n);
        },
      }),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (k in props ? props[k] : null),
        setProperty: (k, v) => { props[k] = v; },
      }),
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cacheStore[k] || null, getAll: () => ({}), putAll() {}, remove: (k) => { delete cacheStore[k]; } }) },
    Utilities: { getUuid: (() => { let n = 0; return () => 'exp-' + (++n); })() },
    ContentService: { createTextOutput: (t) => ({ setMimeType: () => t }), MimeType: { JSON: 'json' } },
    ScriptApp: {
      getProjectTriggers: () => [],
      newTrigger: () => ({ timeBased: () => ({ everyDays: () => ({ atHour: () => ({ create() {} }) }) }) }),
    },
    UrlFetchApp: { fetch() { return { getResponseCode: () => 500, getContentText: () => '', getHeaders: () => ({}) }; } },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'logic.js'), 'utf8') + '\nthis.Mnemosyne = Mnemosyne;', ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'Code.gs'), 'utf8'), ctx);
  return { ctx, sheets, props };
}

function post(rt, body) {
  return JSON.parse(rt.ctx.doPost({ postData: { contents: JSON.stringify(body) } }));
}

function item(id) {
  return {
    id,
    url: 'https://example.com/' + id,
    platform: 'web',
    title: '標題' + id,
    summary: '',
    note: '',
    category: [],
    tags: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    image: '',
  };
}

test('listLedger creates the ledger sheets on first use and seeds default categories', () => {
  const rt = makeRuntime({ items: [item('keep')] });
  const beforeItems = JSON.stringify(rt.sheets.items.values);
  const res = post(rt, { key: TEST_KEY, action: 'listLedger' });
  assert.equal(res.ok, true);
  assert.deepEqual(res.expenses, []);
  assert.deepEqual(res.categories.map((row) => row.name), ['餐飲', '交通', '購物', '育兒', '娛樂', '其他']);
  assert.equal(rt.sheets['記帳'].values[0][0], 'id');
  assert.equal(rt.sheets['記帳分類'].values[0][0], 'name');
  assert.equal(JSON.stringify(rt.sheets.items.values), beforeItems);
});

test('expense add, update, delete and month data stay on the ledger sheets', () => {
  const rt = makeRuntime({ items: [item('keep')] });
  const added = post(rt, { key: TEST_KEY, action: 'addExpense', amount: 180, category: '餐飲', date: '2026-12-30', note: '午餐' });
  assert.equal(added.ok, true);
  assert.equal(added.expense.amount, 180);
  assert.equal(added.expense.category, '餐飲');
  const second = post(rt, { key: TEST_KEY, action: 'addExpense', amount: 40, category: '交通', date: '2026-12-29' });
  assert.equal(second.ok, true);
  const listed = post(rt, { key: TEST_KEY, action: 'listLedger' });
  assert.equal(listed.expenses.length, 2);
  assert.equal(listed.expenses[0].id, added.expense.id);
  const updated = post(rt, { key: TEST_KEY, action: 'updateExpense', id: added.expense.id, amount: 200, note: '晚餐' });
  assert.equal(updated.ok, true);
  assert.equal(updated.expense.amount, 200);
  assert.equal(updated.expense.note, '晚餐');
  const removed = post(rt, { key: TEST_KEY, action: 'deleteExpense', id: second.expense.id });
  assert.equal(removed.ok, true);
  const after = post(rt, { key: TEST_KEY, action: 'listLedger' });
  assert.equal(after.expenses.length, 1);
  assert.equal(after.expenses[0].amount, 200);
  const bookmarks = post(rt, { key: TEST_KEY, action: 'list' });
  assert.equal(bookmarks.ok, true);
  assert.equal(bookmarks.items.length, 1);
  assert.equal(bookmarks.items[0].id, 'keep');
});

test('ledger category rename and delete update expenses, and bookmark list still works', () => {
  const rt = makeRuntime({ items: [item('keep')] });
  post(rt, { key: TEST_KEY, action: 'listLedger' });
  post(rt, { key: TEST_KEY, action: 'addExpense', amount: 90, category: '交通', date: '2026-12-30' });
  const renamed = post(rt, { key: TEST_KEY, action: 'renameLedgerCategory', from: '交通', to: '通勤' });
  assert.equal(renamed.ok, true);
  assert.equal(renamed.changed, 1);
  let listed = post(rt, { key: TEST_KEY, action: 'listLedger' });
  assert.equal(listed.expenses[0].category, '通勤');
  assert.equal(listed.categories.some((row) => row.name === '通勤'), true);
  const deleted = post(rt, { key: TEST_KEY, action: 'deleteLedgerCategory', name: '通勤' });
  assert.equal(deleted.ok, true);
  listed = post(rt, { key: TEST_KEY, action: 'listLedger' });
  assert.equal(listed.expenses[0].category, '其他');
  assert.equal(listed.categories.some((row) => row.name === '通勤'), false);
  const bookmarks = post(rt, { key: TEST_KEY, action: 'list' });
  assert.equal(bookmarks.items[0].title, '標題keep');
});

test('ledger writes reject a bad amount and a missing key does not touch sheets', () => {
  const rt = makeRuntime({ items: [item('keep')] });
  const bad = post(rt, { key: TEST_KEY, action: 'addExpense', amount: 0, category: '餐飲', date: '2026-12-30' });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'bad_request');
  const listed = post(rt, { key: TEST_KEY, action: 'listLedger' });
  assert.equal(listed.expenses.length, 0);
  const denied = post(rt, { key: 'wrong', action: 'addExpense', amount: 10, category: '餐飲', date: '2026-12-30' });
  assert.equal(denied.ok, false);
  assert.equal(denied.error, 'unauthorized');
  const afterDenied = post(rt, { key: TEST_KEY, action: 'listLedger' });
  assert.equal(afterDenied.expenses.length, 0);
  const bookmarks = post(rt, { key: TEST_KEY, action: 'list' });
  assert.equal(bookmarks.ok, true);
});

test('invoice number is stored, validated, and duplicate invoices warn unless confirmed', () => {
  const rt = makeRuntime({ items: [item('keep')] });
  const first = post(rt, {
    key: TEST_KEY,
    action: 'addExpense',
    amount: 190,
    category: '餐飲',
    date: '2026-12-30',
    note: '御飯糰×2、拿鐵',
    invoiceNumber: 'XY98765432',
  });
  assert.equal(first.ok, true);
  assert.equal(first.expense.invoiceNumber, 'XY98765432');
  const bad = post(rt, {
    key: TEST_KEY,
    action: 'addExpense',
    amount: 10,
    category: '餐飲',
    date: '2026-12-30',
    invoiceNumber: 'BAD',
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'bad_request');
  const dup = post(rt, {
    key: TEST_KEY,
    action: 'addExpense',
    amount: 190,
    category: '餐飲',
    date: '2026-12-30',
    invoiceNumber: 'xy98765432',
  });
  assert.equal(dup.ok, false);
  assert.equal(dup.error, 'duplicate_invoice');
  const allowed = post(rt, {
    key: TEST_KEY,
    action: 'addExpense',
    amount: 190,
    category: '餐飲',
    date: '2026-12-30',
    invoiceNumber: 'XY98765432',
    allowDuplicateInvoice: true,
  });
  assert.equal(allowed.ok, true);
  const listed = post(rt, { key: TEST_KEY, action: 'listLedger' });
  assert.equal(listed.expenses.filter((row) => row.invoiceNumber === 'XY98765432').length, 2);
  const bookmarks = post(rt, { key: TEST_KEY, action: 'list' });
  assert.equal(bookmarks.items[0].id, 'keep');
});

test('existing ledger rows without an invoice number still load after the new column is added', () => {
  const rt = makeRuntime({
    items: [item('keep')],
    ledger: [
      ['id', 'amount', 'category', 'date', 'note', 'createdAt', 'updatedAt'],
      ['old-1', '80', '餐飲', '2026-12-01', '舊帳', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'],
    ],
    ledgerCategories: [['name', 'createdAt'], ['餐飲', '2026-01-01T00:00:00.000Z']],
  });
  const listed = post(rt, { key: TEST_KEY, action: 'listLedger' });
  assert.equal(listed.ok, true);
  assert.equal(listed.expenses.length, 1);
  assert.equal(listed.expenses[0].id, 'old-1');
  assert.equal(listed.expenses[0].amount, 80);
  assert.equal(listed.expenses[0].invoiceNumber, '');
  assert.equal(rt.sheets['記帳'].values[0][7], 'invoiceNumber');
  assert.equal(rt.sheets['記帳'].values[1][1], '80');
});

test('setup creates ledger sheets without changing existing bookmark rows', () => {
  const rt = makeRuntime({ items: [item('keep')] });
  const before = JSON.stringify(rt.sheets.items.values);
  assert.equal(rt.ctx.setup(), 'ok');
  assert.equal(JSON.stringify(rt.sheets.items.values), before);
  assert.ok(rt.sheets['記帳']);
  assert.ok(rt.sheets['記帳分類']);
});
