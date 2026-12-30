/**
 * Mnemosyne 後端。
 * 從試算表的「擴充功能 → Apps Script」開啟，腳本會使用目前這份試算表。
 * 金鑰只放在指令碼屬性 MNEMOSYNE_KEY。
 *
 * 瀏覽器請用 POST，Content-Type 用 text/plain;charset=utf-8，
 * 內容是 JSON：{ "key", "action", ... }。這樣不會觸發 CORS preflight。
 * 金鑰放在內容裡，不放在網址上。
 */

var ITEMS_SHEET = 'items';
var CATEGORIES_SHEET = 'categories';
var LEDGER_SHEET = '記帳';
var LEDGER_CATEGORIES_SHEET = '記帳分類';

function doGet() {
  return json_({ ok: false, error: 'method_not_allowed' });
}

function doPost(e) {
  var body = parseJsonBody_(e);
  var expected = PropertiesService.getScriptProperties().getProperty('MNEMOSYNE_KEY');
  var provided = body && typeof body.key === 'string' ? body.key : '';
  if (!Mnemosyne.authorize(provided, expected)) {
    return json_({ ok: false, error: 'unauthorized' });
  }
  delete body.key;
  try {
    return json_(dispatch_(body));
  } catch (err) {
    return json_(clientError_(err));
  }
}

function ensureHeaderRow_(sheet, headers) {
  var width = headers.length;
  var current = sheet.getRange(1, 1, 1, width).getValues()[0];
  var any = false;
  for (var i = 0; i < width; i++) {
    if (current[i]) any = true;
  }
  if (!any) {
    sheet.getRange(1, 1, 1, width).setValues([headers]);
  } else {
    for (var j = 0; j < width; j++) {
      if (!current[j]) sheet.getRange(1, j + 1).setValue(headers[j]);
    }
  }
  sheet.getRange(1, 1, 1, width).setFontWeight('bold');
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, sheet.getMaxRows(), width).setNumberFormat('@');
}

function setup() {
  var ss = getSpreadsheet_();
  var itemsSheet = ss.getSheetByName(ITEMS_SHEET);
  if (!itemsSheet) itemsSheet = ss.insertSheet(ITEMS_SHEET);
  ensureHeaderRow_(itemsSheet, Mnemosyne.ITEMS_HEADERS);
  var categoriesSheet = ss.getSheetByName(CATEGORIES_SHEET);
  if (!categoriesSheet) categoriesSheet = ss.insertSheet(CATEGORIES_SHEET);
  ensureHeaderRow_(categoriesSheet, Mnemosyne.CATEGORY_HEADERS);
  ensureLedgerSheets_();
  console.log('sheets are ready');
  return 'ok';
}

var READ_ACTIONS_ = { list: true, listCategories: true, listLedger: true, preview: true, autoCategoryStatus: true };
var LIST_CACHE_KEY_ = 'list_v1';
var LIST_CACHE_SECONDS_ = 300;
var LIST_CACHE_CHUNK_ = 30000;

function dispatch_(body) {
  var action = body.action;
  if (typeof action !== 'string' || !action) return { ok: false, error: 'bad_request' };
  if (READ_ACTIONS_[action]) return dispatchAction_(action, body);
  // A write clears the list cache before and after it runs, so a list read
  // that raced with the write cannot leave an old list cached.
  clearListCache_();
  try {
    return dispatchAction_(action, body);
  } finally {
    clearListCache_();
  }
}

function dispatchAction_(action, body) {
  if (action === 'list') return handleList_();
  if (action === 'add') return handleAdd_(body);
  if (action === 'update') return handleUpdate_(body);
  if (action === 'delete') return handleDelete_(body);
  if (action === 'preview') return handlePreview_(body);
  if (action === 'backfillImages') return handleBackfillImages_(body);
  if (action === 'listCategories') return handleListCategories_();
  if (action === 'addCategory') return handleAddCategory_(body);
  if (action === 'updateCategory') return handleUpdateCategory_(body);
  if (action === 'renameCategory') return handleRenameCategory_(body);
  if (action === 'deleteCategory') return handleDeleteCategory_(body);
  if (action === 'renameTag') return handleRenameTag_(body);
  if (action === 'deleteTag') return handleDeleteTag_(body);
  if (action === 'autoCategorize') return handleAutoCategorize_(body);
  if (action === 'autoCategoryStatus') return handleAutoCategoryStatus_();
  if (action === 'setGeminiKey') return handleSetGeminiKey_(body);
  if (action === 'ensureAutoTrigger') return handleEnsureAutoTrigger_();
  if (action === 'listLedger') return handleListLedger_();
  if (action === 'addExpense') return handleAddExpense_(body);
  if (action === 'updateExpense') return handleUpdateExpense_(body);
  if (action === 'deleteExpense') return handleDeleteExpense_(body);
  if (action === 'addLedgerCategory') return handleAddLedgerCategory_(body);
  if (action === 'renameLedgerCategory') return handleRenameLedgerCategory_(body);
  if (action === 'deleteLedgerCategory') return handleDeleteLedgerCategory_(body);
  return { ok: false, error: 'unknown_action' };
}

