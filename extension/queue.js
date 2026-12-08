/**
 * 擴充功能的待送佇列。純邏輯，不碰 chrome，也不會讀寫金鑰。
 * 背景 service worker 用 importScripts 載入；彈出視窗用 script 標籤；Node 測試直接 require。
 */
var MnemosyneQueue = (function () {
  'use strict';

  var ENDPOINT = 'https://script.google.com/macros/s/AKfycbzjZvIIGRK6XLs6B8IpI2OQ33YeiheLJ__v-I38ybvX67vVw7h0iSxCKEFtt2zq4X3s5A/exec';
  var KEY_STORAGE = 'mnemosyne.key';
  var PREFIX = 'mnemosyne.outbox.';
  var ALARM = 'mnemosyne-flush';

  function newLocalId(nowMs, rand) {
    return 'q-' + String(nowMs) + '-' + String(rand);
  }

  function storageKey(localId) {
    return PREFIX + String(localId);
  }

  function normalizeItem(input, nowIso, localId) {
    var src = input && typeof input === 'object' ? input : {};
    var category = [];
    if (Array.isArray(src.category)) {
      for (var i = 0; i < src.category.length; i++) {
        if (typeof src.category[i] === 'string' && src.category[i].trim()) category.push(src.category[i].trim());
      }
    }
    var tags = [];
    if (Array.isArray(src.tags)) {
      for (var t = 0; t < src.tags.length; t++) {
        if (typeof src.tags[t] === 'string' && src.tags[t].trim()) tags.push(src.tags[t].trim());
      }
    }
    return {
      localId: String(localId),
      url: String(src.url || '').trim(),
      title: String(src.title == null ? '' : src.title).trim(),
      note: String(src.note == null ? '' : src.note).trim(),
      category: category,
      tags: tags,
      createdAt: nowIso,
    };
  }

  function itemsFromStorage(all) {
    var items = [];
    if (!all || typeof all !== 'object') return items;
    var keys = Object.keys(all);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].indexOf(PREFIX) !== 0) continue;
      var item = all[keys[i]];
      if (!item || typeof item !== 'object') continue;
      if (!item.localId || !item.url) continue;
      items.push(item);
    }
    items.sort(function (a, b) {
      if (a.createdAt !== b.createdAt) {
        if (!a.createdAt) return 1;
        if (!b.createdAt) return -1;
        return a.createdAt < b.createdAt ? -1 : 1;
      }
      if (a.localId === b.localId) return 0;
      return a.localId < b.localId ? -1 : 1;
    });
    return items;
  }

  function addPayload(item) {
    var payload = {
      url: item.url,
      note: item.note || '',
      category: item.category || [],
      tags: item.tags || [],
    };
    if (item.title) payload.title = item.title;
    return payload;
  }

  function classifyFailure(code) {
    if (code === 'invalid_url' || code === 'bad_request') return 'drop';
    return 'retry';
  }

  function badgeText(count) {
    var n = Number(count) || 0;
    if (n <= 0) return '';
    if (n > 99) return '99+';
    return String(n);
  }

  return {
    ENDPOINT: ENDPOINT,
    KEY_STORAGE: KEY_STORAGE,
    PREFIX: PREFIX,
    ALARM: ALARM,
    newLocalId: newLocalId,
    storageKey: storageKey,
    normalizeItem: normalizeItem,
    itemsFromStorage: itemsFromStorage,
    addPayload: addPayload,
    classifyFailure: classifyFailure,
    badgeText: badgeText,
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = MnemosyneQueue;
}
