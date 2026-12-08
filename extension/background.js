'use strict';

importScripts('queue.js');

var EXEC_URL = MnemosyneQueue.ENDPOINT;
var KEY_STORAGE = MnemosyneQueue.KEY_STORAGE;
var ALARM = MnemosyneQueue.ALARM;

var flushing = false;
var flushAgain = false;

function storageGet(keys) {
  return new Promise(function (resolve) {
    chrome.storage.local.get(keys, function (stored) {
      resolve(stored || {});
    });
  });
}

function listQueue() {
  return storageGet(null).then(function (all) {
    return MnemosyneQueue.itemsFromStorage(all);
  });
}

function readKey() {
  return storageGet(KEY_STORAGE).then(function (stored) {
    var key = stored[KEY_STORAGE];
    return typeof key === 'string' ? key : '';
  });
}

function removeItem(localId) {
  return new Promise(function (resolve) {
    chrome.storage.local.remove(MnemosyneQueue.storageKey(localId), function () {
      resolve();
    });
  });
}

function showBadge(queue) {
  var count = queue && queue.length ? queue.length : 0;
  var text = MnemosyneQueue.badgeText(count);
  chrome.action.setBadgeText({ text: text });
  if (text) {
    chrome.action.setBadgeBackgroundColor({ color: '#c2410c' });
    chrome.action.setTitle({ title: '還有 ' + count + ' 筆收藏還沒送到' });
  } else {
    chrome.action.setTitle({ title: '存到 Mnemosyne' });
  }
}

function ensureAlarm() {
  chrome.alarms.get(ALARM, function (existing) {
    if (!existing) chrome.alarms.create(ALARM, { periodInMinutes: 1 });
  });
}

function postAdd(apiKey, item) {
  var payload = { key: apiKey, action: 'add' };
  var extra = MnemosyneQueue.addPayload(item);
  var names = Object.keys(extra);
  for (var i = 0; i < names.length; i++) payload[names[i]] = extra[names[i]];
  return fetch(EXEC_URL, {
    method: 'POST',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
  }).then(function (response) {
    return response.text().then(function (text) {
      var data;
      try {
        data = JSON.parse(text);
      } catch (err) {
        var bad = new Error('bad_response');
        bad.code = 'bad_response';
        throw bad;
      }
      if (!data || data.ok !== true) {
        var failed = new Error((data && data.error) || 'internal_error');
        failed.code = (data && data.error) || 'internal_error';
        throw failed;
      }
      return data;
    });
  }).catch(function (err) {
    if (err && err.code) throw err;
    var network = new Error('network');
    network.code = 'network';
    throw network;
  });
}

function sendNext(key) {
  return listQueue().then(function (queue) {
    showBadge(queue);
    if (!queue.length) {
      chrome.alarms.clear(ALARM);
      return;
    }
    ensureAlarm();
    if (!key) return;
    var item = queue[0];
    return postAdd(key, item).then(function () {
      return removeItem(item.localId).then(function () {
        return sendNext(key);
      });
    }).catch(function (err) {
      var outcome = MnemosyneQueue.classifyFailure(err && err.code);
      if (outcome === 'drop') {
        return removeItem(item.localId).then(function () {
          return sendNext(key);
        });
      }
      ensureAlarm();
      return listQueue().then(showBadge);
    });
  });
}

function pump() {
  return readKey().then(function (key) {
    return sendNext(key);
  }).catch(function () {
    ensureAlarm();
  });
}

function flush() {
  if (flushing) {
    flushAgain = true;
    return;
  }
  flushing = true;
  pump().then(finish, finish);

  function finish() {
    flushing = false;
    if (flushAgain) {
      flushAgain = false;
      flush();
    }
  }
}

chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (!message || message.action !== 'flush') return;
  flush();
  sendResponse({ ok: true });
});

chrome.runtime.onStartup.addListener(flush);
chrome.runtime.onInstalled.addListener(flush);

chrome.alarms.onAlarm.addListener(function (alarm) {
  if (alarm && alarm.name === ALARM) flush();
});

self.addEventListener('online', function () {
  flush();
});

chrome.storage.onChanged.addListener(function (changes, area) {
  if (area !== 'local' || !changes) return;
  var keys = Object.keys(changes);
  for (var i = 0; i < keys.length; i++) {
    if (keys[i].indexOf(MnemosyneQueue.PREFIX) === 0 || keys[i] === KEY_STORAGE) {
      flush();
      return;
    }
  }
});