function handleList_() {
  var cached = readListCache_();
  if (cached) return { ok: true, items: cached };
  var items = withLock_(function () {
    var sorted = Mnemosyne.sortNewestFirst(readAllItems_());
    writeListCache_(sorted);
    return sorted;
  });
  return { ok: true, items: items };
}

// The sheet read is the slow part of list, so keep the sorted list in the
// script cache for a few minutes. Any write action clears it first.
function readListCache_() {
  try {
    var cache = CacheService.getScriptCache();
    var count = Number(cache.get(LIST_CACHE_KEY_ + '_n'));
    if (!count) return null;
    var keys = [];
    for (var i = 0; i < count; i++) keys.push(LIST_CACHE_KEY_ + '_' + i);
    var parts = cache.getAll(keys);
    var text = '';
    for (var j = 0; j < keys.length; j++) {
      if (typeof parts[keys[j]] !== 'string') return null;
      text += parts[keys[j]];
    }
    return JSON.parse(text);
  } catch (err) {
    return null;
  }
}

function writeListCache_(items) {
  try {
    var text = JSON.stringify(items);
    var values = {};
    var count = 0;
    for (var i = 0; i < text.length; i += LIST_CACHE_CHUNK_) {
      values[LIST_CACHE_KEY_ + '_' + count] = text.slice(i, i + LIST_CACHE_CHUNK_);
      count++;
    }
    values[LIST_CACHE_KEY_ + '_n'] = String(count);
    CacheService.getScriptCache().putAll(values, LIST_CACHE_SECONDS_);
  } catch (err) {
    clearListCache_();
  }
}

function clearListCache_() {
  try {
    CacheService.getScriptCache().remove(LIST_CACHE_KEY_ + '_n');
  } catch (err) {}
}

function handlePreview_(body) {
  var url = Mnemosyne.normalizeUrl(body && body.url);
  if (!url) return { ok: false, error: 'invalid_url' };
  return { ok: true, preview: fetchPreview_(url) };
}

function handleAdd_(body) {
  var parsed = Mnemosyne.parseAddFields(body);
  if (!parsed.ok) return parsed;

  var snapshot = withLock_(function () {
    var all = readAllItems_();
    return { items: all, existing: Mnemosyne.findDuplicate(all, parsed.fields.url) };
  });
  if (snapshot.existing) return { ok: true, duplicate: true, item: snapshot.existing };

  var preview = fetchPreview_(parsed.fields.url);
  // 前端請後端幫忙猜分類（guess: true），而且使用者沒有自己選分類時，才猜。猜不準就留空。
  if (body && body.guess === true && !parsed.fields.category.length) {
    var guessed = guessCategoryForNew_(snapshot.items, preview, body);
    if (guessed) {
      parsed.fields.category = [guessed];
      parsed.fields.tags = Mnemosyne.withAutoCategoryTag(parsed.fields.tags);
    }
  }
  var now = new Date().toISOString();
  return withLock_(function () {
    var loaded = loadRows_();
    var again = Mnemosyne.findDuplicate(itemsFromEntries_(loaded.entries), parsed.fields.url);
    if (again) return { ok: true, duplicate: true, item: again };
    var item = Mnemosyne.buildNewItem(parsed.fields, preview, now, Utilities.getUuid());
    writeRow_(loaded.sheet, loaded.sheet.getLastRow() + 1, item);
    return { ok: true, duplicate: false, item: item };
  });
}

function handleUpdate_(body) {
  var id = body && typeof body.id === 'string' ? body.id.trim() : '';
  if (!id) return { ok: false, error: 'bad_request' };
  var now = new Date().toISOString();
  return withLock_(function () {
    var loaded = loadRows_();
    var entry = findEntry_(loaded.entries, id);
    if (!entry) return { ok: false, error: 'not_found' };
    var applied = Mnemosyne.applyUpdate(entry.item, body, now);
    if (!applied.ok) return applied;
    writeRow_(loaded.sheet, entry.rowNumber, applied.item);
    return { ok: true, item: applied.item };
  });
}

function handleBackfillImages_(body) {
  var limit = 25;
  if (body && body.limit != null && body.limit !== '') {
    var n = Number(body.limit);
    if (!isFinite(n) || n < 1) return { ok: false, error: 'bad_request' };
    limit = Math.floor(n);
  }
  var loaded = withLock_(function () {
    return loadRows_();
  });
  var plan = Mnemosyne.pickImageBackfill(loaded.entries, limit);
  var imageColumn = Mnemosyne.ITEMS_HEADERS.indexOf('image') + 1;
  var writes = [];
  for (var i = 0; i < plan.batch.length; i++) {
    var entry = plan.batch[i];
    var preview = fetchPreview_(entry.item.url);
    var image = preview && preview.image ? preview.image : '-';
    writes.push({ rowNumber: entry.rowNumber, image: image });
  }
  return withLock_(function () {
    var sheet = getItemsSheet_();
    for (var j = 0; j < writes.length; j++) {
      var cell = sheet.getRange(writes[j].rowNumber, imageColumn);
      cell.setNumberFormat('@');
      cell.setValue(writes[j].image);
    }
    var remaining = 0;
    var entries = loadRows_().entries;
    for (var k = 0; k < entries.length; k++) {
      if (String(entries[k].item.image || '').trim() === '') remaining += 1;
    }
    return { ok: true, updated: writes.length, remaining: remaining };
  });
}

