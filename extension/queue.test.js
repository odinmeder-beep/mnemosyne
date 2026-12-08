/**
 * Run: node --test extension/queue.test.js extension/background.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const queue = require('./queue.js');

test('normalizeItem keeps the save fields and drops anything else, including a key', () => {
  const item = queue.normalizeItem({
    url: '  https://example.com/a  ',
    title: '  分頁標題 ',
    note: ' 註 ',
    category: [' 閱讀 ', '', 1, '  '],
    tags: ['稍後', '  ', '新聞'],
    key: 'should-not-stick',
    summary: 'nope',
  }, '2026-03-01T00:00:00.000Z', 'q-1');
  assert.deepEqual(item, {
    localId: 'q-1',
    url: 'https://example.com/a',
    title: '分頁標題',
    note: '註',
    category: ['閱讀'],
    tags: ['稍後', '新聞'],
    createdAt: '2026-03-01T00:00:00.000Z',
  });
  assert.equal(Object.prototype.hasOwnProperty.call(item, 'key'), false);
});

test('addPayload sends a title only when the user typed one', () => {
  const base = queue.normalizeItem({ url: 'https://example.com/a', title: '', note: 'n' }, 't', 'q-1');
  assert.deepEqual(queue.addPayload(base), {
    url: 'https://example.com/a',
    note: 'n',
    category: [],
    tags: [],
  });
  const titled = queue.normalizeItem({ url: 'https://example.com/a', title: '標題' }, 't', 'q-2');
  assert.equal(queue.addPayload(titled).title, '標題');
  assert.equal(Object.prototype.hasOwnProperty.call(queue.addPayload(titled), 'key'), false);
});

test('itemsFromStorage keeps queued saves across a restart snapshot and ignores the api key', () => {
  const stored = {
    'mnemosyne.key': 'test-key',
    'mnemosyne.categories': [{ name: '閱讀' }],
    'mnemosyne.outbox.': { localId: '', url: 'https://example.com/skip' },
    'other': { localId: 'nope', url: 'https://example.com/nope' },
    [queue.storageKey('q-2')]: { localId: 'q-2', url: 'https://example.com/b', title: 'B', createdAt: '2026-03-02T00:00:00.000Z' },
    [queue.storageKey('q-1')]: { localId: 'q-1', url: 'https://example.com/a', title: 'A', createdAt: '2026-03-01T00:00:00.000Z' },
  };
  const items = queue.itemsFromStorage(stored);
  assert.deepEqual(items.map((item) => item.localId), ['q-1', 'q-2']);
  assert.equal(JSON.stringify(items).includes('test-key'), false);
  assert.equal(queue.itemsFromStorage(null).length, 0);
});

test('failures that can succeed later stay queued, and permanent request errors are dropped', () => {
  assert.equal(queue.classifyFailure('network'), 'retry');
  assert.equal(queue.classifyFailure('bad_response'), 'retry');
  assert.equal(queue.classifyFailure('unauthorized'), 'retry');
  assert.equal(queue.classifyFailure('busy'), 'retry');
  assert.equal(queue.classifyFailure(undefined), 'retry');
  assert.equal(queue.classifyFailure('invalid_url'), 'drop');
  assert.equal(queue.classifyFailure('bad_request'), 'drop');
});

test('badge text is the pending count and is blank when the queue is empty', () => {
  assert.equal(queue.badgeText(0), '');
  assert.equal(queue.badgeText(1), '1');
  assert.equal(queue.badgeText(12), '12');
  assert.equal(queue.badgeText(100), '99+');
});

test('extension sources do not log and do not hard-code a key', () => {
  const names = ['queue.js', 'background.js', 'popup.js', 'options.js'];
  const combined = names.map((name) => fs.readFileSync(path.join(__dirname, name), 'utf8')).join('\n');
  assert.equal(/console\.(log|debug|info|warn|error)/.test(combined), false);
  assert.equal(/mnemosyne\.key['"]?\s*[:=]\s*['"][^'"]{8,}['"]/.test(combined), false);
  assert.equal(queue.KEY_STORAGE, 'mnemosyne.key');
  const popup = fs.readFileSync(path.join(__dirname, 'popup.js'), 'utf8');
  assert.equal(popup.includes("callApi('add'"), false);
  assert.equal(popup.includes("callApi('update'"), false);
  assert.equal(popup.includes('window.close()'), true);
  const background = fs.readFileSync(path.join(__dirname, 'background.js'), 'utf8');
  assert.equal(background.includes("action: 'add'"), true);
  assert.equal(background.includes("action: 'update'"), false);
  assert.equal(background.includes('onStartup'), true);
  assert.equal(background.includes("'online'"), true);
  assert.equal(background.includes('chrome.alarms'), true);
  assert.equal(background.includes('setBadgeText'), true);
});
