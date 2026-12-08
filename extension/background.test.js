/**
 * Run: node --test extension/background.test.js
 * Loads the service worker against a fake chrome.* and fetch. No network, no secrets.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const KEY = 'test-key';

function later(fn) {
  queueMicrotask(fn);
}

function jsonResponse(body) {
  return {
    text: function () {
      return Promise.resolve(JSON.stringify(body));
    },
  };
}

function loadWorker(initial, fetchImpl) {
  const store = Object.assign({}, initial || {});
  const alarms = {};
  const badge = { text: '', title: '', color: '' };
  const fetches = [];
  const listeners = { startup: [], installed: [], alarm: [], changed: [], online: [], message: [] };

  function changed(changes) {
    listeners.changed.forEach(function (fn) { fn(changes, 'local'); });
  }

  const chrome = {
    storage: {
      onChanged: { addListener: function (fn) { listeners.changed.push(fn); } },
      local: {
        get: function (keys, cb) {
          let result;
          if (keys == null) {
            result = Object.assign({}, store);
          } else if (typeof keys === 'string') {
            result = {};
            if (Object.prototype.hasOwnProperty.call(store, keys)) result[keys] = store[keys];
          } else {
            result = {};
          }
          later(function () { cb(result); });
        },
        set: function (obj, cb) {
          const changes = {};
          Object.keys(obj).forEach(function (name) {
            changes[name] = { newValue: obj[name] };
            store[name] = obj[name];
          });
          later(function () {
            if (cb) cb();
            changed(changes);
          });
        },
        remove: function (name, cb) {
          const had = Object.prototype.hasOwnProperty.call(store, name);
          const changes = {};
          if (had) {
            changes[name] = { oldValue: store[name] };
            delete store[name];
          }
          later(function () {
            if (cb) cb();
            if (had) changed(changes);
          });
        },
      },
    },
    action: {
      setBadgeText: function (details) { badge.text = details.text; },
      setBadgeBackgroundColor: function (details) { badge.color = details.color; },
      setTitle: function (details) { badge.title = details.title; },
    },
    alarms: {
      create: function (name, info) { alarms[name] = info || {}; },
      clear: function (name) { delete alarms[name]; },
      get: function (name, cb) { later(function () { cb(alarms[name]); }); },
      onAlarm: { addListener: function (fn) { listeners.alarm.push(fn); } },
    },
    runtime: {
      onMessage: { addListener: function (fn) { listeners.message.push(fn); } },
      onStartup: { addListener: function (fn) { listeners.startup.push(fn); } },
      onInstalled: { addListener: function (fn) { listeners.installed.push(fn); } },
      lastError: null,
    },
  };

  const context = {
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
    chrome: chrome,
    self: {
      addEventListener: function (type, fn) {
        if (type === 'online') listeners.online.push(fn);
      },
    },
    fetch: function (url, opts) {
      const body = JSON.parse(opts.body);
      fetches.push({ url: url, body: body, headers: opts.headers });
      return Promise.resolve().then(function () { return fetchImpl(body, fetches.length); });
    },
    importScripts: function (rel) {
      vm.runInContext(fs.readFileSync(path.join(__dirname, rel), 'utf8'), context);
    },
    Promise: Promise,
    JSON: JSON,
    Object: Object,
    Error: Error,
    Date: Date,
    queueMicrotask: queueMicrotask,
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'background.js'), 'utf8'), context);
  return {
    store: store,
    badge: badge,
    alarms: alarms,
    fetches: fetches,
    fireStartup: function () { listeners.startup.forEach(function (fn) { fn(); }); },
    fireOnline: function () { listeners.online.forEach(function (fn) { fn(); }); },
    fireAlarm: function () { listeners.alarm.forEach(function (fn) { fn({ name: 'mnemosyne-flush' }); }); },
    enqueue: function (item) {
      const payload = {};
      payload['mnemosyne.outbox.' + item.localId] = item;
      chrome.storage.local.set(payload);
    },
    set: function (obj) {
      chrome.storage.local.set(obj);
    },
  };
}

function settle() {
  return new Promise(function (resolve) { setTimeout(resolve, 30); });
}

function item(id, extra) {
  return Object.assign({
    localId: id,
    url: 'https://example.com/' + id,
    title: '標題 ' + id,
    note: '',
    category: ['閱讀'],
    tags: ['稍後'],
    createdAt: '2026-03-01T00:00:0' + id.slice(-1) + '.000Z',
  }, extra || {});
}

test('a queued save is sent once with its title, then removed', async () => {
  const worker = loadWorker({ 'mnemosyne.key': KEY }, function () {
    return jsonResponse({ ok: true, duplicate: false, item: { id: 'server-1', title: '標題 q1' } });
  });
  worker.enqueue(item('q1'));
  await settle();
  assert.equal(worker.fetches.length, 1);
  assert.equal(worker.fetches[0].body.action, 'add');
  assert.equal(worker.fetches[0].body.title, '標題 q1');
  assert.equal(worker.fetches[0].body.url, 'https://example.com/q1');
  assert.deepEqual(worker.fetches[0].body.category, ['閱讀']);
  assert.equal(worker.fetches[0].body.key, KEY);
  assert.equal(worker.fetches[0].headers['Content-Type'], 'text/plain;charset=utf-8');
  assert.equal(worker.store['mnemosyne.outbox.q1'], undefined);
  assert.equal(worker.badge.text, '');
  assert.equal(worker.alarms['mnemosyne-flush'], undefined);
  assert.equal(JSON.stringify(worker.fetches).includes('update'), false);
});

test('a duplicate response is treated as done and does not stay queued', async () => {
  const worker = loadWorker({ 'mnemosyne.key': KEY }, function () {
    return jsonResponse({ ok: true, duplicate: true, item: { id: 'old', title: '已經有了' } });
  });
  worker.enqueue(item('q1', { title: '再存一次' }));
  await settle();
  assert.equal(worker.fetches.length, 1);
  assert.equal(worker.fetches[0].body.title, '再存一次');
  assert.equal(worker.store['mnemosyne.outbox.q1'], undefined);
  assert.equal(worker.badge.text, '');
});

test('a network failure keeps the item, shows a badge, and retries when the browser is online', async () => {
  let online = false;
  const worker = loadWorker({ 'mnemosyne.key': KEY }, function () {
    if (!online) return Promise.reject(new Error('offline'));
    return jsonResponse({ ok: true, duplicate: false, item: { id: 'server-1' } });
  });
  worker.enqueue(item('q1'));
  await settle();
  assert.equal(worker.fetches.length, 1);
  assert.equal(worker.store['mnemosyne.outbox.q1'].title, '標題 q1');
  assert.equal(worker.badge.text, '1');
  assert.equal(worker.badge.color, '#c2410c');
  assert.equal(worker.alarms['mnemosyne-flush'].periodInMinutes, 1);

  online = true;
  worker.fireOnline();
  await settle();
  assert.equal(worker.fetches.length, 2);
  assert.equal(worker.store['mnemosyne.outbox.q1'], undefined);
  assert.equal(worker.badge.text, '');
});

test('startup sends an item that was still queued after a restart', async () => {
  const saved = item('q9', { title: '重開後補送' });
  const worker = loadWorker({
    'mnemosyne.key': KEY,
    'mnemosyne.outbox.q9': saved,
  }, function () {
    return jsonResponse({ ok: true, duplicate: false, item: { id: 'server-9', title: saved.title } });
  });
  assert.equal(worker.fetches.length, 0);
  worker.fireStartup();
  await settle();
  assert.equal(worker.fetches.length, 1);
  assert.equal(worker.fetches[0].body.title, '重開後補送');
  assert.equal(worker.fetches[0].body.action, 'add');
  assert.equal(worker.store['mnemosyne.outbox.q9'], undefined);
  assert.equal(worker.badge.text, '');
});

test('the alarm retries a failed save without dropping a second queued item', async () => {
  let down = true;
  const worker = loadWorker({ 'mnemosyne.key': KEY }, function () {
    if (down) return Promise.reject(new Error('offline'));
    return jsonResponse({ ok: true, duplicate: false, item: { id: 'ok' } });
  });
  worker.enqueue(item('q1', { createdAt: '2026-03-01T00:00:01.000Z' }));
  worker.enqueue(item('q2', { createdAt: '2026-03-01T00:00:02.000Z', title: '第二筆' }));
  await settle();
  assert.ok(worker.fetches.length >= 1);
  assert.equal(worker.badge.text, '2');
  assert.equal(worker.store['mnemosyne.outbox.q1'].title, '標題 q1');
  assert.equal(worker.store['mnemosyne.outbox.q2'].title, '第二筆');

  const before = worker.fetches.length;
  down = false;
  worker.fireAlarm();
  await settle();
  assert.equal(worker.fetches.length, before + 2);
  assert.deepEqual(worker.fetches.slice(before).map((entry) => entry.body.title), ['標題 q1', '第二筆']);
  assert.equal(worker.store['mnemosyne.outbox.q1'], undefined);
  assert.equal(worker.store['mnemosyne.outbox.q2'], undefined);
  assert.equal(worker.badge.text, '');
});

test('invalid urls are dropped so a later save can still send', async () => {
  const worker = loadWorker({ 'mnemosyne.key': KEY }, function (body) {
    if (String(body.url).includes('bad')) return jsonResponse({ ok: false, error: 'invalid_url' });
    return jsonResponse({ ok: true, duplicate: false, item: { id: 'ok', title: body.title } });
  });
  worker.enqueue(item('bad', { url: 'notaurl', createdAt: '2026-03-01T00:00:01.000Z' }));
  worker.enqueue(item('q2', { title: '下一筆', createdAt: '2026-03-01T00:00:02.000Z' }));
  await settle();
  assert.equal(worker.fetches.length, 2);
  assert.equal(worker.fetches[1].body.title, '下一筆');
  assert.equal(worker.store['mnemosyne.outbox.bad'], undefined);
  assert.equal(worker.store['mnemosyne.outbox.q2'], undefined);
  assert.equal(worker.badge.text, '');
});

test('a save made before the key is stored is sent once the key is saved', async () => {
  const worker = loadWorker({}, function () {
    return jsonResponse({ ok: true, duplicate: false, item: { id: 'later' } });
  });
  worker.enqueue(item('q1', { title: '等金鑰' }));
  await settle();
  assert.equal(worker.fetches.length, 0);
  assert.equal(worker.badge.text, '1');
  const stored = {};
  stored['mnemosyne.key'] = KEY;
  worker.set(stored);
  await settle();
  assert.equal(worker.fetches.length, 1);
  assert.equal(worker.fetches[0].body.action, 'add');
  assert.equal(worker.fetches[0].body.title, '等金鑰');
  assert.equal(worker.fetches[0].body.key, KEY);
  assert.equal(worker.store['mnemosyne.outbox.q1'], undefined);
  assert.equal(worker.badge.text, '');
});

test('without a key the save stays queued and nothing is sent', async () => {
  const worker = loadWorker({}, function () {
    throw new Error('should not fetch');
  });
  worker.enqueue(item('q1'));
  await settle();
  assert.equal(worker.fetches.length, 0);
  assert.equal(worker.store['mnemosyne.outbox.q1'].url, 'https://example.com/q1');
  assert.equal(worker.badge.text, '1');
  assert.ok(worker.alarms['mnemosyne-flush']);
});