function handleDelete_(body) {
  var id = body && typeof body.id === 'string' ? body.id.trim() : '';
  if (!id) return { ok: false, error: 'bad_request' };
  return withLock_(function () {
    var loaded = loadRows_();
    var entry = findEntry_(loaded.entries, id);
    if (!entry) return { ok: false, error: 'not_found' };
    loaded.sheet.deleteRow(entry.rowNumber);
    return { ok: true, id: id };
  });
}

function fetchPreview_(url) {
  try {
    var response = UrlFetchApp.fetch(url, {
      muteHttpExceptions: true,
      followRedirects: true,
      validateHttpsCertificates: true,
      headers: {
        'User-Agent': Mnemosyne.FETCH_REQUEST.userAgent,
        Accept: Mnemosyne.FETCH_REQUEST.accept,
        'Accept-Language': Mnemosyne.FETCH_REQUEST.acceptLanguage,
      },
    });
    var code = response.getResponseCode();
    var html = code >= 200 && code < 300 ? readHtml_(response) : '';
    return Mnemosyne.previewFromFetch(url, code, html);
  } catch (err) {
    console.error('preview fetch failed');
    return Mnemosyne.previewFromFetch(url, 0, '');
  }
}

function readHtml_(response) {
  var headers = response.getHeaders() || {};
  var contentType = '';
  for (var key in headers) {
    if (Object.prototype.hasOwnProperty.call(headers, key) && String(key).toLowerCase() === 'content-type') {
      contentType = String(headers[key]);
    }
  }
  var charset = 'UTF-8';
  var match = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(contentType);
  if (match) charset = match[1];
  var text = '';
  try {
    text = response.getContentText(charset) || '';
  } catch (err) {
    text = response.getContentText() || '';
  }
  if (text.length > Mnemosyne.MAX_HTML_CHARS) text = text.slice(0, Mnemosyne.MAX_HTML_CHARS);
  return text;
}

function cellText_(value) {
  if (value == null || value === '') return '';
  if (Object.prototype.toString.call(value) === '[object Date]') {
    if (isNaN(value.getTime())) return '';
    return value.toISOString();
  }
  return String(value);
}

function readCategories_() {
  var ss = getSpreadsheet_();
  var sheet = ss.getSheetByName(CATEGORIES_SHEET);
  if (!sheet) {
    var missing = new Error('not_setup');
    missing.code = 'not_setup';
    throw missing;
  }
  var headers = Mnemosyne.CATEGORY_HEADERS;
  var current = sheet.getRange(1, 1, 1, headers.length).getValues()[0];
  for (var h = 0; h < headers.length; h++) {
    if (String(current[h] || '') !== headers[h]) {
      var bad = new Error('not_setup');
      bad.code = 'not_setup';
      throw bad;
    }
  }
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return { sheet: sheet, categories: [] };
  var values = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  var categories = [];
  for (var i = 0; i < values.length; i++) {
    var name = String(values[i][0] || '').trim();
    if (!name) continue;
    categories.push({
      name: name,
      color: String(values[i][1] || ''),
      parent: String(values[i][2] || '').trim(),
      createdAt: cellText_(values[i][3]),
    });
  }
  return { sheet: sheet, categories: categories };
}

function handleListCategories_() {
  return withLock_(function () {
    var loaded = readCategories_();
    if (loaded.categories.length) return { ok: true, categories: loaded.categories };
    var seeded = Mnemosyne.seedCategories(readAllItems_(), [], new Date().toISOString());
    for (var i = 0; i < seeded.length; i++) {
      loaded.sheet.appendRow([seeded[i].name, seeded[i].color, seeded[i].parent, seeded[i].createdAt]);
    }
    return { ok: true, categories: seeded };
  });
}

function handleAddCategory_(body) {
  var now = new Date().toISOString();
  return withLock_(function () {
    var loaded = readCategories_();
    var planned = Mnemosyne.planAddCategory(loaded.categories, body || {}, now);
    if (!planned.ok) return planned;
    var row = planned.category;
    loaded.sheet.appendRow([row.name, row.color, row.parent, row.createdAt]);
    return { ok: true, category: row };
  });
}

function handleUpdateCategory_(body) {
  return withLock_(function () {
    var loaded = readCategories_();
    var planned = Mnemosyne.planUpdateCategory(loaded.categories, body || {});
    if (!planned.ok) return planned;
    var lastRow = loaded.sheet.getLastRow();
    if (lastRow < 2) return { ok: false, error: 'not_found' };
    var names = loaded.sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (var i = 0; i < names.length; i++) {
      if (String(names[i][0] || '').trim() !== planned.category.name) continue;
      loaded.sheet.getRange(i + 2, 2, 1, 2).setValues([[planned.category.color, planned.category.parent]]);
      return { ok: true, category: planned.category };
    }
    return { ok: false, error: 'not_found' };
  });
}

function handleRenameCategory_(body) {
  var from = body && typeof body.from === 'string' ? body.from.trim() : '';
  var to = body && typeof body.to === 'string' ? body.to.trim() : '';
  if (!from || !to) return { ok: false, error: 'bad_request' };
  var now = new Date().toISOString();
  return withLock_(function () {
    var loadedCats = readCategories_();
    var planned = Mnemosyne.planRenameCategory(loadedCats.categories, from, to);
    if (!planned.ok) return planned;

    var catRows = planned.categories.map(function (c) {
      return [c.name, c.color, c.parent, c.createdAt];
    });
    if (catRows.length > 0) {
      loadedCats.sheet.getRange(2, 1, catRows.length, Mnemosyne.CATEGORY_HEADERS.length).setValues(catRows);
    }

    var itemsSheet = getItemsSheet_();
    var lastRow = itemsSheet.getLastRow();
    var changed = 0;
    if (lastRow >= 2) {
      var width = Mnemosyne.ITEMS_HEADERS.length;
      var range = itemsSheet.getRange(2, 1, lastRow - 1, width);
      var values = range.getValues();
      var res = Mnemosyne.renameCategoryInItems(values, from, to, now);
      changed = res.changed;
      if (changed > 0) {
        range.setValues(values);
      }
    }
    return { ok: true, changed: changed, category: planned.category };
  });
}

function handleDeleteCategory_(body) {
  var name = body && typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) return { ok: false, error: 'bad_request' };
  var now = new Date().toISOString();
  return withLock_(function () {
    var loadedCats = readCategories_();
    var planned = Mnemosyne.planDeleteCategory(loadedCats.categories, name);
    if (!planned.ok) return planned;

    var lastCatRow = loadedCats.sheet.getLastRow();
    if (lastCatRow >= 2) {
      var catNames = loadedCats.sheet.getRange(2, 1, lastCatRow - 1, 1).getValues();
      for (var r = 0; r < catNames.length; r++) {
        if (String(catNames[r][0] || '').trim() === name) {
          loadedCats.sheet.deleteRow(r + 2);
          break;
        }
      }
    }
    if (planned.categories.length > 0) {
      var catRows = planned.categories.map(function (c) {
        return [c.name, c.color, c.parent, c.createdAt];
      });
      loadedCats.sheet.getRange(2, 1, catRows.length, Mnemosyne.CATEGORY_HEADERS.length).setValues(catRows);
    }

    var itemsSheet = getItemsSheet_();
    var lastRow = itemsSheet.getLastRow();
    var changed = 0;
    if (lastRow >= 2) {
      var width = Mnemosyne.ITEMS_HEADERS.length;
      var range = itemsSheet.getRange(2, 1, lastRow - 1, width);
      var values = range.getValues();
      var res = Mnemosyne.deleteCategoryFromItems(values, name, now);
      changed = res.changed;
      if (changed > 0) {
        range.setValues(values);
      }
    }
    return { ok: true, changed: changed };
  });
}

function handleRenameTag_(body) {
  var from = body && typeof body.from === 'string' ? body.from.trim() : '';
  var to = body && typeof body.to === 'string' ? body.to.trim() : '';
  if (!from || !to) return { ok: false, error: 'bad_request' };
  var now = new Date().toISOString();
  return withLock_(function () {
    var itemsSheet = getItemsSheet_();
    var lastRow = itemsSheet.getLastRow();
    var changed = 0;
    if (lastRow >= 2) {
      var width = Mnemosyne.ITEMS_HEADERS.length;
      var range = itemsSheet.getRange(2, 1, lastRow - 1, width);
      var values = range.getValues();
      var res = Mnemosyne.renameTagInItems(values, from, to, now);
      changed = res.changed;
      if (changed > 0) {
        range.setValues(values);
      }
    }
    return { ok: true, changed: changed };
  });
}

function handleDeleteTag_(body) {
  var name = body && typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) return { ok: false, error: 'bad_request' };
  var now = new Date().toISOString();
  return withLock_(function () {
    var itemsSheet = getItemsSheet_();
    var lastRow = itemsSheet.getLastRow();
    var changed = 0;
    if (lastRow >= 2) {
      var width = Mnemosyne.ITEMS_HEADERS.length;
      var range = itemsSheet.getRange(2, 1, lastRow - 1, width);
      var values = range.getValues();
      var res = Mnemosyne.deleteTagFromItems(values, name, now);
      changed = res.changed;
      if (changed > 0) {
        range.setValues(values);
      }
    }
    return { ok: true, changed: changed };
  });
}

function getSpreadsheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    var err = new Error('找不到試算表。請從試算表的「擴充功能 → Apps Script」開啟這個專案。');
    err.code = 'internal_error';
    throw err;
  }
  return ss;
}

function getItemsSheet_() {
  var sheet = getSpreadsheet_().getSheetByName(ITEMS_SHEET);
  if (!sheet) {
    var missing = new Error('not_setup');
    missing.code = 'not_setup';
    throw missing;
  }
  var headers = Mnemosyne.ITEMS_HEADERS;
  var current = sheet.getRange(1, 1, 1, headers.length).getValues()[0];
  for (var i = 0; i < headers.length; i++) {
    if (String(current[i] || '') !== headers[i]) {
      var bad = new Error('not_setup');
      bad.code = 'not_setup';
      throw bad;
    }
  }
  return sheet;
}

function loadRows_() {
  var sheet = getItemsSheet_();
  var lastRow = sheet.getLastRow();
  var width = Mnemosyne.ITEMS_HEADERS.length;
  if (lastRow < 2) return { sheet: sheet, entries: [] };
  var values = sheet.getRange(2, 1, lastRow - 1, width).getValues();
  var entries = [];
  for (var i = 0; i < values.length; i++) {
    if (values[i][0] == null || String(values[i][0]) === '') continue;
    entries.push({ rowNumber: i + 2, item: Mnemosyne.rowToItem(values[i]) });
  }
  return { sheet: sheet, entries: entries };
}

function readAllItems_() {
  return itemsFromEntries_(loadRows_().entries);
}

function itemsFromEntries_(entries) {
  var items = [];
  for (var i = 0; i < entries.length; i++) items.push(entries[i].item);
  return items;
}

function findEntry_(entries, id) {
  for (var i = 0; i < entries.length; i++) {
    if (entries[i].item.id === id) return entries[i];
  }
  return null;
}

function writeRow_(sheet, rowNumber, item) {
  var width = Mnemosyne.ITEMS_HEADERS.length;
  var range = sheet.getRange(rowNumber, 1, 1, width);
  range.setNumberFormat('@');
  range.setValues([Mnemosyne.itemToRow(item)]);
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    var busy = new Error('busy');
    busy.code = 'busy';
    throw busy;
  }
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function parseJsonBody_(e) {
  var raw = e && e.postData && e.postData.contents;
  if (!raw || typeof raw !== 'string' || raw.length > 100000) return null;
  try {
    var data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    return data;
  } catch (err) {
    return null;
  }
}

function clientError_(err) {
  var code = err && err.code;
  if (code === 'not_setup' || code === 'busy') return { ok: false, error: code };
  console.error(err && err.stack ? err.stack : err);
  return { ok: false, error: 'internal_error' };
}

function json_(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
}

// ---- 自動分類 ----

var GEMINI_KEY_PROP_ = 'GEMINI_API_KEY';
var AUTO_SKIP_PROP_ = 'AUTO_CAT_SKIP';
var AUTO_TRIGGER_HANDLER_ = 'autoCategorizeDaily';

function guessCategoryForNew_(items, preview, body) {
  try {
    var names = readCategories_().categories.map(function (c) { return c.name; });
    var text = [
      preview && preview.title,
      preview && preview.summary,
      typeof body.title === 'string' ? body.title : '',
      typeof body.summary === 'string' ? body.summary : '',
    ].join(' ');
    return Mnemosyne.guessCategory(items, text, names);
  } catch (err) {
    return '';
  }
}

function readSkipKeys_() {
  try {
    var raw = PropertiesService.getScriptProperties().getProperty(AUTO_SKIP_PROP_);
    var list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch (err) {
    return [];
  }
}

function writeSkipKeys_(keys) {
  try {
    PropertiesService.getScriptProperties().setProperty(AUTO_SKIP_PROP_, JSON.stringify(keys));
  } catch (err) {}
}

// 回傳 { status: 'ok', data } | { status: 'rate_limit' } | { status: 'error' }。
// 404 代表這個模型下架了，換下一個模型。金鑰放在標頭，不放在網址，也不會寫進記錄。
function callGemini_(apiKey, prompt) {
  var models = Mnemosyne.GEMINI_MODELS;
  for (var m = 0; m < models.length; m++) {
    var code = 0;
    var text = '';
    try {
      var response = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + models[m] + ':generateContent', {
        method: 'post',
        contentType: 'application/json',
        headers: { 'x-goog-api-key': apiKey },
        payload: JSON.stringify(Mnemosyne.buildGeminiBody(prompt)),
        muteHttpExceptions: true,
      });
      code = response.getResponseCode();
      text = response.getContentText();
    } catch (err) {
      console.error('gemini fetch failed');
      return { status: 'error' };
    }
    if (code === 404) continue;
    if (code === 429) return { status: 'rate_limit' };
    if (code !== 200) {
      console.error('gemini http ' + code);
      return { status: 'error' };
    }
    try {
      return { status: 'ok', data: JSON.parse(text) };
    } catch (err2) {
      return { status: 'error' };
    }
  }
  return { status: 'error' };
}

function uncategorizedCount_(entries) {
  var n = 0;
  for (var i = 0; i < entries.length; i++) {
    var item = entries[i].item;
    if (Mnemosyne.parseCategoryList(item.category).length) continue;
    if (!String(item.title || '').trim() && !String(item.summary || '').trim()) continue;
    n += 1;
  }
  return n;
}

// 共用的主程式：手動按鈕和每天的觸發器都走這裡。
// options.ignoreSkip：手動按時，也重試之前不確定的。
function runAutoCategorize_(options) {
  var opts = options || {};
  var apiKey = PropertiesService.getScriptProperties().getProperty(GEMINI_KEY_PROP_);
  if (!apiKey) return { ok: false, error: 'no_gemini_key' };
  var categoryNames = readCategories_().categories.map(function (c) { return c.name; });
  var result = { ok: true, classified: 0, unsure: 0, remaining: 0, stopped: '' };
  if (!categoryNames.length) return result;

  var skipKeys = opts.ignoreSkip ? [] : readSkipKeys_();
  var triedThisRun = [];
  var newSkips = [];
  for (var round = 0; round < Mnemosyne.AUTO_MAX_BATCHES; round++) {
    var loaded = withLock_(function () { return loadRows_(); });
    var batch = Mnemosyne.pickUncategorized(itemsFromEntries_(loaded.entries), skipKeys.concat(triedThisRun), Mnemosyne.AUTO_BATCH_SIZE);
    if (!batch.length) break;
    for (var t = 0; t < batch.length; t++) triedThisRun.push(Mnemosyne.skipKey(batch[t]));

    var reply = callGemini_(apiKey, Mnemosyne.buildClassifyPrompt(batch, categoryNames));
    if (reply.status !== 'ok') {
      result.stopped = reply.status;
      break;
    }
    var parsed = Mnemosyne.parseClassifyResponse(reply.data, batch, categoryNames);
    if (!parsed.ok) {
      result.stopped = 'error';
      break;
    }
    var now = new Date().toISOString();
    result.classified += withLock_(function () {
      var fresh = loadRows_();
      var wrote = 0;
      for (var p = 0; p < parsed.picks.length; p++) {
        var entry = findEntry_(fresh.entries, parsed.picks[p].item.id);
        if (!entry) continue;
        var applied = Mnemosyne.applyAutoCategory(entry.item, parsed.picks[p].category, now);
        if (!applied.ok) continue;
        writeRow_(fresh.sheet, entry.rowNumber, applied.item);
        wrote += 1;
      }
      return wrote;
    });
    clearListCache_();
    result.unsure += parsed.unsure.length;
    for (var u = 0; u < parsed.unsure.length; u++) newSkips.push(Mnemosyne.skipKey(parsed.unsure[u]));
  }
  if (newSkips.length) writeSkipKeys_(Mnemosyne.mergeSkipKeys(readSkipKeys_(), newSkips));
  var after = withLock_(function () { return loadRows_(); });
  result.remaining = uncategorizedCount_(after.entries);
  return result;
}

function handleAutoCategorize_() {
  return runAutoCategorize_({ ignoreSkip: true });
}

// 時間觸發器每天呼叫這個函式。出錯就安靜結束，明天再跑。
function autoCategorizeDaily() {
  try {
    var result = runAutoCategorize_({ ignoreSkip: false });
    console.log('auto categorize: classified=' + result.classified + ' unsure=' + result.unsure + ' stopped=' + (result.stopped || (result.ok ? 'no' : result.error)));
  } catch (err) {
    console.error('auto categorize failed: ' + (err && err.code ? err.code : 'error'));
  }
  clearListCache_();
}

function handleSetGeminiKey_(body) {
  var key = body && typeof body.geminiKey === 'string' ? body.geminiKey.trim() : '';
  if (key.length < 20 || key.length > 200 || /\s/.test(key)) return { ok: false, error: 'bad_request' };
  PropertiesService.getScriptProperties().setProperty(GEMINI_KEY_PROP_, key);
  return { ok: true };
}

// 在編輯器裡直接執行這個函式，也能建立每天的觸發器。已經有了就不會重複建立。
function installDailyTrigger() {
  var existing = ScriptApp.getProjectTriggers().filter(function (t) {
    return t.getHandlerFunction() === AUTO_TRIGGER_HANDLER_;
  });
  if (existing.length) return { created: false, count: existing.length };
  ScriptApp.newTrigger(AUTO_TRIGGER_HANDLER_).timeBased().everyDays(1).atHour(3).create();
  return { created: true, count: 1 };
}

function handleEnsureAutoTrigger_() {
  var res = installDailyTrigger();
  return { ok: true, created: res.created, count: res.count };
}

// ---- 記帳 ----

function ensureLedgerSheets_() {
  var ss = getSpreadsheet_();
  var ledgerSheet = ss.getSheetByName(LEDGER_SHEET);
  if (!ledgerSheet) ledgerSheet = ss.insertSheet(LEDGER_SHEET);
  ensureHeaderRow_(ledgerSheet, Mnemosyne.LEDGER_HEADERS);
  var categorySheet = ss.getSheetByName(LEDGER_CATEGORIES_SHEET);
  if (!categorySheet) categorySheet = ss.insertSheet(LEDGER_CATEGORIES_SHEET);
  ensureHeaderRow_(categorySheet, Mnemosyne.LEDGER_CATEGORY_HEADERS);
  return { ledger: ledgerSheet, categories: categorySheet };
}

function readLedgerCategories_(sheet) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var values = sheet.getRange(2, 1, lastRow - 1, Mnemosyne.LEDGER_CATEGORY_HEADERS.length).getValues();
  var categories = [];
  for (var i = 0; i < values.length; i++) {
    var name = String(values[i][0] || '').trim();
    if (!name) continue;
    categories.push({ name: name, createdAt: cellText_(values[i][1]) });
  }
  return categories;
}

function seedLedgerCategoriesIfEmpty_(sheet, categories) {
  if (categories.length) return categories;
  var seeded = Mnemosyne.seedLedgerCategories(categories, new Date().toISOString());
  for (var i = 0; i < seeded.length; i++) {
    sheet.appendRow([seeded[i].name, seeded[i].createdAt]);
  }
  return seeded;
}

function loadLedgerRows_(sheet) {
  var lastRow = sheet.getLastRow();
  var width = Mnemosyne.LEDGER_HEADERS.length;
  if (lastRow < 2) return [];
  var values = sheet.getRange(2, 1, lastRow - 1, width).getValues();
  var entries = [];
  for (var i = 0; i < values.length; i++) {
    if (values[i][0] == null || String(values[i][0]) === '') continue;
    entries.push({ rowNumber: i + 2, expense: Mnemosyne.rowToExpense(values[i]) });
  }
  return entries;
}

function expensesFromEntries_(entries) {
  var expenses = [];
  for (var i = 0; i < entries.length; i++) expenses.push(entries[i].expense);
  return expenses;
}

function findLedgerEntry_(entries, id) {
  for (var i = 0; i < entries.length; i++) {
    if (entries[i].expense.id === id) return entries[i];
  }
  return null;
}

function writeExpenseRow_(sheet, rowNumber, expense) {
  var width = Mnemosyne.LEDGER_HEADERS.length;
  var range = sheet.getRange(rowNumber, 1, 1, width);
  range.setNumberFormat('@');
  range.setValues([Mnemosyne.expenseToRow(expense)]);
}

function handleListLedger_() {
  return withLock_(function () {
    var sheets = ensureLedgerSheets_();
    var categories = seedLedgerCategoriesIfEmpty_(sheets.categories, readLedgerCategories_(sheets.categories));
    var expenses = Mnemosyne.sortExpensesNewestFirst(expensesFromEntries_(loadLedgerRows_(sheets.ledger)));
    return { ok: true, expenses: expenses, categories: categories };
  });
}

function handleAddExpense_(body) {
  var now = new Date().toISOString();
  return withLock_(function () {
    var sheets = ensureLedgerSheets_();
    var categories = seedLedgerCategoriesIfEmpty_(sheets.categories, readLedgerCategories_(sheets.categories));
    var parsed = Mnemosyne.parseAddExpense(body, categories);
    if (!parsed.ok) return parsed;
    var entries = loadLedgerRows_(sheets.ledger);
    var duplicate = Mnemosyne.findDuplicateInvoice(expensesFromEntries_(entries), parsed.fields.invoiceNumber, '');
    if (duplicate && !(body && body.allowDuplicateInvoice === true)) {
      return { ok: false, error: 'duplicate_invoice', expense: duplicate };
    }
    var expense = Mnemosyne.buildNewExpense(parsed.fields, now, Utilities.getUuid());
    writeExpenseRow_(sheets.ledger, sheets.ledger.getLastRow() + 1, expense);
    return { ok: true, expense: expense };
  });
}

function handleUpdateExpense_(body) {
  var id = body && typeof body.id === 'string' ? body.id.trim() : '';
  if (!id) return { ok: false, error: 'bad_request' };
  var now = new Date().toISOString();
  return withLock_(function () {
    var sheets = ensureLedgerSheets_();
    var categories = seedLedgerCategoriesIfEmpty_(sheets.categories, readLedgerCategories_(sheets.categories));
    var entries = loadLedgerRows_(sheets.ledger);
    var entry = findLedgerEntry_(entries, id);
    if (!entry) return { ok: false, error: 'not_found' };
    var applied = Mnemosyne.applyExpenseUpdate(entry.expense, body, now, categories);
    if (!applied.ok) return applied;
    var duplicate = Mnemosyne.findDuplicateInvoice(expensesFromEntries_(entries), applied.expense.invoiceNumber, id);
    if (duplicate && !(body && body.allowDuplicateInvoice === true)) {
      return { ok: false, error: 'duplicate_invoice', expense: duplicate };
    }
    writeExpenseRow_(sheets.ledger, entry.rowNumber, applied.expense);
    return { ok: true, expense: applied.expense };
  });
}

function handleDeleteExpense_(body) {
  var id = body && typeof body.id === 'string' ? body.id.trim() : '';
  if (!id) return { ok: false, error: 'bad_request' };
  return withLock_(function () {
    var sheets = ensureLedgerSheets_();
    var entries = loadLedgerRows_(sheets.ledger);
    var entry = findLedgerEntry_(entries, id);
    if (!entry) return { ok: false, error: 'not_found' };
    sheets.ledger.deleteRow(entry.rowNumber);
    return { ok: true, id: id };
  });
}

function handleAddLedgerCategory_(body) {
  var now = new Date().toISOString();
  return withLock_(function () {
    var sheets = ensureLedgerSheets_();
    var categories = seedLedgerCategoriesIfEmpty_(sheets.categories, readLedgerCategories_(sheets.categories));
    var planned = Mnemosyne.planAddLedgerCategory(categories, body || {}, now);
    if (!planned.ok) return planned;
    sheets.categories.appendRow([planned.category.name, planned.category.createdAt]);
    return { ok: true, category: planned.category };
  });
}

function handleRenameLedgerCategory_(body) {
  var from = body && typeof body.from === 'string' ? body.from.trim() : '';
  var to = body && typeof body.to === 'string' ? body.to.trim() : '';
  if (!from || !to) return { ok: false, error: 'bad_request' };
  var now = new Date().toISOString();
  return withLock_(function () {
    var sheets = ensureLedgerSheets_();
    var categories = seedLedgerCategoriesIfEmpty_(sheets.categories, readLedgerCategories_(sheets.categories));
    var planned = Mnemosyne.planRenameLedgerCategory(categories, from, to);
    if (!planned.ok) return planned;
    var lastCatRow = sheets.categories.getLastRow();
    if (lastCatRow >= 2) {
      var names = sheets.categories.getRange(2, 1, lastCatRow - 1, 1).getValues();
      for (var i = 0; i < names.length; i++) {
        if (String(names[i][0] || '').trim() !== planned.from) continue;
        sheets.categories.getRange(i + 2, 1).setValue(planned.to);
        break;
      }
    }
    var lastRow = sheets.ledger.getLastRow();
    var changed = 0;
    if (lastRow >= 2) {
      var width = Mnemosyne.LEDGER_HEADERS.length;
      var range = sheets.ledger.getRange(2, 1, lastRow - 1, width);
      var values = range.getValues();
      var res = Mnemosyne.renameLedgerCategoryInExpenses(values, planned.from, planned.to, now);
      changed = res.changed;
      if (changed > 0) range.setValues(values);
    }
    return { ok: true, changed: changed, category: planned.category };
  });
}

function handleDeleteLedgerCategory_(body) {
  var name = body && typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) return { ok: false, error: 'bad_request' };
  var now = new Date().toISOString();
  return withLock_(function () {
    var sheets = ensureLedgerSheets_();
    var categories = seedLedgerCategoriesIfEmpty_(sheets.categories, readLedgerCategories_(sheets.categories));
    var planned = Mnemosyne.planDeleteLedgerCategory(categories, name);
    if (!planned.ok) return planned;
    var fallback = Mnemosyne.fallbackLedgerCategory(planned.categories, planned.name);
    var lastCatRow = sheets.categories.getLastRow();
    if (lastCatRow >= 2) {
      var catNames = sheets.categories.getRange(2, 1, lastCatRow - 1, 1).getValues();
      for (var r = 0; r < catNames.length; r++) {
        if (String(catNames[r][0] || '').trim() === planned.name) {
          sheets.categories.deleteRow(r + 2);
          break;
        }
      }
    }
    var lastRow = sheets.ledger.getLastRow();
    var changed = 0;
    if (lastRow >= 2) {
      var width = Mnemosyne.LEDGER_HEADERS.length;
      var range = sheets.ledger.getRange(2, 1, lastRow - 1, width);
      var values = range.getValues();
      var res = Mnemosyne.reassignDeletedLedgerCategory(values, planned.name, fallback, now);
      if (!res.ok) return res;
      changed = res.changed;
      if (changed > 0) range.setValues(values);
    }
    return { ok: true, changed: changed, fallback: fallback };
  });
}

function handleAutoCategoryStatus_() {
  var hasKey = !!PropertiesService.getScriptProperties().getProperty(GEMINI_KEY_PROP_);
  var triggers = 0;
  try {
    triggers = ScriptApp.getProjectTriggers().filter(function (t) {
      return t.getHandlerFunction() === AUTO_TRIGGER_HANDLER_;
    }).length;
  } catch (err) {
    triggers = -1;
  }
  var entries = withLock_(function () { return loadRows_().entries; });
  return { ok: true, hasKey: hasKey, triggers: triggers, uncategorized: uncategorizedCount_(entries), models: Mnemosyne.GEMINI_MODELS };
}
