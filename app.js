'use strict';

var DEFAULT_EXEC_URL = 'https://script.google.com/macros/s/AKfycbzjZvIIGRK6XLs6B8IpI2OQ33YeiheLJ__v-I38ybvX67vVw7h0iSxCKEFtt2zq4X3s5A/exec';
var STORAGE_KEY = 'mnemosyne.key';
var STORAGE_SORT = 'mnemosyne.sort';
var STORAGE_VIEW = 'mnemosyne.view';
var PAGE_SIZE = 40;
var PLATFORMS = ['threads', 'instagram', 'facebook', 'x', 'web'];

var PLATFORM_LABEL = {
  threads: 'Threads',
  instagram: 'Instagram',
  facebook: 'Facebook',
  x: 'X',
  web: '網頁',
};

var dateFormat = new Intl.DateTimeFormat('zh-Hant-TW', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

var ITEMS_CACHE_KEY = 'mnemosyne.itemsCache';
var PENDING_OPS_KEY = 'mnemosyne.pendingOps';
var items = [];
var itemsLoaded = false;
var pendingOps = [];
var isFlushing = false;
var flushTimer = null;
var pendingError = '';

function saveItemsCache() {
  try {
    var plain = items.map(function (item) {
      var copy = {};
      Object.keys(item).forEach(function (key) {
        if (key !== '_search') copy[key] = item[key];
      });
      return copy;
    });
    localStorage.setItem(ITEMS_CACHE_KEY, JSON.stringify(plain));
  } catch (err) {
    localStorage.removeItem(ITEMS_CACHE_KEY);
  }
}

function loadItemsCache() {
  try {
    var saved = JSON.parse(localStorage.getItem(ITEMS_CACHE_KEY) || 'null');
    return Array.isArray(saved) ? saved : null;
  } catch (err) {
    return null;
  }
}

function loadPendingOps() {
  try {
    var raw = localStorage.getItem(PENDING_OPS_KEY);
    pendingOps = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(pendingOps)) pendingOps = [];
  } catch (err) { pendingOps = []; }
}

function savePendingOps() {
  try { localStorage.setItem(PENDING_OPS_KEY, JSON.stringify(pendingOps)); } catch (err) {}
}

function genLocalId() {
  return 'local-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

function detectPlatformFromUrl(url) {
  try {
    var host = new URL(url).hostname.replace(/^www\./, '');
    if (/^(threads\.net|threads\.com)$/.test(host)) return 'threads';
    if (/^(instagram\.com|instagr\.am)$/.test(host)) return 'instagram';
    if (/^(facebook\.com|fb\.com|fb\.watch|fb\.me|m\.facebook\.com)$/.test(host)) return 'facebook';
    if (/^(x\.com|twitter\.com|mobile\.twitter\.com)$/.test(host)) return 'x';
  } catch (err) {}
  return 'web';
}

function enqueuePendingOp(action, id, payload) {
  var opId = genLocalId();
  var i, j;
  if (action === 'update') {
    for (i = 0; i < pendingOps.length; i++) {
      if (pendingOps[i].id === id && (pendingOps[i].action === 'add' || pendingOps[i].action === 'update')) {
        Object.keys(payload).forEach(function (k) {
          pendingOps[i].payload[k] = payload[k];
        });
        savePendingOps();
        return;
      }
    }
  }
  if (action === 'delete') {
    for (j = 0; j < pendingOps.length; j++) {
      if (pendingOps[j].id === id && pendingOps[j].action === 'add') {
        pendingOps.splice(j, 1);
        pendingOps = pendingOps.filter(function (op) { return op.id !== id; });
        savePendingOps();
        return;
      }
    }
    pendingOps = pendingOps.filter(function (op) { return !(op.id === id && op.action === 'update'); });
  }
  pendingOps.push({ opId: opId, action: action, id: id, payload: payload, createdAt: new Date().toISOString() });
  savePendingOps();
}

function renderPendingBanner() {
  if (!listStatus) return;
  var n = pendingOps.length;
  if (n > 0) {
    listStatus.hidden = false;
    listStatus.textContent = pendingError || ('有 ' + n + ' 筆變更等連上網路後自動送出');
  } else {
    listStatus.hidden = true;
    listStatus.textContent = '';
  }
}

function scheduleFlush() {
  if (flushTimer) return;
  if (!pendingOps.length) return;
  flushTimer = setTimeout(function () {
    flushTimer = null;
    flushPendingOps();
    if (pendingOps.length) scheduleFlush();
  }, 30000);
}

function replacePendingId(oldId, newId) {
  items.forEach(function (item) { if (item.id === oldId) item.id = newId; });
  pendingOps.forEach(function (op) { if (op.id === oldId) op.id = newId; });
}

var flushAgain = false;

function flushPendingOps() {
  if (isFlushing) { flushAgain = true; return Promise.resolve(); }
  if (!pendingOps.length || !navigator.onLine) return Promise.resolve();
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  isFlushing = true;
  pendingError = '';
  renderPendingBanner();
  var changed = false;
  function sendNext() {
    if (!pendingOps.length) return Promise.resolve();
    var op = pendingOps[0];
    var extra = Object.assign({}, op.payload || {});
    if (op.action !== 'add') extra.id = op.id;
    return callApi(op.action, extra).then(function (result) {
      var cancelled = pendingOps.indexOf(op) === -1;
      if (op.action === 'add') {
        // A list request started before this add must not drop the new card.
        listRequestSeq++;
        if (result.duplicate) {
          items = items.filter(function (item) { return item.id !== op.id; });
          showShareNotice('這個連結已經收藏過了', null, true);
        } else {
          var saved = result.item || {};
          if (saved.id) replacePendingId(op.id, saved.id);
          items = items.filter(function (item) { return item.id !== op.id && (!saved.id || item.id !== saved.id); });
          if (saved.id) items.unshift(saved);
        }
      }
      pendingOps = pendingOps.filter(function (entry) { return entry !== op; });
      // Deleted on the phone while the add was on its way: delete it on the sheet too.
      if (cancelled && op.action === 'add' && !result.duplicate && result.item && result.item.id) {
        items = items.filter(function (item) { return item.id !== result.item.id; });
        pendingOps.unshift({ opId: genLocalId(), action: 'delete', id: result.item.id, payload: {}, createdAt: new Date().toISOString() });
        result = { duplicate: true };
      }
      // Like onSaveItem: the backend add ignores title/summary, so send them as an update.
      var p = op.payload || {};
      var savedItem = result.item || {};
      if (op.action === 'add' && !result.duplicate && savedItem.id && (p.title || p.summary) &&
          ((p.title || '') !== (savedItem.title || '') || (p.summary || '') !== (savedItem.summary || ''))) {
        pendingOps.unshift({ opId: genLocalId(), action: 'update', id: savedItem.id, payload: { title: p.title || '', summary: p.summary || '' }, createdAt: new Date().toISOString() });
      }
      changed = true;
      savePendingOps();
      saveItemsCache();
      return sendNext();
    }).catch(function (err) {
      if ((op.action === 'update' || op.action === 'delete') && err && err.code === 'not_found') {
        pendingOps.shift();
        changed = true;
        savePendingOps();
        return sendNext();
      }
      if (err && (err.code === 'network' || err.code === 'busy')) return;
      pendingError = errorMessage(err);
      renderPendingBanner();
    });
  }
  return sendNext().then(function () {
    isFlushing = false;
    savePendingOps();
    if (flushAgain && pendingOps.length && !pendingError) {
      flushAgain = false;
      return flushPendingOps();
    }
    flushAgain = false;
    if (!pendingOps.length) {
      pendingError = '';
      if (changed) return refreshItems().catch(function () {});
    } else {
      scheduleFlush();
    }
  }).then(function () {
    renderPendingBanner();
    if (itemsLoaded) renderResults();
  }).catch(function () {
    isFlushing = false;
    scheduleFlush();
  });
}

function findSavedByUrl(url) {
  var target = Mnemosyne.canonicalUrl(url);
  if (!target) return null;
  for (var i = 0; i < items.length; i++) {
    if (Mnemosyne.canonicalUrl(items[i].url) === target) return items[i];
  }
  return null;
}

function formatItemDate(value) {
  if (!value) return '沒有日期';
  var date = new Date(value);
  if (isNaN(date.getTime())) return '沒有日期';
  return dateFormat.format(date);
}

function itemCategoryLabel(item) {
  var cats = item && item.category;
  if (Array.isArray(cats)) return cats.filter(Boolean).join('、') || '沒有分類';
  if (typeof cats === 'string' && cats.trim()) return cats;
  return '沒有分類';
}

// Save a new item on the phone first, show it right away, then send it in the background.
function queueLocalAdd(addPayload) {
  var localId = genLocalId();
  enqueuePendingOp('add', localId, addPayload);
  var now = new Date().toISOString();
  var tempItem = Object.assign({ id: localId, title: '', summary: '', note: '', category: [], tags: [], createdAt: now, updatedAt: now, image: '', _pending: true, _search: '' }, addPayload);
  searchText(tempItem);
  items.unshift(tempItem);
  itemsLoaded = true;
  saveItemsCache();
  renderPendingBanner();
  setTimeout(function () { flushPendingOps(); scheduleFlush(); }, 0);
  return tempItem;
}

function applyPendingOpsToItems(serverItems) {
  var result = serverItems.filter(function (item) {
    return !pendingOps.some(function (op) { return op.action === 'delete' && op.id === item.id; });
  });
  result = result.map(function (item) {
    var updateOp = null;
    pendingOps.forEach(function (op) {
      if (op.action === 'update' && op.id === item.id) updateOp = op;
    });
    if (updateOp) {
      item = Object.assign({}, item, updateOp.payload);
      item._pending = true;
    }
    return item;
  });
  var addOps = pendingOps.filter(function (op) { return op.action === 'add'; }).toReversed();
  addOps.forEach(function (op) {
    result = result.filter(function (item) { return item.id !== op.id; });
    result.unshift({
      id: op.id,
      url: op.payload.url || '',
      title: op.payload.title || op.payload.url || '',
      summary: op.payload.summary || '',
      note: op.payload.note || '',
      category: op.payload.category || [],
      tags: op.payload.tags || [],
      platform: op.payload.platform || detectPlatformFromUrl(op.payload.url || ''),
      createdAt: op.createdAt,
      updatedAt: op.createdAt,
      image: '',
      _pending: true,
      _search: '',
    });
  });
  return result;
}
var categories = [];
var editingId = null;
var useFormMeta = false;
var pendingDelete = null;
var renderToken = 0;
var currentView = 'list';
var query = '';
var sortMode = readSort();
var viewMode = readView();
var platformFilter = '';
var categoryFilter = '';
var tagFilter = '';
var visibleLimit = PAGE_SIZE;
var searchTimer = null;
var filtersOpen = false;
var pendingRevealId = null;
var selectionMode = false;
var selectedIds = [];
var selectionJustAddedId = null;
var longPressTimer = null;
var longPressStartX = 0;
var longPressStartY = 0;
var bulkRunning = false;

var navBack = document.getElementById('nav-back');
var navAdd = document.getElementById('nav-add');
var navManage = document.getElementById('nav-manage');
var navSettings = document.getElementById('nav-settings');
var banner = document.getElementById('banner');
var bannerText = document.getElementById('banner-text');
var bannerEdit = document.getElementById('banner-edit');
var viewList = document.getElementById('view-list');
var viewForm = document.getElementById('view-form');
var viewSettings = document.getElementById('view-settings');
var viewManage = document.getElementById('view-manage');
var viewLedger = document.getElementById('view-ledger');
var screenPager = document.getElementById('screen-pager');
var screenToggle = document.getElementById('screen-toggle');
var toggleBookmarks = document.getElementById('toggle-bookmarks');
var toggleLedger = document.getElementById('toggle-ledger');
var brandSub = document.getElementById('brand-sub');
var settingsToManage = document.getElementById('settings-to-manage');
var manageCategoryList = document.getElementById('manage-category-list');
var manageNewCategoryBtn = document.getElementById('manage-new-category');
var manageTagList = document.getElementById('manage-tag-list');
var manageTagSearch = document.getElementById('manage-tag-search');
var manageNewTagInput = document.getElementById('manage-new-tag-name');
var manageNewTagAddBtn = document.getElementById('manage-new-tag-add');
var manageDupList = document.getElementById('manage-dup-list');
var manageDupsBox = document.getElementById('manage-dups-box');
var manageAiRun = document.getElementById('manage-ai-run');
var manageAiCount = document.getElementById('manage-ai-count');
var manageAiStatus = document.getElementById('manage-ai-status');
var catDialogTitle = document.getElementById('cat-dialog-title');
var catCreateBtn = document.getElementById('cat-create');
var tagDialog = document.getElementById('tag-dialog');
var tagForm = document.getElementById('tag-form');
var editTagName = document.getElementById('edit-tag-name');
var tagDialogMessage = document.getElementById('tag-dialog-message');
var tagCancelBtn = document.getElementById('tag-cancel');
var tagSubmitBtn = document.getElementById('tag-submit');

var editingCategory = null;
var renamingTag = null;
var confirmAction = null;
var confirmRequiresNetwork = false;
var listTools = document.getElementById('list-tools');
var searchInput = document.getElementById('search');
var sortSelect = document.getElementById('sort');
var platformFilters = document.getElementById('platform-filters');
var categoryFilters = document.getElementById('category-filters');
var activeFilters = document.getElementById('active-filters');
var resultCount = document.getElementById('result-count');
var listStatus = document.getElementById('list-status');
var empty = document.getElementById('empty');
var emptyText = document.getElementById('empty-text');
var emptyAdd = document.getElementById('empty-add');
var clearFiltersBtn = document.getElementById('clear-filters');
var cards = document.getElementById('cards');
var showMoreBtn = document.getElementById('show-more');
var filterToggle = document.getElementById('filter-toggle');
var viewToggle = document.getElementById('view-toggle');
var filterPanel = document.getElementById('filter-panel');
var bulkSelectToggle = document.getElementById('bulk-select-toggle');
var bulkToolbar = document.getElementById('bulk-toolbar');
var bulkSelectedCount = document.getElementById('bulk-selected-count');
var bulkSelectAll = document.getElementById('bulk-select-all');
var bulkCategoryBtn = document.getElementById('bulk-category');
var bulkTagsBtn = document.getElementById('bulk-tags');
var bulkDeleteBtn = document.getElementById('bulk-delete');
var bulkCancelBtn = document.getElementById('bulk-cancel');
var bulkPanel = document.getElementById('bulk-panel');
var bulkPanelTitle = document.getElementById('bulk-panel-title');
var bulkCategoryContent = document.getElementById('bulk-category-content');
var bulkCategoryOptions = document.getElementById('bulk-category-options');
var bulkTagContent = document.getElementById('bulk-tag-content');
var bulkTagInput = document.getElementById('bulk-tag-input');
var bulkPanelError = document.getElementById('bulk-panel-error');
var bulkApplyBtn = document.getElementById('bulk-apply');
var formHeading = document.getElementById('form-heading');
var itemForm = document.getElementById('item-form');
var itemUrl = document.getElementById('item-url');
var itemTitle = document.getElementById('item-title');
var itemSummary = document.getElementById('item-summary');
var itemNote = document.getElementById('item-note');
var itemCategory = document.getElementById('item-category');
var itemTags = document.getElementById('item-tags');
var pasteBtn = document.getElementById('paste-btn');
var previewBtn = document.getElementById('preview-btn');
var previewStatus = document.getElementById('preview-status');
var formMessage = document.getElementById('form-message');
var saveBtn = document.getElementById('save-btn');
var formDelete = document.getElementById('form-delete');
var settingsForm = document.getElementById('settings-form');
var secretKeyInput = document.getElementById('secret-key');
var toggleKey = document.getElementById('toggle-key');
var settingsMessage = document.getElementById('settings-message');
var clearSettingsBtn = document.getElementById('clear-settings');
var confirmBox = document.getElementById('confirm');
var confirmText = document.getElementById('confirm-text');
var confirmDeleteBtn = document.getElementById('confirm-delete');
var confirmCancelBtn = document.getElementById('confirm-cancel');

function isComposingEnter(event) {
  return event.isComposing === true || event.keyCode === 229;
}

var pendingDialogFocus = null;

function rememberDialogFocus(target) {
  pendingDialogFocus = target;
}

function restorePendingFocus() {
  var target = pendingDialogFocus;
  pendingDialogFocus = null;
  if (!target) return;
  setTimeout(function () {
    var el = null;
    if (target && target.itemId) {
      var list = cards ? cards.querySelectorAll('.card') : [];
      var card = null;
      for (var i = 0; i < list.length; i++) {
        if (list[i].getAttribute('data-id') === String(target.itemId)) card = list[i];
      }
      el = (card && card.querySelector('.card-actions button')) || card;
    } else if (typeof target === 'string') {
      el = document.querySelector(target);
    } else {
      el = target;
    }
    if (el && !el.hidden && typeof el.focus === 'function') el.focus();
  }, 0);
}

function openDialog(el) {
  if (!el) return;
  if (typeof el.showModal === 'function') {
    if (!el.open) el.showModal();
  } else {
    el.hidden = false;
  }
}

function closeDialog(el) {
  if (!el) return;
  if (typeof el.close === 'function') {
    if (el.open) el.close();
  } else {
    el.hidden = true;
  }
}

function readSort() {
  var saved = localStorage.getItem(STORAGE_SORT);
  if (saved === 'oldest' || saved === 'title' || saved === 'newest') return saved;
  return 'newest';
}

function readView() {
  try {
    return localStorage.getItem(STORAGE_VIEW) === 'grid' ? 'grid' : 'list';
  } catch (err) {
    return 'list';
  }
}

function applyViewMode() {
  if (cards) {
    if (viewMode === 'grid') cards.classList.add('cards-grid');
    else cards.classList.remove('cards-grid');
  }
  if (viewToggle) {
    var grid = viewMode === 'grid';
    viewToggle.setAttribute('aria-pressed', grid ? 'true' : 'false');
    viewToggle.setAttribute('aria-label', grid ? '改成清單檢視' : '改成格子檢視');
    viewToggle.setAttribute('title', grid ? '清單檢視' : '格子檢視');
    var gridIcon = viewToggle.querySelector('.view-icon-grid');
    var listIcon = viewToggle.querySelector('.view-icon-list');
    if (gridIcon) gridIcon.hidden = grid;
    if (listIcon) listIcon.hidden = !grid;
  }
}

function setViewMode(next) {
  viewMode = next === 'grid' ? 'grid' : 'list';
  try { localStorage.setItem(STORAGE_VIEW, viewMode); } catch (err) {}
  applyViewMode();
  if (itemsLoaded) renderResults();
}

var openCardMenu = null;

function closeCardMenu() {
  if (!openCardMenu) return;
  var menu = openCardMenu;
  var toggle = menu._toggle;
  menu.hidden = true;
  var card = menu.closest('.card');
  if (card) card.classList.remove('is-menu-open');
  if (toggle) toggle.setAttribute('aria-expanded', 'false');
  openCardMenu = null;
}

function toggleCardMenu(toggle, menu) {
  if (openCardMenu === menu) {
    closeCardMenu();
    return;
  }
  closeCardMenu();
  menu.hidden = false;
  toggle.setAttribute('aria-expanded', 'true');
  menu._toggle = toggle;
  openCardMenu = menu;
  var card = menu.closest('.card');
  if (card) card.classList.add('is-menu-open');
  var first = menu.querySelector('button');
  if (first) first.focus();
}

function cardTitleText(item) {
  var itemTitleText = String(item.title || '').trim();
  if (itemTitleText && itemTitleText !== item.url) return itemTitleText;
  return hostFromUrl(item.url) || '沒有標題';
}

function categorySymbols(item) {
  var symbols = [];
  categoryNames(item).forEach(function (name) {
    var match = String(name || '').match(/(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)\s*$/u);
    if (match) symbols.push(match[1]);
  });
  return symbols;
}

function hasSettings() {
  return Boolean(localStorage.getItem(STORAGE_KEY));
}

function isHttpUrl(value) {
  try {
    var parsed = new URL(String(value).trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch (err) {
    return false;
  }
}

var SHARE_STORAGE = 'mnemosyne.share';

function firstHttpUrl(value) {
  var match = String(value == null ? '' : value).match(/https?:\/\/[^\s<>"']+/i);
  if (!match) return '';
  var raw = match[0].replace(/[\u4e00-\u9fa5\u3000-\u303f\uff00-\uffef)\].,;:!?，。、】）》」』]+$/g, '');
  if (!isHttpUrl(raw)) return '';
  return new URL(raw).href;
}

function sharedLinkFromParams(params) {
  var fields = ['url', 'text', 'title'];
  for (var i = 0; i < fields.length; i++) {
    var val = params.get(fields[i]);
    if (val) {
      var found = firstHttpUrl(val);
      if (found) return found;
    }
  }
  return '';
}

function pendingShare() {
  var raw = sessionStorage.getItem(SHARE_STORAGE);
  if (!raw) return null;
  try {
    var parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return { url: typeof parsed.url === 'string' ? parsed.url : '' };
  } catch (err) {
    sessionStorage.removeItem(SHARE_STORAGE);
    return null;
  }
}

function rememberShareFromLocation() {
  var params = new URLSearchParams(location.search);
  var isShare = params.get('share') === '1' || params.has('url') || params.has('text') || params.has('title');
  if (!isShare) return false;
  var link = sharedLinkFromParams(params);
  sessionStorage.setItem(SHARE_STORAGE, JSON.stringify({ url: link }));
  history.replaceState(null, '', location.pathname + location.hash);
  return true;
}

function applySharedDraft() {
  var shared = pendingShare();
  if (!shared) return;
  sessionStorage.removeItem(SHARE_STORAGE);
  if (shared.url) {
    itemUrl.value = shared.url;
    onPreview();
    return;
  }
  previewStatus.hidden = false;
  previewStatus.textContent = '這次分享裡沒有找到連結。';
}

function openSharedAdd() {
  if (location.hash !== '#/add') location.hash = '#/add';
  else showForm(null);
}

function errorMessage(err) {
  var code = err && err.code;
  var messages = {
    unauthorized: '金鑰不正確。請到設定確認金鑰。',
    invalid_url: '請貼上以 http 或 https 開頭的網址。',
    not_found: '找不到這則珍藏，可能已經刪除。',
    duplicate: '已經有同名的分類。',
    not_setup: '試算表還沒建立。請在 Apps Script 執行 setup。',
    busy: '暫時忙碌，請再試一次。',
    network: '連不上後端。請檢查網址與網路。',
    bad_response: '後端的回覆無法讀取。請確認網址是以 /exec 結尾的部署網址。',
    method_not_allowed: '請改用以 /exec 結尾的部署網址。',
    unknown_action: '後端還沒更新，這個功能暫時不能用。',
    no_gemini_key: '後端還沒設定 AI 金鑰，這個功能暫時不能用。',
    duplicate_invoice: '這張發票已經記過了。',
  };
  if (messages[code]) return messages[code];
  if (code && /^[a-z0-9_]+$/.test(code)) return '發生問題（' + code + '）。請再試一次。';
  return '發生問題，請再試一次。';
}

function categoryTagErrorMessage(err) {
  var message = errorMessage(err);
  return err && err.code === 'network' ? message + '需要連上網路才能修改分類和標籤。' : message;
}

function callApi(action, extra) {
  var key = localStorage.getItem(STORAGE_KEY);
  var payload = { key: key, action: action };
  var keepalive = false;
  if (extra) {
    Object.keys(extra).forEach(function (name) {
      if (name === 'keepalive') {
        keepalive = extra.keepalive === true;
        return;
      }
      payload[name] = extra[name];
    });
  }
  return fetch(DEFAULT_EXEC_URL, {
    method: 'POST',
    redirect: 'follow',
    keepalive: keepalive,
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

function taipeiDay(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function hostFromUrl(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch (err) {
    return '';
  }
}

function formatDate(iso) {
  if (!iso) return '';
  var date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  var day = taipeiDay(date);
  var today = taipeiDay(new Date());
  if (day === today) return '今天';
  var parts = today.split('-').map(Number);
  var prev = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]) - 86400000);
  var yesterday = prev.getUTCFullYear() + '-' + String(prev.getUTCMonth() + 1).padStart(2, '0') + '-' + String(prev.getUTCDate()).padStart(2, '0');
  if (day === yesterday) return '昨天';
  var bits = day.split('-');
  if (bits[0] === today.slice(0, 4)) return String(Number(bits[1])) + '/' + String(Number(bits[2]));
  return bits[0] + '/' + String(Number(bits[1])) + '/' + String(Number(bits[2]));
}

function parseTags(value) {
  return String(value || '').split(',').map(function (part) {
    return part.trim();
  }).filter(Boolean);
}

function showBanner(err) {
  banner.hidden = false;
  banner.className = 'banner';
  bannerText.textContent = errorMessage(err);
  bannerEdit.hidden = true;
}

function clearBanner() {
  banner.hidden = true;
  bannerText.textContent = '';
  bannerEdit.hidden = true;
}

function showShareNotice(text, item, ok) {
  banner.hidden = false;
  banner.className = ok ? 'banner ok' : 'banner';
  bannerText.textContent = text;
  if (item && item.id) {
    bannerEdit.hidden = false;
    bannerEdit.onclick = function () {
      rememberDialogFocus('#banner-edit');
      location.hash = '#/edit/' + encodeURIComponent(item.id);
    };
  } else {
    bannerEdit.hidden = true;
    bannerEdit.onclick = null;
  }
}

function saveSharedNow() {
  var shared = pendingShare();
  if (!shared) return;
  sessionStorage.removeItem(SHARE_STORAGE);
  location.hash = '#/';
  showList();
  if (!shared.url) {
    showShareNotice('這次分享裡沒有找到連結。', null, false);
    return;
  }
  if (findSavedByUrl(shared.url)) {
    showShareNotice('這個連結已經收藏過了', null, true);
    return;
  }
  var saved = queueLocalAdd({ url: shared.url, note: '', category: '', tags: [], platform: detectPlatformFromUrl(shared.url), guess: true });
  showList();
  // Wait for the '#/' route change to finish so it does not clear this notice.
  setTimeout(function () {
    showShareNotice('已存 ' + shareLabel(saved), saved, true);
    renderPendingBanner();
    revealNewItem(saved.id);
  }, 50);
}

function shareLabel(item) {
  if (!item) return '珍藏';
  var title = String(item.title || '').trim();
  if (title && title !== item.url) return title.length > 24 ? title.slice(0, 24) + '…' : title;
  return hostFromUrl(item.url) || '珍藏';
}

function setHeader() {
  var configured = hasSettings();
  var main = currentView === 'list' || currentView === 'ledger';
  navAdd.hidden = !main;
  navAdd.setAttribute('aria-label', currentView === 'ledger' ? '記一筆' : '新增');
  navAdd.setAttribute('title', currentView === 'ledger' ? '記一筆' : '新增');
  if (navManage) navManage.hidden = currentView !== 'list';
  navSettings.hidden = !main;
  navBack.hidden = main || !configured;
  if (screenToggle) screenToggle.hidden = !main || !configured;
  if (toggleBookmarks) {
    toggleBookmarks.classList.toggle('is-on', currentView === 'list');
    toggleBookmarks.setAttribute('aria-pressed', currentView === 'list' ? 'true' : 'false');
  }
  if (toggleLedger) {
    toggleLedger.classList.toggle('is-on', currentView === 'ledger');
    toggleLedger.setAttribute('aria-pressed', currentView === 'ledger' ? 'true' : 'false');
  }
  if (brandSub) brandSub.textContent = currentView === 'ledger' ? '智祥的記帳' : '智祥的收藏';
}

function setView(name) {
  if (!pagerScrollSaved && (currentView === 'list' || currentView === 'ledger') && name !== currentView) {
    saveMainScroll();
  }
  pagerScrollSaved = false;
  currentView = name;
  if (name !== 'form') viewList.hidden = name !== 'list';
  if (name === 'form') openDialog(viewForm);
  else closeDialog(viewForm);
  viewSettings.hidden = name !== 'settings';
  if (viewManage) viewManage.hidden = name !== 'manage';
  if (viewLedger) viewLedger.hidden = name !== 'ledger';
  setHeader();
  if (name === 'list' || name === 'ledger') restoreMainScroll(name);
  if (name === 'list') restorePendingFocus();
}

function closeItemForm() {
  openList();
}

function resetConfirmState() {
  pendingDelete = null;
  confirmAction = null;
  confirmRequiresNetwork = false;
  pendingDuplicateSave = null;
  if (confirmDeleteBtn) confirmDeleteBtn.textContent = '刪除';
  var hintEl = confirmBox.querySelector('.hint');
  if (hintEl) hintEl.textContent = '刪除後不會留在清單裡。';
}

function hideConfirm() {
  closeDialog(confirmBox);
  resetConfirmState();
}

function openConfirmAction(title, hint, action) {
  pendingDelete = null;
  confirmAction = action;
  confirmRequiresNetwork = true;
  confirmText.textContent = title;
  var hintEl = confirmBox.querySelector('.hint');
  if (hintEl) hintEl.textContent = hint;
  openDialog(confirmBox);
  confirmCancelBtn.focus();
}

function showFormMessage(text, ok) {
  formMessage.hidden = false;
  formMessage.className = ok ? 'banner ok' : 'banner';
  formMessage.textContent = text;
}

function clearFormMessage() {
  formMessage.hidden = true;
  formMessage.textContent = '';
  formMessage.className = 'banner';
}

function refreshCategories() {
  return callApi('listCategories').then(function (data) {
    categories = Array.isArray(data.categories) ? data.categories : [];
    try { localStorage.setItem('mnemosyne.categoriesCache', JSON.stringify(categories)); } catch (err) {}
    return categories;
  });
}

function orderedCategoryRows(query) {
  var needle = String(query || '').trim().toLowerCase();
  var byParent = {};
  categories.forEach(function (cat) {
    var name = cat && cat.name ? String(cat.name).trim() : '';
    if (!name) return;
    var parent = cat.parent ? String(cat.parent).trim() : '';
    if (!byParent[parent]) byParent[parent] = [];
    byParent[parent].push({ name: name, color: cat.color || '', parent: parent });
  });
  Object.keys(byParent).forEach(function (key) {
    byParent[key].sort(function (a, b) { return a.name.localeCompare(b.name, 'zh-Hant'); });
  });
  function subtreeHasMatch(name, guard) {
    if (guard > 8) return false;
    if (!needle || name.toLowerCase().indexOf(needle) !== -1) return true;
    var kids = byParent[name] || [];
    for (var i = 0; i < kids.length; i++) {
      if (subtreeHasMatch(kids[i].name, guard + 1)) return true;
    }
    return false;
  }
  var out = [];
  function walk(parent, depth, guard) {
    if (guard > 8) return;
    (byParent[parent] || []).forEach(function (cat) {
      if (needle && !subtreeHasMatch(cat.name, 0)) return;
      out.push({ name: cat.name, color: cat.color, depth: depth });
      walk(cat.name, depth + 1, guard + 1);
    });
  }
  walk('', 0, 0);
  return out;
}

function renderCategoryPicker() {
  var chosenBox = document.getElementById('chosen-category');
  var list = document.getElementById('category-list');
  var search = document.getElementById('category-search');
  if (!chosenBox || !list || !itemCategory) return;
  var chosen = categoryNames({ category: itemCategory.value });
  chosenBox.replaceChildren();
  if (chosen.length) {
    chosenBox.hidden = false;
    chosen.forEach(function (name) {
      var picked = document.createElement('button');
      picked.type = 'button';
      picked.className = 'cat-chip';
      picked.textContent = name;
      var pickedColor = colorFor(name) || '#3d8195';
      picked.style.background = pickedColor;
      picked.style.color = chipTextColor(pickedColor);
      picked.addEventListener('click', function () {
        categoryTouched = true;
        writeCategoryField(chosen.filter(function (entry) { return entry !== name; }));
        renderCategoryPicker();
      });
      chosenBox.appendChild(picked);
    });
  } else {
    chosenBox.hidden = true;
  }
  var query = search ? search.value : '';
  list.className = 'chips';
  list.replaceChildren();
  orderedCategoryRows(query).forEach(function (row) {
    var on = chosen.indexOf(row.name) !== -1;
    var chip = makeChip(row.name, null, on, row.name, row.color || '#90a4ae');
    if (row.depth) chip.className += ' chip-child';
    chip.addEventListener('click', function () {
      categoryTouched = true;
      var next = categoryNames({ category: itemCategory.value });
      var index = next.indexOf(row.name);
      if (index === -1) next.push(row.name);
      else next.splice(index, 1);
      writeCategoryField(next);
      renderCategoryPicker();
    });
    list.appendChild(chip);
  });
}

function usableImage(value) {
  var text = value == null ? '' : String(value).trim();
  if (!text || text === '-') return '';
  return text;
}

function faviconUrl(pageUrl) {
  var match = /^https?:\/\/([^/?#]+)/i.exec(String(pageUrl || ''));
  if (!match) return '';
  var host = match[1].split(':')[0];
  if (!host) return '';
  return 'https://www.google.com/s2/favicons?domain=' + encodeURIComponent(host) + '&sz=64';
}

function renderThumb(item) {
  var box = document.createElement('div');
  box.className = 'thumb';
  var photo = usableImage(item.image);
  var icon = faviconUrl(item.url);
  function showIcon() {
    box.replaceChildren();
    if (!icon) {
      box.classList.add('thumb-empty');
      return;
    }
    var fallback = document.createElement('img');
    fallback.className = 'thumb-icon';
    fallback.alt = '';
    fallback.referrerPolicy = 'no-referrer';
    fallback.src = icon;
    fallback.addEventListener('error', function () {
      box.replaceChildren();
      box.classList.add('thumb-empty');
    });
    box.appendChild(fallback);
  }
  if (photo) {
    var img = document.createElement('img');
    img.className = 'thumb-photo';
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.src = photo;
    img.addEventListener('error', showIcon);
    box.appendChild(img);
  } else {
    showIcon();
  }
  return box;
}

function renderGridThumb(item) {
  var box = document.createElement('div');
  box.className = 'thumb';
  var photo = usableImage(item.image);
  var fallbackText = hostFromUrl(item.url) || cardTitleText(item);
  function showFallback() {
    box.replaceChildren();
    box.classList.add('thumb-empty');
    var text = document.createElement('span');
    text.className = 'thumb-fallback';
    text.textContent = fallbackText;
    box.appendChild(text);
  }
  if (photo) {
    var img = document.createElement('img');
    img.className = 'thumb-photo';
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.src = photo;
    img.addEventListener('error', showFallback);
    box.appendChild(img);
  } else {
    showFallback();
  }
  return box;
}

function renderCardMenu(item) {
  var wrap = document.createElement('div');
  wrap.className = 'card-menu';
  var more = document.createElement('button');
  more.type = 'button';
  more.className = 'card-more';
  more.setAttribute('aria-label', '更多');
  more.setAttribute('aria-haspopup', 'menu');
  more.setAttribute('aria-expanded', 'false');
  more.textContent = '⋯';
  var menu = document.createElement('div');
  menu.className = 'card-menu-list';
  menu.hidden = true;
  menu.setAttribute('role', 'menu');
  var edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'ghost';
  edit.setAttribute('role', 'menuitem');
  edit.textContent = '編輯';
  var remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'ghost card-delete';
  remove.setAttribute('role', 'menuitem');
  remove.textContent = '刪除';
  edit.addEventListener('click', function (event) {
    event.preventDefault();
    event.stopPropagation();
    closeCardMenu();
    rememberDialogFocus({ itemId: item.id });
    location.hash = '#/edit/' + encodeURIComponent(item.id);
  });
  remove.addEventListener('click', function (event) {
    event.preventDefault();
    event.stopPropagation();
    closeCardMenu();
    rememberDialogFocus({ itemId: item.id });
    openConfirm(item);
  });
  more.addEventListener('click', function (event) {
    event.preventDefault();
    event.stopPropagation();
    toggleCardMenu(more, menu);
  });
  menu.addEventListener('click', function (event) { event.stopPropagation(); });
  menu.addEventListener('keydown', function (event) {
    var items = Array.prototype.slice.call(menu.querySelectorAll('button'));
    var index = items.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      closeCardMenu();
      more.focus();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[(index + 1) % items.length].focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[(index - 1 + items.length) % items.length].focus();
    } else if (event.key === 'Tab') {
      closeCardMenu();
    }
  });
  menu.append(edit, remove);
  wrap.append(more, menu);
  return wrap;
}

function renderCard(item) {
  var card = document.createElement('article');
  card.className = 'card' + (selectionMode ? ' is-selecting' : '') + (selectedIds.indexOf(item.id) !== -1 ? ' is-selected' : '');
  card.setAttribute('data-id', item.id);
  if (selectionMode) {
    var selected = selectedIds.indexOf(item.id) !== -1;
    card.tabIndex = 0;
    card.setAttribute('role', 'checkbox');
    card.setAttribute('aria-checked', selected ? 'true' : 'false');
    var check = document.createElement('span');
    check.className = 'selection-check';
    check.setAttribute('aria-hidden', 'true');
    check.textContent = selected ? '✓' : '';
    card.appendChild(check);
  }
  card.addEventListener('click', function (event) {
    if (!selectionMode) return;
    event.preventDefault();
    event.stopPropagation();
    // Cards re-render shorter after a long-press, so the release click can land on another card.
    if (selectionJustAddedId) {
      selectionJustAddedId = null;
      return;
    }
    toggleSelectedItem(item.id);
  }, true);
  card.addEventListener('pointerdown', function (event) {
    if (selectionMode || (event.pointerType !== 'touch' && event.pointerType !== 'pen')) return;
    longPressStartX = event.clientX;
    longPressStartY = event.clientY;
    clearTimeout(longPressTimer);
    longPressTimer = setTimeout(function () {
      selectionJustAddedId = item.id;
      setTimeout(function () {
        if (selectionJustAddedId === item.id) selectionJustAddedId = null;
      }, 1000);
      enterSelectionMode(item.id);
    }, 550);
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (name) {
    card.addEventListener(name, function () { clearTimeout(longPressTimer); });
  });
  card.addEventListener('pointermove', function (event) {
    if (Math.abs(event.clientX - longPressStartX) > 12 || Math.abs(event.clientY - longPressStartY) > 12) clearTimeout(longPressTimer);
  });

  if (viewMode === 'grid') {
    var open = document.createElement('a');
    open.className = 'grid-open';
    open.href = item.url || '#';
    open.target = '_blank';
    open.rel = 'noopener noreferrer';
    open.setAttribute('aria-label', cardTitleText(item));
    open.appendChild(renderGridThumb(item));
    var foot = document.createElement('div');
    foot.className = 'grid-foot';
    var title = document.createElement('span');
    title.className = 'title';
    title.textContent = cardTitleText(item);
    var meta = document.createElement('div');
    meta.className = 'grid-meta';
    var badge = document.createElement('span');
    var platform = PLATFORM_LABEL[item.platform] ? item.platform : 'web';
    badge.className = 'badge ' + platform;
    badge.textContent = platform === 'instagram' ? 'IG' : (platform === 'facebook' ? 'FB' : PLATFORM_LABEL[platform]);
    meta.appendChild(badge);
    categorySymbols(item).forEach(function (symbol) {
      var mark = document.createElement('span');
      mark.className = 'grid-cat';
      mark.textContent = symbol;
      meta.appendChild(mark);
    });
    if (item._pending) {
      var pendingBadge = document.createElement('span');
      pendingBadge.className = 'pending-badge';
      pendingBadge.textContent = '待同步';
      meta.appendChild(pendingBadge);
    }
    foot.append(title, meta);
    open.appendChild(foot);
    card.appendChild(open);
    if (!selectionMode) card.appendChild(renderCardMenu(item));
    if (selectionMode) {
      open.tabIndex = -1;
      card.addEventListener('keydown', function (event) {
        if (event.key !== ' ' && event.key !== 'Enter') return;
        if (isComposingEnter(event)) return;
        event.preventDefault();
        toggleSelectedItem(item.id);
      });
    }
    return card;
  }

  var top = document.createElement('div');
  top.className = 'card-top';
  var main = document.createElement('div');
  main.className = 'card-main';

  var meta = document.createElement('div');
  meta.className = 'meta';
  var badge = document.createElement('span');
  var platform = PLATFORM_LABEL[item.platform] ? item.platform : 'web';
  badge.className = 'badge ' + platform;
  badge.textContent = PLATFORM_LABEL[platform];
  var time = document.createElement('time');
  if (item.createdAt) time.dateTime = item.createdAt;
  time.textContent = formatDate(item.createdAt);
  meta.append(badge, time);
  if (item._pending) {
    var pendingBadge = document.createElement('span');
    pendingBadge.className = 'pending-badge';
    pendingBadge.textContent = '待同步';
    meta.append(pendingBadge);
  }

  var title = document.createElement('a');
  title.className = 'title';
  title.href = item.url || '#';
  title.target = '_blank';
  title.rel = 'noopener noreferrer';
  var itemTitleText = String(item.title || '').trim();
  if (itemTitleText && itemTitleText !== item.url) {
    title.textContent = itemTitleText;
  } else {
    title.textContent = hostFromUrl(item.url) || '沒有標題';
  }
  main.append(meta, title);
  if (!itemTitleText || itemTitleText === item.url) {
    var missing = document.createElement('p');
    missing.className = 'title-missing';
    missing.textContent = '沒有標題';
    main.append(missing);
  }

  if (item.summary) {
    var summary = document.createElement('p');
    summary.className = 'summary';
    summary.textContent = item.summary;
    main.append(summary);
  }
  if (item.note) {
    var note = document.createElement('p');
    note.className = 'note';
    note.textContent = item.note;
    main.append(note);
  }
  var itemCategories = categoryNames(item);
  if (itemCategories.length) {
    var category = document.createElement('div');
    category.className = 'category';
    itemCategories.forEach(function (name) {
      var chip = document.createElement('span');
      chip.className = 'cat-chip';
      chip.textContent = name;
      var chipColor = colorFor(name);
      if (chipColor) {
        chip.style.background = chipColor;
        chip.style.color = chipTextColor(chipColor);
      }
      category.appendChild(chip);
    });
    main.append(category);
  }
  var tags = Array.isArray(item.tags) ? item.tags : [];
  if (tags.length) {
    var row = document.createElement('div');
    row.className = 'tags';
    tags.forEach(function (tag) {
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'tag' + (tag === tagFilter ? ' is-on' : '');
      chip.textContent = tag;
      chip.addEventListener('click', function () {
        tagFilter = tagFilter === tag ? '' : tag;
        visibleLimit = PAGE_SIZE;
        renderResults();
      });
      row.append(chip);
    });
    main.append(row);
  }

  var actions = document.createElement('div');
  actions.className = 'card-actions';
  var edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'ghost';
  edit.textContent = '編輯';
  edit.addEventListener('click', function () {
    rememberDialogFocus({ itemId: item.id });
    location.hash = '#/edit/' + encodeURIComponent(item.id);
  });
  var remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'ghost card-delete';
  remove.textContent = '刪除';
  remove.addEventListener('click', function (event) {
    event.stopPropagation();
    rememberDialogFocus({ itemId: item.id });
    openConfirm(item);
  });
  actions.append(edit, remove);
  main.append(actions);
  top.append(renderThumb(item), main);
  card.append(top);
  if (selectionMode) {
    title.tabIndex = -1;
    edit.tabIndex = -1;
    var innerButtons = card.querySelectorAll('button, a');
    for (var bi = 0; bi < innerButtons.length; bi++) innerButtons[bi].tabIndex = -1;
    card.addEventListener('keydown', function (event) {
      if (event.key !== ' ' && event.key !== 'Enter') return;
      if (isComposingEnter(event)) return;
      event.preventDefault();
      toggleSelectedItem(item.id);
    });
  }
  return card;
}

function tagsOf(item) {
  return Array.isArray(item.tags) ? item.tags : [];
}

function categoryNames(item) {
  var value = item && item.category;
  var pieces = [];
  if (Array.isArray(value)) pieces = value;
  else if (value != null && String(value).trim()) pieces = String(value).split(';');
  var names = [];
  var seen = {};
  pieces.forEach(function (part) {
    var name = String(part == null ? '' : part).trim();
    if (!name || seen[name]) return;
    seen[name] = true;
    names.push(name);
  });
  return names;
}

function writeCategoryField(names) {
  itemCategory.value = categoryNames({ category: names }).join('; ');
}

function itemHasCategory(item, filter) {
  var names = categoryNames(item);
  if (filter === '__none__') return names.length === 0;
  for (var i = 0; i < names.length; i++) {
    if (categoryInFilter(names[i], filter)) return true;
  }
  return false;
}

function categoryInFilter(name, filter) {
  var root = String(filter || '').trim();
  var current = name == null ? '' : String(name).trim();
  if (!root) return true;
  if (root === '__none__') return current === '';
  var children = {};
  categories.forEach(function (cat) {
    var parent = cat.parent ? String(cat.parent).trim() : '';
    var catName = cat.name ? String(cat.name).trim() : '';
    if (!parent || !catName) return;
    if (!children[parent]) children[parent] = [];
    children[parent].push(catName);
  });
  var matched = {};
  var stack = [root];
  var guard = 0;
  while (stack.length && guard < 1000) {
    guard += 1;
    var next = stack.pop();
    if (!next || matched[next]) continue;
    matched[next] = true;
    (children[next] || []).forEach(function (child) { stack.push(child); });
  }
  return Boolean(matched[current]);
}

function colorFor(name) {
  for (var i = 0; i < categories.length; i++) {
    if (categories[i].name === name && categories[i].color) return categories[i].color;
  }
  return '';
}

function chipTextColor(hex) {
  var raw = String(hex || '').replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(raw)) return '#fff';
  var r = parseInt(raw.slice(0, 2), 16);
  var g = parseInt(raw.slice(2, 4), 16);
  var b = parseInt(raw.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 > 160 ? '#1e1a16' : '#fff';
}

function searchText(item) {
  if (item._search) return item._search;
  item._search = [item.title, item.summary, item.note]
    .concat(categoryNames(item))
    .concat(tagsOf(item))
    .join('\n')
    .toLowerCase();
  return item._search;
}

function searchWords() {
  return query.trim().toLowerCase().split(/[\s\u3000]+/).filter(Boolean);
}

function matchesQuery(item, words) {
  if (!words.length) return true;
  var text = searchText(item);
  for (var i = 0; i < words.length; i++) {
    if (text.indexOf(words[i]) === -1) return false;
  }
  return true;
}

function platformOf(item) {
  return PLATFORM_LABEL[item.platform] ? item.platform : 'web';
}

function filteredItems() {
  var words = searchWords();
  var list = [];
  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    if (platformFilter && platformOf(item) !== platformFilter) continue;
    if (categoryFilter && !itemHasCategory(item, categoryFilter)) continue;
    if (tagFilter && tagsOf(item).indexOf(tagFilter) === -1) continue;
    if (!matchesQuery(item, words)) continue;
    list.push(item);
  }
  if (sortMode === 'oldest') {
    list.sort(function (a, b) { return timeValue(a) - timeValue(b); });
  } else if (sortMode === 'title') {
    list.sort(function (a, b) {
      var at = (a.title || a.url || '').trim();
      var bt = (b.title || b.url || '').trim();
      return at.localeCompare(bt, 'zh-Hant', { sensitivity: 'base', numeric: true });
    });
  } else {
    list.sort(function (a, b) { return timeValue(b) - timeValue(a); });
  }
  return list;
}

function timeValue(item) {
  var time = Date.parse(item.createdAt || '');
  return Number.isNaN(time) ? 0 : time;
}

function filtersActive() {
  return Boolean(query.trim() || platformFilter || categoryFilter || tagFilter);
}

function makeChip(label, count, pressed, value, color) {
  var button = document.createElement('button');
  button.type = 'button';
  button.className = 'chip' + (pressed ? ' is-on' : '');
  button.setAttribute('aria-pressed', pressed ? 'true' : 'false');
  button.setAttribute('data-value', value);
  if (color) {
    var dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.background = color;
    button.appendChild(dot);
  }
  button.appendChild(document.createTextNode(label));
  if (count != null) {
    var mark = document.createElement('span');
    mark.className = 'count';
    mark.textContent = String(count);
    button.appendChild(mark);
  }
  return button;
}

function syncFilterPanel() {
  if (filterPanel) filterPanel.hidden = !filtersOpen;
  if (filterToggle) {
    filterToggle.setAttribute('aria-expanded', filtersOpen ? 'true' : 'false');
    filterToggle.classList.toggle('is-on', filtersOpen);
    var n = (platformFilter ? 1 : 0) + (categoryFilter ? 1 : 0) + (tagFilter ? 1 : 0);
    filterToggle.textContent = n ? ('篩選 ' + n) : '篩選';
  }
}

function renderActiveFilters() {
  if (!activeFilters) return;
  activeFilters.replaceChildren();
  function addClearChip(label, clear) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'chip is-on';
    button.textContent = label + ' ×';
    button.addEventListener('click', function () {
      clear();
      visibleLimit = PAGE_SIZE;
      renderFilterChips();
      renderResults();
    });
    activeFilters.appendChild(button);
  }
  if (platformFilter) addClearChip(PLATFORM_LABEL[platformFilter] || platformFilter, function () { platformFilter = ''; });
  if (categoryFilter) addClearChip(categoryFilter === '__none__' ? '未分類' : categoryFilter, function () { categoryFilter = ''; });
  if (tagFilter) addClearChip('標籤：' + tagFilter, function () { tagFilter = ''; });
  activeFilters.hidden = !(platformFilter || categoryFilter || tagFilter);
  syncFilterPanel();
}

function renderFilterChips() {
  platformFilters.replaceChildren();
  platformFilters.appendChild(makeChip('全部', null, platformFilter === '', ''));
  PLATFORMS.forEach(function (platform) {
    var count = 0;
    items.forEach(function (item) { if (item.platform === platform) count += 1; });
    if (count === 0 && platformFilter !== platform) return;
    platformFilters.appendChild(makeChip(PLATFORM_LABEL[platform], count, platformFilter === platform, platform));
  });

  var names = [];
  var seen = {};
  function addName(name) {
    if (!name || seen[name]) return;
    seen[name] = true;
    names.push(name);
  }
  orderedCategoryRows('').forEach(function (row) { addName(row.name); });
  items.forEach(function (item) {
    categoryNames(item).forEach(addName);
  });
  var uncategorized = 0;
  items.forEach(function (item) {
    if (!categoryNames(item).length) uncategorized += 1;
  });
  categoryFilters.replaceChildren();
  categoryFilters.appendChild(makeChip('全部', items.length, categoryFilter === '', ''));
  names.forEach(function (name) {
    var count = 0;
    items.forEach(function (item) {
      if (itemHasCategory(item, name)) count += 1;
    });
    categoryFilters.appendChild(makeChip(name, count, categoryFilter === name, name, colorFor(name)));
  });
  categoryFilters.appendChild(makeChip('未分類', uncategorized, categoryFilter === '__none__', '__none__'));
}

function renderActiveTag() {
  renderActiveFilters();
}

function setListLoading(on) {
  listStatus.textContent = on ? '讀取中…' : '';
  listStatus.hidden = !on;
}

function revealNewItem(id) {
  pendingRevealId = id;
  filtersOpen = false;
  syncFilterPanel();
  scrollToItem(id);
}

function scrollToItem(id) {
  if (!id || !cards) return;
  var card = cards.querySelector('.card[data-id="' + String(id).replace(/"/g, '') + '"]');
  if (!card) return;
  var sticky = document.querySelector('.search-sticky');
  var offset = sticky ? sticky.getBoundingClientRect().height + 8 : 8;
  var top = card.getBoundingClientRect().top + window.scrollY - offset;
  window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  pendingRevealId = null;
}

function renderResults() {
  var matched = filteredItems();
  updateBulkToolbar(matched);
  renderActiveFilters();
  applyViewMode();
  closeCardMenu();
  var shown = Math.min(visibleLimit, matched.length);
  cards.replaceChildren();
  for (var i = 0; i < shown; i++) cards.appendChild(renderCard(matched[i]));
  if (pendingRevealId) {
    var revealId = pendingRevealId;
    setTimeout(function () { scrollToItem(revealId); }, 50);
  }
  renderActiveTag();

  var filtering = filtersActive();
  if (!items.length) {
    listTools.hidden = true;
    resultCount.textContent = '';
    empty.hidden = false;
    emptyText.textContent = '還沒有珍藏。';
    emptyAdd.hidden = false;
    clearFiltersBtn.hidden = true;
    showMoreBtn.hidden = true;
    return;
  }

  listTools.hidden = false;
  resultCount.textContent = filtering ? (matched.length + ' / ' + items.length + ' 則') : (items.length + ' 則');
  if (!matched.length) {
    empty.hidden = false;
    emptyText.textContent = '沒有符合的珍藏。';
    emptyAdd.hidden = true;
    clearFiltersBtn.hidden = false;
  } else {
    empty.hidden = true;
  }
  if (shown < matched.length) {
    showMoreBtn.hidden = false;
    showMoreBtn.textContent = '顯示更多（還有 ' + (matched.length - shown) + ' 則）';
  } else {
    showMoreBtn.hidden = true;
  }
}

function updateBulkToolbar(matched) {
  bulkToolbar.hidden = !selectionMode;
  bulkSelectToggle.hidden = selectionMode;
  if (!selectionMode) return;
  var selectedMatched = 0;
  (matched || filteredItems()).forEach(function (item) {
    if (selectedIds.indexOf(item.id) !== -1) selectedMatched += 1;
  });
  bulkSelectedCount.textContent = bulkRunning ? ('處理中 ' + bulkProgress + ' / ' + bulkTotal + '…') : ('已選 ' + selectedIds.length + ' 則');
  bulkSelectAll.textContent = (matched || filteredItems()).length > 0 && selectedMatched === (matched || filteredItems()).length
    ? '取消全選（' + ((matched || filteredItems()).length) + '）'
    : '全選（' + ((matched || filteredItems()).length) + '）';
  [bulkSelectAll, bulkCategoryBtn, bulkTagsBtn, bulkDeleteBtn, bulkCancelBtn].forEach(function (button) {
    button.disabled = bulkRunning || (button !== bulkSelectAll && button !== bulkCancelBtn && selectedIds.length === 0);
  });
}

function enterSelectionMode(id) {
  if (!selectionMode) {
    selectionMode = true;
    selectedIds = [];
    document.body.classList.add('is-bulk-selecting');
  }
  if (id != null && selectedIds.indexOf(id) === -1) selectedIds.push(id);
  renderResults();
}

function toggleSelectedItem(id) {
  var index = selectedIds.indexOf(id);
  if (index === -1) selectedIds.push(id);
  else selectedIds.splice(index, 1);
  renderResults();
  if (!selectionMode || !cards) return;
  var list = cards.querySelectorAll('.card');
  for (var i = 0; i < list.length; i++) {
    if (list[i].getAttribute('data-id') === String(id)) {
      list[i].focus();
      break;
    }
  }
}

function leaveSelectionMode() {
  selectionMode = false;
  selectedIds = [];
  bulkRunning = false;
  document.body.classList.remove('is-bulk-selecting');
  renderResults();
}

var bulkProgress = 0;
var bulkTotal = 0;

function openBulkPanel(kind) {
  bulkPanelTitle.textContent = kind === 'category' ? '批次分類' : '批次加標籤';
  bulkCategoryContent.hidden = kind !== 'category';
  bulkTagContent.hidden = kind !== 'tags';
  bulkPanelError.hidden = true;
  bulkPanelError.textContent = '';
  if (kind === 'category') {
    bulkCategoryOptions.replaceChildren();
    orderedCategoryRows('').forEach(function (row) {
      var label = document.createElement('label');
      label.className = 'bulk-category-option';
      var input = document.createElement('input');
      input.type = 'checkbox';
      input.value = row.name;
      input.checked = false;
      var name = document.createElement('span');
      name.textContent = new Array(row.depth + 1).join('　') + row.name;
      label.append(input, name);
      bulkCategoryOptions.appendChild(label);
    });
    var addMode = document.querySelector('input[name="bulk-category-mode"][value="add"]');
    if (addMode) addMode.checked = true;
  } else {
    bulkTagInput.value = '';
  }
  bulkApplyBtn.dataset.kind = kind;
  openDialog(bulkPanel);
  if (kind === 'tags') bulkTagInput.focus();
}

function applyBatchUpdate(id, payload) {
  var request = Object.assign({ id: id }, payload);
  var sent = String(id).startsWith('local-') ? Promise.reject({ code: 'network' }) : callApi('update', request);
  return sent.then(function (result) {
    for (var i = 0; i < items.length; i++) {
      if (items[i].id !== id) continue;
      items[i] = Object.assign({}, items[i], (result && result.item) || payload, { _search: '' });
      searchText(items[i]);
      break;
    }
    saveItemsCache();
    return true;
  }).catch(function (err) {
    if (!err || err.code !== 'network') return false;
    enqueuePendingOp('update', id, payload);
    for (var i = 0; i < items.length; i++) {
      if (items[i].id === id) {
        items[i] = Object.assign({}, items[i], payload, { _pending: true, _search: '' });
        searchText(items[i]);
        break;
      }
    }
    saveItemsCache();
    renderPendingBanner();
    scheduleFlush();
    return true;
  });
}

function applyBatchDelete(id) {
  var request = String(id).startsWith('local-') ? Promise.reject({ code: 'network' }) : callApi('delete', { id: id });
  return request.then(function () {
    items = items.filter(function (item) { return item.id !== id; });
    saveItemsCache();
    renderResults();
    return true;
  }).catch(function (err) {
    if (!err || err.code !== 'network') return false;
    applyLocalDelete(id);
    return true;
  });
}

function runBulkAction(action, value) {
  var ids = selectedIds.slice();
  if (action === 'delete') hideConfirm();
  closeDialog(bulkPanel);
  bulkRunning = true;
  bulkProgress = 0;
  bulkTotal = ids.length;
  bulkApplyBtn.disabled = true;
  document.getElementById('bulk-panel-close').disabled = true;
  var failures = 0;
  updateBulkToolbar();
  renderResults();
  function step(index) {
    if (index >= ids.length) return Promise.resolve();
    var id = ids[index];
    var item = items.filter(function (entry) { return entry.id === id; })[0];
    var task = Promise.resolve(true);
    if (item && action === 'category') {
      var oldNames = categoryNames(item);
      var newNames = value.mode === 'replace' ? value.names.slice() : oldNames.concat(value.names);
      newNames = categoryNames({ category: newNames });
      var newCategory = newNames.join('; ');
      if (newCategory !== oldNames.join('; ')) task = applyBatchUpdate(id, { category: newCategory });
    } else if (item && action === 'tags') {
      var oldTags = tagsOf(item).map(function (tag) { return String(tag).trim(); }).filter(Boolean);
      var newTags = oldTags.slice();
      value.forEach(function (tag) { if (newTags.indexOf(tag) === -1) newTags.push(tag); });
      if (newTags.join('\n') !== oldTags.join('\n')) task = applyBatchUpdate(id, { tags: newTags });
    } else if (item && action === 'delete') {
      task = applyBatchDelete(id);
    }
    return task.then(function (ok) {
      if (!ok) failures += 1;
      bulkProgress = index + 1;
      updateBulkToolbar();
      renderResults();
      return step(index + 1);
    }).catch(function () {
      failures += 1;
      bulkProgress = index + 1;
      updateBulkToolbar();
      renderResults();
      return step(index + 1);
    });
  }
  return step(0).then(function () {
    closeDialog(bulkPanel);
    bulkApplyBtn.disabled = false;
    document.getElementById('bulk-panel-close').disabled = false;
    leaveSelectionMode();
    return refreshItems().catch(function () { return items; }).then(function () {
      renderFilterChips();
      renderResults();
      renderPendingBanner();
      banner.hidden = false;
      banner.className = failures ? 'banner' : 'banner ok';
      bannerText.textContent = '完成 ' + (ids.length - failures) + ' 則，' + failures + ' 則失敗';
      bannerEdit.hidden = true;
    });
  });
}

var listRequestSeq = 0;

function refreshItems() {
  var seq = ++listRequestSeq;
  return callApi('list').then(function (data) {
    // An older list request that finishes late must not overwrite a newer one.
    if (seq !== listRequestSeq) return items;
    var serverItems = (Array.isArray(data.items) ? data.items : []).map(function (item) {
      item._search = '';
      searchText(item);
      return item;
    });
    items = applyPendingOpsToItems(serverItems).map(function (item) {
      if (!item._search) { item._search = ''; searchText(item); }
      return item;
    });
    itemsLoaded = true;
    saveItemsCache();
    return items;
  });
}

function applyLocalDelete(id) {
  enqueuePendingOp('delete', id, {});
  items = items.filter(function (item) { return item.id !== id; });
  itemsLoaded = true;
  saveItemsCache();
  renderPendingBanner();
  renderResults();
  scheduleFlush();
}

function showList() {
  var token = ++renderToken;
  setView('list');
  clearBanner();
  sortSelect.value = sortMode;
  if (!itemsLoaded) {
    setListLoading(true);
    listTools.hidden = true;
    empty.hidden = true;
    showMoreBtn.hidden = true;
    cards.replaceChildren();
  } else {
    setListLoading(false);
    renderFilterChips();
    renderResults();
    renderPendingBanner();
    restoreMainScroll('list');
  }
  Promise.all([
    refreshItems(),
    refreshCategories().catch(function () { return categories; }),
  ]).then(function () {
    if (token !== renderToken) return;
    setListLoading(false);
    renderFilterChips();
    renderResults();
    renderPendingBanner();
    restoreMainScroll('list');
  }).catch(function (err) {
    if (token !== renderToken) return;
    setListLoading(false);
    renderPendingBanner();
    if (!(err && err.code === 'network' && itemsLoaded)) {
      console.error(err && (err.stack || err.message || err));
      showBanner(err);
    }
  });
}

function clearItemForm() {
  itemForm.reset();
  itemUrl.value = '';
  itemTitle.value = '';
  itemSummary.value = '';
  itemNote.value = '';
  itemCategory.value = '';
  var categorySearch = document.getElementById('category-search');
  if (categorySearch) categorySearch.value = '';
  itemTags.value = '';
  var tagSearch = document.getElementById('tag-search');
  if (tagSearch) tagSearch.value = '';
  var newTagRow = document.getElementById('new-tag-row');
  if (newTagRow) newTagRow.hidden = true;
  renderCategoryPicker();
  renderTagPicker();
  previewStatus.hidden = true;
  previewStatus.textContent = '';
  clearFormMessage();
  useFormMeta = false;
  categoryTouched = false;
  editingId = null;
}

function fillItemForm(item) {
  itemUrl.value = item.url || '';
  itemTitle.value = item.title || '';
  itemSummary.value = item.summary || '';
  itemNote.value = item.note || '';
  writeCategoryField(categoryNames(item));
  itemTags.value = Array.isArray(item.tags) ? item.tags.join(', ') : '';
  var tagSearch = document.getElementById('tag-search');
  if (tagSearch) tagSearch.value = '';
  renderCategoryPicker();
  renderTagPicker();
  previewStatus.hidden = true;
  clearFormMessage();
  useFormMeta = true;
}

var extraTags = [];

// 新增表單：使用者自己動過分類，就不再自動幫他猜。
var categoryTouched = false;

function guessFormCategory(title, summary) {
  var names = categories.map(function (cat) { return cat.name; });
  return Mnemosyne.guessCategory(items, String(title || '') + ' ' + String(summary || ''), names);
}

function knownTags() {
  var seen = {};
  var names = [];
  function add(name) {
    name = String(name || '').trim();
    if (!name || seen[name]) return;
    seen[name] = true;
    names.push(name);
  }
  items.forEach(function (item) { tagsOf(item).forEach(add); });
  extraTags.forEach(add);
  parseTags(itemTags.value).forEach(add);
  names.sort(function (a, b) { return a.localeCompare(b, 'zh-Hant'); });
  return names;
}

function renderTagPicker() {
  var list = document.getElementById('tag-list');
  var empty = document.getElementById('tag-empty');
  var search = document.getElementById('tag-search');
  if (!list || !itemTags) return;
  var selected = {};
  parseTags(itemTags.value).forEach(function (name) { selected[name] = true; });
  var query = search ? search.value.trim().toLowerCase() : '';
  var all = knownTags();
  list.replaceChildren();
  all.forEach(function (name) {
    if (query && name.toLowerCase().indexOf(query) === -1) return;
    var line = document.createElement('label');
    line.className = 'cat-row' + (selected[name] ? ' is-on' : '');
    var box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = Boolean(selected[name]);
    box.addEventListener('change', function () {
      var next = parseTags(itemTags.value);
      var index = next.indexOf(name);
      if (box.checked && index === -1) next.push(name);
      if (!box.checked && index !== -1) next.splice(index, 1);
      itemTags.value = next.join(', ');
      renderTagPicker();
    });
    var label = document.createElement('span');
    label.textContent = name;
    line.append(box, label);
    list.appendChild(line);
  });
  if (empty) empty.hidden = all.length > 0;
}

function addExtraTag() {
  var input = document.getElementById('new-tag-name');
  var row = document.getElementById('new-tag-row');
  if (!input) return;
  var name = input.value.trim();
  if (!name) {
    input.focus();
    return;
  }
  if (extraTags.indexOf(name) === -1) extraTags.push(name);
  var next = parseTags(itemTags.value);
  if (next.indexOf(name) === -1) next.push(name);
  itemTags.value = next.join(', ');
  input.value = '';
  if (row) row.hidden = true;
  renderTagPicker();
}

function readFields() {
  return {
    url: itemUrl.value.trim(),
    title: itemTitle.value.trim(),
    summary: itemSummary.value.trim(),
    note: itemNote.value.trim(),
    category: itemCategory.value.trim(),
    tags: parseTags(itemTags.value),
  };
}

function showForm(id) {
  var token = ++renderToken;
  setView('form');
  clearBanner();
  clearItemForm();
  var filled = false;
  function fillFor(found) {
    fillItemForm(found);
    formHeading.textContent = '編輯珍藏';
    saveBtn.textContent = '儲存';
    formDelete.hidden = false;
    editingId = id;
    filled = true;
  }
  if (id) {
    formHeading.textContent = '編輯珍藏';
    formDelete.hidden = true;
    for (var j = 0; j < items.length; j++) {
      if (items[j].id === id) fillFor(items[j]);
    }
  } else {
    formHeading.textContent = '新增珍藏';
    saveBtn.textContent = '儲存';
    formDelete.hidden = true;
    editingId = null;
  }
  var load = refreshCategories().catch(function () { return categories; }).then(function () {
    return itemsLoaded ? items : refreshItems().catch(function () { return items; });
  });
  load.then(function () {
    if (token !== renderToken) return;
    renderCategoryPicker();
    if (!id) {
      clearItemForm();
      formHeading.textContent = '新增珍藏';
      saveBtn.textContent = '儲存';
      formDelete.hidden = true;
      editingId = null;
      applySharedDraft();
      return;
    }
    var item = null;
    for (var i = 0; i < items.length; i++) {
      if (items[i].id === id) item = items[i];
    }
    if (!item) {
      showBanner({ code: 'not_found' });
      location.hash = '#/';
      return;
    }
    if (!filled) fillFor(item);
  });
}

function categoryUsageCount(catName) {
  var count = 0;
  for (var i = 0; i < items.length; i++) {
    var names = categoryNames(items[i]);
    if (names.indexOf(catName) !== -1) count += 1;
  }
  return count;
}

function tagUsageCount(tagName) {
  var count = 0;
  for (var i = 0; i < items.length; i++) {
    var tags = tagsOf(items[i]);
    if (tags.indexOf(tagName) !== -1) count += 1;
  }
  return count;
}

function showManage() {
  setView('manage');
  clearBanner();
  if (manageAiStatus) { manageAiStatus.hidden = true; manageAiStatus.textContent = ''; }
  if (!itemsLoaded) {
    Promise.all([
      refreshItems(),
      refreshCategories().catch(function () { return categories; }),
    ]).then(function () {
      renderManageView();
    }).catch(function (err) {
      showBanner(err);
    });
  } else {
    renderManageView();
  }
}

function renderManageView() {
  renderManageCategoryList();
  renderManageTagList();
  renderManageDupList();
  renderManageAiCount();
}

function uncategorizedCount() {
  var n = 0;
  for (var i = 0; i < items.length; i++) {
    if (!categoryNames(items[i]).length) n += 1;
  }
  return n;
}

function renderManageAiCount() {
  if (!manageAiCount) return;
  var n = uncategorizedCount();
  manageAiCount.textContent = n ? '目前有 ' + n + ' 則還沒分類。' : '目前每一則都有分類。';
}

function aiResultMessage(data) {
  var classified = Number(data.classified) || 0;
  var unsure = Number(data.unsure) || 0;
  var parts = [];
  if (classified) parts.push('分好了 ' + classified + ' 則。');
  else if (!unsure && !data.stopped) parts.push('目前沒有需要分類的收藏。');
  if (unsure) parts.push((classified ? '另有 ' : '有 ') + unsure + ' 則看不出來，先留空。');
  if (data.stopped === 'rate_limit') parts.push('AI 今天的免費額度用完了，晚點再試。');
  else if (data.stopped) parts.push('AI 暫時沒有回應，晚點再試。');
  return parts.join('');
}

function onAiCategorize() {
  if (!manageAiRun || manageAiRun.disabled) return;
  manageAiRun.disabled = true;
  manageAiStatus.hidden = false;
  manageAiStatus.textContent = 'AI 分類中，可能要十幾秒…';
  callApi('autoCategorize').then(function (data) {
    manageAiStatus.textContent = aiResultMessage(data);
    return refreshItems().catch(function () {});
  }).then(function () {
    renderManageView();
  }).catch(function (err) {
    manageAiStatus.textContent = categoryTagErrorMessage(err);
  }).then(function () {
    manageAiRun.disabled = false;
  });
}

function renderManageDupList() {
  if (!manageDupList) return;
  manageDupList.replaceChildren();
  var groups = Mnemosyne.groupDuplicateItems(items);
  if (!groups.length) {
    var emptyEl = document.createElement('p');
    emptyEl.className = 'manage-empty';
    emptyEl.textContent = '沒有重複的收藏';
    manageDupList.appendChild(emptyEl);
    return;
  }
  if (manageDupsBox && !manageDupsBox.open) manageDupsBox.open = true;
  groups.forEach(function (group, groupIndex) {
    var sorted = group.slice().sort(function (a, b) {
      var left = a.createdAt || '';
      var right = b.createdAt || '';
      if (left === right) return 0;
      if (!left) return 1;
      if (!right) return -1;
      return left < right ? -1 : 1;
    });
    var box = document.createElement('div');
    box.className = 'dup-group';
    box.dataset.group = String(groupIndex);

    var heading = document.createElement('h4');
    heading.className = 'dup-group-title';
    heading.textContent = '這 ' + sorted.length + ' 則是同一個網址';
    box.appendChild(heading);

    sorted.forEach(function (item, index) {
      var row = document.createElement('label');
      row.className = 'dup-item';
      var radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'dup-keep-' + groupIndex;
      radio.value = item.id;
      radio.checked = index === 0;
      var body = document.createElement('div');
      body.className = 'dup-item-body';
      var title = document.createElement('div');
      title.className = 'dup-item-title';
      title.textContent = item.title || item.url || '沒有標題';
      var meta = document.createElement('div');
      meta.className = 'dup-item-meta';
      meta.textContent = itemCategoryLabel(item) + ' · ' + formatItemDate(item.createdAt);
      body.appendChild(title);
      body.appendChild(meta);
      if (item.url) {
        var urlEl = document.createElement('div');
        urlEl.className = 'dup-item-url';
        urlEl.textContent = item.url;
        body.appendChild(urlEl);
      }
      if (item.note) {
        var note = document.createElement('div');
        note.className = 'dup-item-note';
        note.textContent = item.note;
        body.appendChild(note);
      }
      row.appendChild(radio);
      row.appendChild(body);
      box.appendChild(row);
    });

    var actions = document.createElement('div');
    actions.className = 'dup-actions';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ghost';
    btn.textContent = '刪掉其他則';
    btn.addEventListener('click', function () {
      var selected = box.querySelector('input[type="radio"]:checked');
      var keepId = selected ? selected.value : sorted[0].id;
      var keep = sorted.filter(function (item) { return item.id === keepId; })[0] || sorted[0];
      var removeIds = sorted.filter(function (item) { return item.id !== keep.id; }).map(function (item) { return item.id; });
      if (!removeIds.length) return;
      openConfirmAction(
        '確定要刪掉其他 ' + removeIds.length + ' 則嗎？會留下「' + (keep.title || '這則珍藏') + '」。',
        '刪除後不會留在清單裡。',
        function () {
          removeIds.forEach(function (id) { applyLocalDelete(id); });
          return flushPendingOps().then(function () {
            renderManageView();
          });
        }
      );
    });
    actions.appendChild(btn);
    box.appendChild(actions);
    manageDupList.appendChild(box);
  });
}

function renderManageCategoryList() {
  if (!manageCategoryList) return;
  manageCategoryList.replaceChildren();
  var rows = orderedCategoryRows('');
  if (rows.length === 0) {
    var emptyEl = document.createElement('div');
    emptyEl.className = 'manage-empty';
    emptyEl.textContent = '目前沒有任何分類。';
    manageCategoryList.appendChild(emptyEl);
    return;
  }
  rows.forEach(function (row) {
    var itemEl = document.createElement('div');
    itemEl.className = 'manage-item';
    if (row.depth) {
      itemEl.style.paddingLeft = (row.depth * 22 + 8) + 'px';
    }

    var infoEl = document.createElement('div');
    infoEl.className = 'manage-info';

    var dotEl = document.createElement('span');
    dotEl.className = 'dot';
    dotEl.style.background = row.color || '#90a4ae';

    var nameEl = document.createElement('span');
    nameEl.className = 'manage-name';
    nameEl.textContent = row.name;

    var count = categoryUsageCount(row.name);
    var countEl = document.createElement('span');
    countEl.className = 'manage-count';
    countEl.textContent = count + ' 筆珍藏';

    infoEl.append(dotEl, nameEl, countEl);

    var actionsEl = document.createElement('div');
    actionsEl.className = 'manage-actions';

    var editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'ghost';
    editBtn.textContent = '編輯';
    var rawCat = null;
    for (var i = 0; i < categories.length; i++) {
      if (categories[i].name === row.name) {
        rawCat = categories[i];
        break;
      }
    }
    editBtn.addEventListener('click', function () {
      openCategoryDialog(rawCat || { name: row.name, color: row.color, parent: '' });
    });

    var delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'danger';
    delBtn.textContent = '刪除';
    delBtn.addEventListener('click', function () {
      var currentCount = categoryUsageCount(row.name);
      openConfirmAction(
        '要刪除分類「' + row.name + '」嗎？',
        '會從 ' + currentCount + ' 筆珍藏移除這個分類，珍藏本身不會刪掉。',
        function () {
          return callApi('deleteCategory', { name: row.name }).then(function () {
            return Promise.all([refreshItems(), refreshCategories()]);
          }).then(function () {
            renderManageView();
            renderCategoryPicker();
            renderFilterChips();
          });
        }
      );
    });

    actionsEl.append(editBtn, delBtn);
    itemEl.append(infoEl, actionsEl);
    manageCategoryList.appendChild(itemEl);
  });
}

function renderManageTagList() {
  if (!manageTagList) return;
  manageTagList.replaceChildren();
  var q = manageTagSearch ? manageTagSearch.value.trim().toLowerCase() : '';
  var allTags = knownTags();
  if (q) {
    allTags = allTags.filter(function (t) { return t.toLowerCase().indexOf(q) !== -1; });
  }
  if (allTags.length === 0) {
    var emptyEl = document.createElement('div');
    emptyEl.className = 'manage-empty';
    emptyEl.textContent = q ? '找不到符合的標籤。' : '目前沒有任何標籤。';
    manageTagList.appendChild(emptyEl);
    return;
  }
  allTags.forEach(function (tag) {
    var itemEl = document.createElement('div');
    itemEl.className = 'manage-item';

    var infoEl = document.createElement('div');
    infoEl.className = 'manage-info';

    var nameEl = document.createElement('span');
    nameEl.className = 'manage-name';
    nameEl.textContent = '#' + tag;

    var count = tagUsageCount(tag);
    var countEl = document.createElement('span');
    countEl.className = 'manage-count';
    countEl.textContent = count + ' 筆珍藏';

    infoEl.append(nameEl, countEl);

    var actionsEl = document.createElement('div');
    actionsEl.className = 'manage-actions';

    var editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'ghost';
    editBtn.textContent = '改名';
    editBtn.addEventListener('click', function () {
      openTagRenameDialog(tag);
    });

    var delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'danger';
    delBtn.textContent = '刪除';
    delBtn.addEventListener('click', function () {
      var currentCount = tagUsageCount(tag);
      openConfirmAction(
        '要刪除標籤「' + tag + '」嗎？',
        '會從 ' + currentCount + ' 筆珍藏移除這個標籤。',
        function () {
          return callApi('deleteTag', { name: tag }).then(function () {
            var idx = extraTags.indexOf(tag);
            if (idx !== -1) extraTags.splice(idx, 1);
            return Promise.all([refreshItems(), refreshCategories()]);
          }).then(function () {
            renderManageTagList();
            renderTagPicker();
          });
        }
      );
    });

    actionsEl.append(editBtn, delBtn);
    itemEl.append(infoEl, actionsEl);
    manageTagList.appendChild(itemEl);
  });
}

function openTagRenameDialog(tag) {
  renamingTag = tag;
  if (editTagName) editTagName.value = tag;
  if (tagDialogMessage) {
    tagDialogMessage.hidden = true;
    tagDialogMessage.textContent = '';
  }
  openDialog(tagDialog);
  if (editTagName) editTagName.focus();
}

function showSettings() {
  ++renderToken;
  setView('settings');
  clearBanner();
  settingsMessage.hidden = true;
  secretKeyInput.value = localStorage.getItem(STORAGE_KEY) || '';
  secretKeyInput.type = 'password';
  toggleKey.textContent = '顯示金鑰';
  clearSettingsBtn.hidden = !hasSettings();
  if (pendingShare()) {
    settingsMessage.hidden = false;
    settingsMessage.className = 'banner ok';
    settingsMessage.textContent = '貼上金鑰後，會打開這次分享的新增頁。';
  }
  syncThemeControls();
}

var THEME_KEY = 'mnemosyne.theme';

function themeChoice() {
  var saved = localStorage.getItem(THEME_KEY);
  if (saved === 'dark' || saved === 'light' || saved === 'system') return saved;
  return 'system';
}

function themeIsDark(choice) {
  if (choice === 'dark') return true;
  if (choice === 'light') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function applyTheme(choice) {
  var dark = themeIsDark(choice);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#141210' : '#0f6e6b');
  var scheme = document.querySelector('meta[name="color-scheme"]');
  if (scheme) scheme.setAttribute('content', choice === 'system' ? 'light dark' : (dark ? 'dark' : 'light'));
}

function syncThemeControls() {
  var choice = themeChoice();
  var radios = document.querySelectorAll('input[name="theme"]');
  for (var i = 0; i < radios.length; i++) radios[i].checked = radios[i].value === choice;
}

function renderRoute() {
  hideConfirm();
  if (!hasSettings() && location.hash !== '#/settings') {
    location.hash = '#/settings';
    return;
  }
  var hash = location.hash || '#/';
  if (hash !== '#/' && selectionMode) leaveSelectionMode();
  if (hash === '#/settings') showSettings();
  else if (hash === '#/manage') showManage();
  else if (hash === '#/ledger') showLedger();
  else if (hash === '#/add') showForm(null);
  else if (hash.indexOf('#/edit/') === 0) showForm(decodeURIComponent(hash.slice('#/edit/'.length)));
  else showList();
}

function openConfirm(item) {
  confirmAction = null;
  confirmRequiresNetwork = false;
  pendingDelete = item;
  confirmText.textContent = '要刪除「' + (item.title || '這則珍藏') + '」嗎？';
  var hintEl = confirmBox.querySelector('.hint');
  if (hintEl) hintEl.textContent = '刪除後不會留在清單裡。';
  openDialog(confirmBox);
  confirmCancelBtn.focus();
}

function onPreview() {
  var url = itemUrl.value.trim();
  previewStatus.hidden = false;
  if (!isHttpUrl(url)) {
    previewStatus.textContent = errorMessage({ code: 'invalid_url' });
    return;
  }
  previewBtn.disabled = true;
  previewStatus.textContent = '讀取中…';
  callApi('preview', { url: url }).then(function (data) {
    var preview = data.preview || {};
    itemTitle.value = preview.title || '';
    itemSummary.value = preview.summary || '';
    useFormMeta = true;
    var platform = PLATFORM_LABEL[preview.platform] || PLATFORM_LABEL.web;
    var guessed = '';
    if (!editingId && !categoryTouched && !itemCategory.value.trim()) {
      guessed = guessFormCategory(preview.title, preview.summary);
      if (guessed) {
        writeCategoryField([guessed]);
        renderCategoryPicker();
      }
    }
    if (preview.fetched && (preview.title || preview.summary)) {
      previewStatus.textContent = '已填入標題與摘要，可以修改。平台：' + platform + '。' +
        (guessed ? '已先幫你選了「' + guessed + '」，不對可以改。' : '');
    } else {
      previewStatus.textContent = '讀不到標題與摘要，可以自己填。平台：' + platform + '。';
    }
  }).catch(function (err) {
    previewStatus.textContent = errorMessage(err);
  }).then(function () {
    previewBtn.disabled = false;
  });
}

function onSaveItem(event) {
  event.preventDefault();
  var fields = readFields();
  if (!isHttpUrl(fields.url)) {
    showFormMessage(errorMessage({ code: 'invalid_url' }), false);
    return;
  }
  saveBtn.disabled = true;
  var done = function () {
    saveBtn.disabled = false;
  };
  if (editingId && String(editingId).startsWith('local-')) {
    var localFields = { url: fields.url, title: fields.title, summary: fields.summary, note: fields.note, category: fields.category, tags: fields.tags };
    if (pendingOps.some(function (op) { return op.id === editingId; })) {
      enqueuePendingOp('update', editingId, localFields);
      items = items.map(function (item) {
        if (item.id !== editingId) return item;
        var next = Object.assign({}, item, localFields, { _pending: true, _search: '' });
        searchText(next);
        return next;
      });
      saveItemsCache();
    }
    done();
    location.hash = '#/';
    return;
  }
  if (editingId) {
    callApi('update', {
      id: editingId,
      url: fields.url,
      title: fields.title,
      summary: fields.summary,
      note: fields.note,
      category: fields.category,
      tags: fields.tags,
    }).then(function (result) {
      var saved = result && result.item;
      for (var i = 0; i < items.length; i++) {
        if (saved && items[i].id === saved.id) {
          saved._search = '';
          searchText(saved);
          items[i] = saved;
        }
      }
      location.hash = '#/';
    }).catch(function (err) {
      if (err && err.code === 'network') {
        var updatePayload = {
          url: fields.url,
          title: fields.title,
          summary: fields.summary,
          note: fields.note,
          category: fields.category,
          tags: fields.tags,
        };
        enqueuePendingOp('update', editingId, updatePayload);
        for (var k = 0; k < items.length; k++) {
          if (items[k].id === editingId) {
            items[k] = Object.assign({}, items[k], updatePayload, { _pending: true, _search: '' });
            searchText(items[k]);
            break;
          }
        }
        saveItemsCache();
        renderPendingBanner();
        scheduleFlush();
        location.hash = '#/';
        return;
      }
      showFormMessage(errorMessage(err), false);
    }).then(done);
    return;
  }
  if (findSavedByUrl(fields.url)) {
    showFormMessage('這個連結已經收藏過了，沒有再新增一筆。', true);
    done();
    return;
  }
  var addPayload = {
    url: fields.url,
    title: fields.title,
    summary: fields.summary,
    note: fields.note,
    category: fields.category,
    tags: fields.tags,
    platform: fields.url ? detectPlatformFromUrl(fields.url) : 'web',
  };
  // 沒選分類、也沒自己動過分類：先用字詞猜；猜不出來就請後端抓到標題後再猜。
  if (!addPayload.category && !categoryTouched) {
    var formGuess = guessFormCategory(fields.title, fields.summary);
    if (formGuess) addPayload.category = formGuess;
    else addPayload.guess = true;
  }
  var added = queueLocalAdd(addPayload);
  done();
  location.hash = '#/';
  setTimeout(function () { revealNewItem(added.id); }, 50);
}

function openList() {
  if ((location.hash || '#/') !== '#/') location.hash = '#/';
  else showList();
}

var EXPORT_COLUMNS = ['id', 'url', 'platform', 'title', 'summary', 'note', 'category', 'tags', 'createdAt', 'updatedAt', 'image'];

function exportDate() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function exportCell(item, key) {
  var value = item ? item[key] : '';
  if (key === 'tags') {
    if (Array.isArray(value)) return value.join(', ');
    return value == null ? '' : String(value);
  }
  if (key === 'category' && Array.isArray(value)) return value.join('; ');
  return value == null ? '' : String(value);
}

function csvEscape(value) {
  var text = value == null ? '' : String(value);
  if (/[",\r\n]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
  return text;
}

function buildCsv(list) {
  var lines = [EXPORT_COLUMNS.join(',')];
  (list || []).forEach(function (item) {
    lines.push(EXPORT_COLUMNS.map(function (key) {
      return csvEscape(exportCell(item, key));
    }).join(','));
  });
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

function buildJson(list) {
  var rows = (list || []).map(function (item) {
    var row = {};
    EXPORT_COLUMNS.forEach(function (key) {
      if (key === 'tags') {
        row.tags = Array.isArray(item.tags) ? item.tags.slice() : parseTags(item.tags);
      } else if (key === 'category' && Array.isArray(item.category)) {
        row.category = item.category.slice();
      } else {
        row[key] = item[key] == null ? '' : item[key];
      }
    });
    return row;
  });
  return JSON.stringify(rows, null, 2) + '\n';
}

function downloadText(filename, mime, text) {
  var blob = new Blob([text], { type: mime });
  var link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(function () { URL.revokeObjectURL(link.href); }, 1500);
}

function showExportMessage(text) {
  var message = document.getElementById('export-message');
  if (!message) return;
  message.hidden = false;
  message.textContent = text;
}

function exportItems(kind) {
  if (!itemsLoaded) {
    showExportMessage('請先回到清單讀取珍藏，再匯出。');
    return;
  }
  var date = exportDate();
  if (kind === 'csv') {
    downloadText('mnemosyne-' + date + '.csv', 'text/csv;charset=utf-8', buildCsv(items));
  } else {
    downloadText('mnemosyne-' + date + '.json', 'application/json;charset=utf-8', buildJson(items));
  }
  showExportMessage('已下載 ' + items.length + ' 則。');
}

var CATEGORY_SWATCHES = [
  '#e74c3c', '#e67e22', '#f1c40f', '#7cb342',
  '#2e7d32', '#00897b', '#3d8195', '#5dade2',
  '#2980b9', '#8e44ad', '#d81b60', '#f48fb1',
  '#90a4ae', '#b0bec5', '#37474f', '#1c1c1c',
];
var categoryDialog = document.getElementById('category-dialog');
var categoryForm = document.getElementById('category-form');
var newCatName = document.getElementById('new-cat-name');
var newCatParent = document.getElementById('new-cat-parent');
var newCatHex = document.getElementById('new-cat-hex');
var catPreview = document.getElementById('cat-preview');
var categoryDialogMessage = document.getElementById('category-dialog-message');

function updateCategoryPreview() {
  var name = newCatName.value.trim();
  var color = /^#[0-9a-fA-F]{6}$/.test(newCatHex.value.trim()) ? newCatHex.value.trim() : '#3d8195';
  catPreview.textContent = name || '例如：科技、設計...';
  catPreview.style.background = color;
  catPreview.style.color = chipTextColor(color);
  var swatches = document.getElementById('swatches');
  Array.prototype.forEach.call(swatches.children, function (button) {
    button.className = 'swatch' + (button.getAttribute('data-color') === color.toLowerCase() ? ' is-on' : '');
  });
}

function renderSwatches() {
  var box = document.getElementById('swatches');
  box.replaceChildren();
  CATEGORY_SWATCHES.forEach(function (color) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'swatch';
    button.style.background = color;
    button.setAttribute('data-color', color);
    button.setAttribute('aria-label', color);
    button.addEventListener('click', function () {
      newCatHex.value = color;
      updateCategoryPreview();
    });
    box.appendChild(button);
  });
  updateCategoryPreview();
}

function openCategoryDialog(cat) {
  editingCategory = cat || null;
  if (catDialogTitle) catDialogTitle.textContent = cat ? '編輯分類' : '新增分類';
  if (catCreateBtn) catCreateBtn.textContent = cat ? '儲存' : '建立';
  newCatName.value = cat ? cat.name : '';
  newCatHex.value = cat && cat.color ? cat.color : '#3d8195';
  categoryDialogMessage.hidden = true;
  newCatParent.replaceChildren();
  var none = document.createElement('option');
  none.value = '';
  none.textContent = '沒有（最上層）';
  newCatParent.appendChild(none);

  var excluded = {};
  if (cat && cat.name) {
    function findDescendants(root) {
      excluded[root] = true;
      categories.forEach(function (c) {
        if (c.parent === root && !excluded[c.name]) findDescendants(c.name);
      });
    }
    findDescendants(cat.name);
  }

  orderedCategoryRows('').forEach(function (row) {
    if (excluded[row.name]) return;
    var option = document.createElement('option');
    option.value = row.name;
    option.textContent = (row.depth ? '· '.repeat(row.depth) : '') + row.name;
    newCatParent.appendChild(option);
  });
  newCatParent.value = cat && cat.parent ? cat.parent : '';
  renderSwatches();
  openDialog(categoryDialog);
  newCatName.focus();
}

document.getElementById('new-category').addEventListener('click', function () { openCategoryDialog(null); });
document.getElementById('category-search').addEventListener('input', renderCategoryPicker);
document.getElementById('cat-cancel').addEventListener('click', function () {
  closeDialog(categoryDialog);
  editingCategory = null;
});
categoryDialog.addEventListener('close', function () { editingCategory = null; });
categoryDialog.addEventListener('click', function (event) {
  if (event.target === categoryDialog) {
    closeDialog(categoryDialog);
    editingCategory = null;
  }
});
newCatName.addEventListener('input', updateCategoryPreview);
newCatHex.addEventListener('input', updateCategoryPreview);
categoryForm.addEventListener('submit', function (event) {
  event.preventDefault();
  var name = newCatName.value.trim();
  var color = newCatHex.value.trim();
  if (!name) return;
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) {
    categoryDialogMessage.hidden = false;
    categoryDialogMessage.className = 'banner';
    categoryDialogMessage.textContent = '請用 # 開頭的 6 碼顏色。';
    return;
  }
  var parent = newCatParent.value;
  var button = document.getElementById('cat-create');
  button.disabled = true;

  if (editingCategory) {
    var oldName = editingCategory.name;
    var nameChanged = name !== oldName;
    var metaChanged = color.toLowerCase() !== (editingCategory.color || '').toLowerCase() || parent !== (editingCategory.parent || '');

    var step = nameChanged
      ? callApi('renameCategory', { from: oldName, to: name })
      : Promise.resolve();

    step.then(function () {
      if (metaChanged) {
        return callApi('updateCategory', { name: name, color: color, parent: parent });
      }
    }).then(function () {
      return Promise.all([refreshItems(), refreshCategories()]);
    }).then(function () {
      closeDialog(categoryDialog);
      editingCategory = null;
      if (currentView === 'manage') renderManageView();
      renderCategoryPicker();
      renderFilterChips();
    }).catch(function (err) {
      categoryDialogMessage.hidden = false;
      categoryDialogMessage.className = 'banner';
      categoryDialogMessage.textContent = categoryTagErrorMessage(err);
    }).then(function () {
      button.disabled = false;
    });
    return;
  }

  callApi('addCategory', {
    name: name,
    parent: parent,
    color: color,
  }).then(function (data) {
    if (data.category) categories.push(data.category);
    var createdName = data.category ? data.category.name : name;
    if (itemCategory) {
      var nextChosen = categoryNames({ category: itemCategory.value });
      if (nextChosen.indexOf(createdName) === -1) nextChosen.push(createdName);
      writeCategoryField(nextChosen);
    }
    closeDialog(categoryDialog);
    editingCategory = null;
    return Promise.all([refreshItems(), refreshCategories()]);
  }).then(function () {
    if (currentView === 'manage') renderManageView();
    renderCategoryPicker();
    renderFilterChips();
  }).catch(function (err) {
    categoryDialogMessage.hidden = false;
    categoryDialogMessage.className = 'banner';
    categoryDialogMessage.textContent = categoryTagErrorMessage(err);
  }).then(function () {
    button.disabled = false;
  });
});

navBack.addEventListener('click', function () { openList(); });
navAdd.addEventListener('click', function () {
  rememberDialogFocus('#nav-add');
  if (currentView === 'ledger') openExpenseForm(null);
  else location.hash = '#/add';
});
navSettings.addEventListener('click', function () { location.hash = '#/settings'; });
document.getElementById('empty-add').addEventListener('click', function () { rememberDialogFocus('#empty-add'); location.hash = '#/add'; });
clearFiltersBtn.addEventListener('click', function () {
  query = '';
  searchInput.value = '';
  platformFilter = '';
  categoryFilter = '';
  tagFilter = '';
  visibleLimit = PAGE_SIZE;
  renderFilterChips();
  renderResults();
});
searchInput.addEventListener('input', function () {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(function () {
    query = searchInput.value;
    visibleLimit = PAGE_SIZE;
    renderResults();
  }, 120);
});
searchInput.addEventListener('search', function () {
  clearTimeout(searchTimer);
  query = searchInput.value;
  visibleLimit = PAGE_SIZE;
  renderResults();
});
sortSelect.addEventListener('change', function () {
  sortMode = sortSelect.value;
  if (sortMode !== 'newest' && sortMode !== 'oldest' && sortMode !== 'title') sortMode = 'newest';
  localStorage.setItem(STORAGE_SORT, sortMode);
  sortSelect.value = sortMode;
  visibleLimit = PAGE_SIZE;
  renderResults();
});
if (filterToggle) {
  filterToggle.addEventListener('click', function () {
    filtersOpen = !filtersOpen;
    syncFilterPanel();
  });
}
if (viewToggle) {
  viewToggle.addEventListener('click', function () {
    setViewMode(viewMode === 'grid' ? 'list' : 'grid');
  });
}
document.addEventListener('click', function (event) {
  if (!openCardMenu) return;
  if (openCardMenu.contains(event.target)) return;
  if (openCardMenu._toggle && openCardMenu._toggle.contains(event.target)) return;
  closeCardMenu();
});
document.addEventListener('keydown', function (event) {
  if (event.key === 'Escape' && openCardMenu && !document.getElementById('confirm').open) {
    var toggle = openCardMenu._toggle;
    closeCardMenu();
    if (toggle) toggle.focus();
  }
});
bulkSelectToggle.addEventListener('click', function () { enterSelectionMode(); });
bulkCancelBtn.addEventListener('click', leaveSelectionMode);
bulkSelectAll.addEventListener('click', function () {
  var matched = filteredItems();
  var allSelected = matched.length > 0 && matched.every(function (item) { return selectedIds.indexOf(item.id) !== -1; });
  matched.forEach(function (item) {
    var index = selectedIds.indexOf(item.id);
    if (allSelected && index !== -1) selectedIds.splice(index, 1);
    else if (!allSelected && index === -1) selectedIds.push(item.id);
  });
  renderResults();
});
bulkCategoryBtn.addEventListener('click', function () { openBulkPanel('category'); });
bulkTagsBtn.addEventListener('click', function () { openBulkPanel('tags'); });
bulkDeleteBtn.addEventListener('click', function () {
  var count = selectedIds.length;
  openConfirmAction('確定要刪除這 ' + count + ' 則珍藏嗎？', '刪除後不會留在清單裡。', function () {
    return runBulkAction('delete');
  });
});
document.getElementById('bulk-panel-close').addEventListener('click', function () { closeDialog(bulkPanel); });
bulkPanel.addEventListener('click', function (event) {
  if (event.target === bulkPanel) closeDialog(bulkPanel);
});
bulkApplyBtn.addEventListener('click', function () {
  var kind = bulkApplyBtn.dataset.kind;
  var value;
  if (kind === 'category') {
    value = {
      mode: document.querySelector('input[name="bulk-category-mode"]:checked').value,
      names: Array.prototype.map.call(bulkCategoryOptions.querySelectorAll('input:checked'), function (input) { return input.value; }),
    };
  } else {
    value = parseTags(bulkTagInput.value);
    if (!value.length) {
      bulkPanelError.hidden = false;
      bulkPanelError.textContent = '請輸入至少一個標籤。';
      return;
    }
  }
  runBulkAction(kind, value);
});
function onFilterChip(event, current, assign) {
  var button = event.target.closest('button');
  if (!button) return;
  var value = button.getAttribute('data-value') || '';
  assign(value && value === current ? '' : value);
  visibleLimit = PAGE_SIZE;
  renderFilterChips();
  renderResults();
}
platformFilters.addEventListener('click', function (event) {
  onFilterChip(event, platformFilter, function (value) { platformFilter = value; });
});
categoryFilters.addEventListener('click', function (event) {
  onFilterChip(event, categoryFilter, function (value) { categoryFilter = value; });
});
showMoreBtn.addEventListener('click', function () {
  visibleLimit += PAGE_SIZE;
  renderResults();
});
previewBtn.addEventListener('click', onPreview);
if (manageAiRun) manageAiRun.addEventListener('click', onAiCategorize);
if (pasteBtn) {
  pasteBtn.addEventListener('click', function () {
    if (!navigator.clipboard || !navigator.clipboard.readText) {
      itemUrl.focus();
      return;
    }
    navigator.clipboard.readText().then(function (text) {
      if (!text) return;
      var found = firstHttpUrl(text);
      itemUrl.value = found || text.trim();
      if (itemUrl.value) onPreview();
    }).catch(function () {
      itemUrl.focus();
    });
  });
}
itemTitle.addEventListener('input', function () { useFormMeta = true; });
itemSummary.addEventListener('input', function () { useFormMeta = true; });
itemForm.addEventListener('submit', onSaveItem);
formDelete.addEventListener('click', function () {
  var item = null;
  for (var i = 0; i < items.length; i++) {
    if (items[i].id === editingId) item = items[i];
  }
  if (item) openConfirm(item);
});
document.getElementById('form-close').addEventListener('click', closeItemForm);
document.getElementById('form-cancel').addEventListener('click', closeItemForm);
viewForm.addEventListener('click', function (event) {
  if (event.target === viewForm) closeItemForm();
});
viewForm.addEventListener('close', function () {
  if (currentView === 'form') openList();
});
confirmBox.addEventListener('close', resetConfirmState);
if (tagDialog) {
  tagDialog.addEventListener('close', function () { renamingTag = null; });
}
if (bulkPanel) {
  bulkPanel.addEventListener('close', function () {
    if (bulkPanelError) {
      bulkPanelError.hidden = true;
      bulkPanelError.textContent = '';
    }
  });
}
document.getElementById('tag-search').addEventListener('input', renderTagPicker);
document.getElementById('new-tag').addEventListener('click', function () {
  var row = document.getElementById('new-tag-row');
  row.hidden = false;
  document.getElementById('new-tag-name').focus();
});
document.getElementById('new-tag-add').addEventListener('click', addExtraTag);
document.getElementById('new-tag-name').addEventListener('keydown', function (event) {
  if (event.key !== 'Enter') return;
  if (isComposingEnter(event)) return;
  event.preventDefault();
  addExtraTag();
});
document.getElementById('category-search').addEventListener('keydown', function (event) {
  if (event.key !== 'Enter' || isComposingEnter(event)) return;
  event.preventDefault();
});
document.getElementById('tag-search').addEventListener('keydown', function (event) {
  if (event.key !== 'Enter' || isComposingEnter(event)) return;
  event.preventDefault();
});

document.getElementById('export-csv').addEventListener('click', function () {
  exportItems('csv');
});
document.getElementById('export-json').addEventListener('click', function () {
  exportItems('json');
});

settingsForm.addEventListener('submit', function (event) {
  event.preventDefault();
  var key = secretKeyInput.value.trim();
  if (!key) {
    settingsMessage.hidden = false;
    settingsMessage.className = 'banner';
    settingsMessage.textContent = '請填金鑰。';
    return;
  }
  localStorage.removeItem('mnemosyne.execUrl');
  localStorage.setItem(STORAGE_KEY, key);
  if (pendingShare()) openSharedAdd();
  else openList();
});

clearSettingsBtn.addEventListener('click', function () {
  localStorage.removeItem('mnemosyne.execUrl');
  localStorage.removeItem(STORAGE_KEY);
  localStorage.removeItem(ITEMS_CACHE_KEY);
  localStorage.removeItem('mnemosyne.categoriesCache');
  localStorage.removeItem(LEDGER_CACHE_KEY);
  localStorage.removeItem(LEDGER_CATS_CACHE_KEY);
  localStorage.removeItem(LEDGER_PENDING_KEY);
  expenses = [];
  ledgerCategories = [];
  ledgerLoaded = false;
  ledgerPendingOps = [];
  items = [];
  itemsLoaded = false;
  secretKeyInput.value = '';
  clearSettingsBtn.hidden = true;
  settingsMessage.hidden = false;
  settingsMessage.className = 'banner ok';
  settingsMessage.textContent = '已清除這台裝置上的金鑰。';
  setHeader();
});

toggleKey.addEventListener('click', function () {
  var show = secretKeyInput.type === 'password';
  secretKeyInput.type = show ? 'text' : 'password';
  toggleKey.textContent = show ? '隱藏金鑰' : '顯示金鑰';
});

confirmCancelBtn.addEventListener('click', hideConfirm);
confirmBox.addEventListener('click', function (event) {
  if (event.target === confirmBox) hideConfirm();
});
confirmDeleteBtn.addEventListener('click', function () {
  if (confirmAction) {
    confirmDeleteBtn.disabled = true;
    confirmAction().catch(function (err) {
      if (confirmRequiresNetwork && err && err.code === 'network') {
        banner.hidden = false;
        banner.className = 'banner';
        bannerText.textContent = categoryTagErrorMessage(err);
        bannerEdit.hidden = true;
      } else showBanner(err);
    }).then(function () {
      confirmDeleteBtn.disabled = false;
      hideConfirm();
    });
    return;
  }
  if (!pendingDelete) return;
  var id = pendingDelete.id;
  var returnToList = location.hash.indexOf('#/edit/') === 0;
  confirmDeleteBtn.disabled = true;
  // Not on the sheet yet: drop it from the queue (or delete it right after it lands).
  var request = String(id).startsWith('local-') ? Promise.reject({ code: 'network' }) : callApi('delete', { id: id });
  request.then(function () {
    hideConfirm();
    if (returnToList) location.hash = '#/';
    else showList();
  }).catch(function (err) {
    if (err && err.code === 'network') {
      hideConfirm();
      applyLocalDelete(id);
      if (returnToList) location.hash = '#/';
      else showList();
      return;
    }
    hideConfirm();
    showBanner(err);
  }).then(function () {
    confirmDeleteBtn.disabled = false;
  });
});

if (navManage) {
  navManage.addEventListener('click', function () { location.hash = '#/manage'; });
}
if (settingsToManage) {
  settingsToManage.addEventListener('click', function () { location.hash = '#/manage'; });
}
if (manageNewCategoryBtn) {
  manageNewCategoryBtn.addEventListener('click', function () { openCategoryDialog(null); });
}
if (manageNewTagAddBtn) {
  manageNewTagAddBtn.addEventListener('click', function () {
    var val = manageNewTagInput ? manageNewTagInput.value.trim() : '';
    if (!val) return;
    if (extraTags.indexOf(val) === -1) extraTags.push(val);
    manageNewTagInput.value = '';
    renderManageTagList();
    renderTagPicker();
  });
}
if (manageNewTagInput) {
  manageNewTagInput.addEventListener('keydown', function (event) {
    if (event.key !== 'Enter' || isComposingEnter(event)) return;
    event.preventDefault();
    if (manageNewTagAddBtn) manageNewTagAddBtn.click();
  });
}
if (manageTagSearch) {
  manageTagSearch.addEventListener('input', renderManageTagList);
}
if (tagCancelBtn) {
  tagCancelBtn.addEventListener('click', function () {
    closeDialog(tagDialog);
    renamingTag = null;
  });
}
if (tagDialog) {
  tagDialog.addEventListener('click', function (event) {
    if (event.target === tagDialog) {
      closeDialog(tagDialog);
      renamingTag = null;
    }
  });
}
if (tagForm) {
  tagForm.addEventListener('submit', function (event) {
    event.preventDefault();
    if (!renamingTag) return;
    var newName = editTagName ? editTagName.value.trim() : '';
    if (!newName) {
      tagDialogMessage.hidden = false;
      tagDialogMessage.className = 'banner';
      tagDialogMessage.textContent = '請輸入標籤名稱。';
      return;
    }
    if (newName === renamingTag) {
      closeDialog(tagDialog);
      renamingTag = null;
      return;
    }
    tagSubmitBtn.disabled = true;
    callApi('renameTag', { from: renamingTag, to: newName }).then(function () {
      var idx = extraTags.indexOf(renamingTag);
      if (idx !== -1) extraTags[idx] = newName;
      return Promise.all([refreshItems(), refreshCategories()]);
    }).then(function () {
      closeDialog(tagDialog);
      renamingTag = null;
      renderManageTagList();
      renderTagPicker();
    }).catch(function (err) {
      tagDialogMessage.hidden = false;
      tagDialogMessage.className = 'banner';
      tagDialogMessage.textContent = categoryTagErrorMessage(err);
    }).then(function () {
      tagSubmitBtn.disabled = false;
    });
  });
}

var LEDGER_CACHE_KEY = 'mnemosyne.ledgerCache';
var LEDGER_CATS_CACHE_KEY = 'mnemosyne.ledgerCategoriesCache';
var LEDGER_PENDING_KEY = 'mnemosyne.ledgerPendingOps';
var expenses = [];
var ledgerCategories = [];
var ledgerLoaded = false;
var ledgerPendingOps = [];
var ledgerMonth = taipeiDay(new Date()).slice(0, 7);
var ledgerFlushing = false;
var ledgerFlushAgain = false;
var ledgerFlushTimer = null;
var ledgerPendingError = '';
var editingExpenseId = null;
var ledgerCatsOpen = false;
var swipeStart = null;
var swipeConsumed = false;
var mainScroll = { list: 0, ledger: 0 };
var pagerBusy = false;
var pagerAnimTimer = null;
var pagerScrollSaved = false;
var scrollSaveFrozen = false;

var ledgerMonthLabel = document.getElementById('ledger-month-label');
var ledgerMonthTotal = document.getElementById('ledger-month-total');
var ledgerCatTotals = document.getElementById('ledger-cat-totals');
var ledgerDays = document.getElementById('ledger-days');
var ledgerEmpty = document.getElementById('ledger-empty');
var ledgerStatus = document.getElementById('ledger-status');
var ledgerAddBtn = document.getElementById('ledger-add');
var ledgerManageCatsBtn = document.getElementById('ledger-manage-cats');
var ledgerCatPanel = document.getElementById('ledger-cat-panel');
var ledgerCatList = document.getElementById('ledger-cat-list');
var ledgerNewCatName = document.getElementById('ledger-new-cat-name');
var ledgerNewCatAdd = document.getElementById('ledger-new-cat-add');
var ledgerPrevMonth = document.getElementById('ledger-prev-month');
var ledgerNextMonth = document.getElementById('ledger-next-month');
var expenseDialog = document.getElementById('expense-dialog');
var expenseForm = document.getElementById('expense-form');
var expenseDialogTitle = document.getElementById('expense-dialog-title');
var expenseAmount = document.getElementById('expense-amount');
var expenseCategory = document.getElementById('expense-category');
var expenseCategoryList = document.getElementById('expense-category-list');
var expenseDate = document.getElementById('expense-date');
var expenseNote = document.getElementById('expense-note');
var expenseMessage = document.getElementById('expense-message');
var expenseDeleteBtn = document.getElementById('expense-delete');
var expenseSaveBtn = document.getElementById('expense-save');
var expenseScanBtn = document.getElementById('expense-scan');
var expenseInvoice = document.getElementById('expense-invoice');
var expenseInvoiceHint = document.getElementById('expense-invoice-hint');
var scanDialog = document.getElementById('scan-dialog');
var scanStatus = document.getElementById('scan-status');
var scanVideo = document.getElementById('scan-video');
var scanCanvas = document.getElementById('scan-canvas');
var scanGalleryBtn = document.getElementById('scan-gallery');
var scanFile = document.getElementById('scan-file');
var scanStream = null;
var scanTimer = null;
var scanBusy = false;
var scannedInvoice = null;
var pendingDuplicateSave = null;

function formatTwd(amount) {
  var n = Math.floor(Number(amount) || 0);
  return n.toLocaleString('zh-TW') + ' 元';
}

function monthLabel(month) {
  var parts = String(month || '').split('-');
  if (parts.length < 2) return '本月';
  return parts[0] + '年' + String(Number(parts[1])) + '月';
}

function shiftMonth(month, delta) {
  var parts = String(month || '').split('-').map(Number);
  var date = new Date(Date.UTC(parts[0], parts[1] - 1 + delta, 1));
  return date.getUTCFullYear() + '-' + String(date.getUTCMonth() + 1).padStart(2, '0');
}

function defaultLedgerCategories() {
  return (Mnemosyne.DEFAULT_LEDGER_CATEGORIES || ['餐飲', '交通', '購物', '育兒', '娛樂', '其他']).map(function (name) {
    return { name: name, createdAt: '' };
  });
}

function saveLedgerCache() {
  try {
    localStorage.setItem(LEDGER_CACHE_KEY, JSON.stringify(expenses.map(function (row) {
      return {
        id: row.id,
        amount: row.amount,
        category: row.category,
        date: row.date,
        note: row.note || '',
        createdAt: row.createdAt || '',
        updatedAt: row.updatedAt || '',
        invoiceNumber: row.invoiceNumber || '',
      };
    })));
    localStorage.setItem(LEDGER_CATS_CACHE_KEY, JSON.stringify(ledgerCategories));
  } catch (err) {}
}

function loadLedgerPendingOps() {
  try {
    var raw = localStorage.getItem(LEDGER_PENDING_KEY);
    ledgerPendingOps = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(ledgerPendingOps)) ledgerPendingOps = [];
  } catch (err) { ledgerPendingOps = []; }
}

function saveLedgerPendingOps() {
  try { localStorage.setItem(LEDGER_PENDING_KEY, JSON.stringify(ledgerPendingOps)); } catch (err) {}
}

function applyLedgerPending(serverExpenses) {
  var result = (serverExpenses || []).filter(function (row) {
    return !ledgerPendingOps.some(function (op) { return op.action === 'deleteExpense' && op.id === row.id; });
  }).map(function (row) {
    var updateOp = null;
    ledgerPendingOps.forEach(function (op) {
      if (op.action === 'updateExpense' && op.id === row.id) updateOp = op;
    });
    if (!updateOp) return row;
    return Object.assign({}, row, updateOp.payload, { _pending: true });
  });
  ledgerPendingOps.filter(function (op) { return op.action === 'addExpense'; }).toReversed().forEach(function (op) {
    result = result.filter(function (row) { return row.id !== op.id; });
    result.unshift({
      id: op.id,
      amount: op.payload.amount,
      category: op.payload.category,
      date: op.payload.date,
      note: op.payload.note || '',
      invoiceNumber: op.payload.invoiceNumber || '',
      createdAt: op.createdAt,
      updatedAt: op.createdAt,
      _pending: true,
    });
  });
  return Mnemosyne.sortExpensesNewestFirst(result);
}

function loadLedgerCache() {
  loadLedgerPendingOps();
  try {
    var saved = JSON.parse(localStorage.getItem(LEDGER_CACHE_KEY) || 'null');
    if (Array.isArray(saved)) {
      expenses = applyLedgerPending(saved);
      ledgerLoaded = true;
    }
  } catch (err) {}
  try {
    var cats = JSON.parse(localStorage.getItem(LEDGER_CATS_CACHE_KEY) || 'null');
    if (Array.isArray(cats) && cats.length) ledgerCategories = cats;
  } catch (err) {}
  if (!ledgerCategories.length) ledgerCategories = defaultLedgerCategories();
}

function enqueueLedgerOp(action, id, payload) {
  var i;
  if (action === 'updateExpense') {
    for (i = 0; i < ledgerPendingOps.length; i++) {
      if (ledgerPendingOps[i].id === id && (ledgerPendingOps[i].action === 'addExpense' || ledgerPendingOps[i].action === 'updateExpense')) {
        Object.keys(payload).forEach(function (key) { ledgerPendingOps[i].payload[key] = payload[key]; });
        saveLedgerPendingOps();
        return;
      }
    }
  }
  if (action === 'deleteExpense') {
    for (i = 0; i < ledgerPendingOps.length; i++) {
      if (ledgerPendingOps[i].id === id && ledgerPendingOps[i].action === 'addExpense') {
        ledgerPendingOps = ledgerPendingOps.filter(function (op) { return op.id !== id; });
        saveLedgerPendingOps();
        return;
      }
    }
    ledgerPendingOps = ledgerPendingOps.filter(function (op) { return !(op.id === id && op.action === 'updateExpense'); });
  }
  ledgerPendingOps.push({ opId: genLocalId(), action: action, id: id, payload: payload || {}, createdAt: new Date().toISOString() });
  saveLedgerPendingOps();
}

function renderLedgerStatus() {
  if (!ledgerStatus) return;
  var n = ledgerPendingOps.length;
  if (n > 0) {
    ledgerStatus.hidden = false;
    ledgerStatus.textContent = ledgerPendingError || ('有 ' + n + ' 筆帳等連上網路後自動送出');
  } else {
    ledgerStatus.hidden = true;
    ledgerStatus.textContent = '';
  }
}

function scheduleLedgerFlush() {
  if (ledgerFlushTimer) return;
  if (!ledgerPendingOps.length) return;
  ledgerFlushTimer = setTimeout(function () {
    ledgerFlushTimer = null;
    flushLedgerPendingOps();
    if (ledgerPendingOps.length) scheduleLedgerFlush();
  }, 30000);
}

function replaceLedgerPendingId(oldId, newId) {
  expenses.forEach(function (row) { if (row.id === oldId) row.id = newId; });
  ledgerPendingOps.forEach(function (op) { if (op.id === oldId) op.id = newId; });
}

function flushLedgerPendingOps() {
  if (ledgerFlushing) { ledgerFlushAgain = true; return Promise.resolve(); }
  if (!ledgerPendingOps.length || !navigator.onLine) return Promise.resolve();
  if (ledgerFlushTimer) {
    clearTimeout(ledgerFlushTimer);
    ledgerFlushTimer = null;
  }
  ledgerFlushing = true;
  ledgerPendingError = '';
  renderLedgerStatus();
  function sendNext() {
    if (!ledgerPendingOps.length) return Promise.resolve();
    var op = ledgerPendingOps[0];
    var extra = Object.assign({}, op.payload || {});
    if (op.action !== 'addExpense') extra.id = op.id;
    return callApi(op.action, extra).then(function (result) {
      var cancelled = ledgerPendingOps.indexOf(op) === -1;
      if (op.action === 'addExpense') {
        var saved = result.expense || {};
        if (saved.id) replaceLedgerPendingId(op.id, saved.id);
        expenses = expenses.filter(function (row) { return row.id !== op.id && (!saved.id || row.id !== saved.id); });
        if (saved.id) expenses.unshift(saved);
      }
      ledgerPendingOps = ledgerPendingOps.filter(function (entry) { return entry !== op; });
      if (cancelled && op.action === 'addExpense' && result.expense && result.expense.id) {
        expenses = expenses.filter(function (row) { return row.id !== result.expense.id; });
        ledgerPendingOps.unshift({ opId: genLocalId(), action: 'deleteExpense', id: result.expense.id, payload: {}, createdAt: new Date().toISOString() });
      }
      saveLedgerPendingOps();
      saveLedgerCache();
      return sendNext();
    }).catch(function (err) {
      if ((op.action === 'updateExpense' || op.action === 'deleteExpense') && err && err.code === 'not_found') {
        ledgerPendingOps.shift();
        saveLedgerPendingOps();
        return sendNext();
      }
      if (err && (err.code === 'network' || err.code === 'busy')) return;
      ledgerPendingError = errorMessage(err);
      renderLedgerStatus();
    });
  }
  return sendNext().then(function () {
    ledgerFlushing = false;
    saveLedgerPendingOps();
    if (ledgerFlushAgain && ledgerPendingOps.length && !ledgerPendingError) {
      ledgerFlushAgain = false;
      return flushLedgerPendingOps();
    }
    ledgerFlushAgain = false;
    if (!ledgerPendingOps.length) {
      ledgerPendingError = '';
      return refreshLedger().catch(function () {});
    }
    scheduleLedgerFlush();
  }).then(function () {
    renderLedgerStatus();
    if (currentView === 'ledger') renderLedger();
  }).catch(function () {
    ledgerFlushing = false;
    scheduleLedgerFlush();
  });
}

function refreshLedger() {
  return callApi('listLedger').then(function (data) {
    expenses = applyLedgerPending(Array.isArray(data.expenses) ? data.expenses : []);
    ledgerCategories = Array.isArray(data.categories) && data.categories.length ? data.categories : defaultLedgerCategories();
    ledgerLoaded = true;
    saveLedgerCache();
    return data;
  });
}

function monthExpenses() {
  return Mnemosyne.expensesInMonth(expenses, ledgerMonth);
}

function renderLedger() {
  if (!viewLedger) return;
  if (ledgerMonthLabel) ledgerMonthLabel.textContent = monthLabel(ledgerMonth);
  var monthRows = monthExpenses();
  if (ledgerMonthTotal) ledgerMonthTotal.textContent = formatTwd(Mnemosyne.sumExpenseAmounts(monthRows));
  if (ledgerCatTotals) {
    ledgerCatTotals.replaceChildren();
    Mnemosyne.categorySubtotals(monthRows).forEach(function (row) {
      var chip = document.createElement('span');
      chip.className = 'ledger-cat-total';
      chip.textContent = row.category + ' ' + formatTwd(row.total);
      ledgerCatTotals.appendChild(chip);
    });
  }
  if (ledgerDays) ledgerDays.replaceChildren();
  var groups = Mnemosyne.groupExpensesByDay(monthRows);
  if (ledgerEmpty) ledgerEmpty.hidden = groups.length > 0;
  groups.forEach(function (group) {
    var box = document.createElement('section');
    box.className = 'ledger-day';
    var head = document.createElement('div');
    head.className = 'ledger-day-head';
    var day = document.createElement('span');
    day.textContent = formatLedgerDay(group.date);
    var sub = document.createElement('span');
    sub.textContent = formatTwd(group.total);
    head.append(day, sub);
    box.appendChild(head);
    group.expenses.forEach(function (expense) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ledger-expense' + (expense._pending ? ' is-pending' : '');
      btn.setAttribute('data-id', expense.id);
      var main = document.createElement('span');
      main.className = 'ledger-expense-main';
      var cat = document.createElement('span');
      cat.className = 'ledger-expense-cat';
      cat.textContent = expense.category || '其他';
      main.appendChild(cat);
      if (expense.note) {
        var note = document.createElement('span');
        note.className = 'ledger-expense-note';
        note.textContent = expense.note;
        main.appendChild(document.createElement('br'));
        main.appendChild(note);
      }
      if (expense._pending) {
        var pending = document.createElement('span');
        pending.className = 'ledger-expense-note';
        pending.textContent = '待同步';
        main.appendChild(document.createElement('br'));
        main.appendChild(pending);
      }
      var amount = document.createElement('span');
      amount.className = 'ledger-expense-amount';
      amount.textContent = formatTwd(expense.amount);
      btn.append(main, amount);
      btn.addEventListener('click', function () { openExpenseForm(expense.id); });
      box.appendChild(btn);
    });
    ledgerDays.appendChild(box);
  });
  renderLedgerStatus();
  renderLedgerCategoryPanel();
}

function formatLedgerDay(day) {
  var today = taipeiDay(new Date());
  if (day === today) return '今天';
  var parts = today.split('-').map(Number);
  var prev = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]) - 86400000);
  var yesterday = prev.getUTCFullYear() + '-' + String(prev.getUTCMonth() + 1).padStart(2, '0') + '-' + String(prev.getUTCDate()).padStart(2, '0');
  if (day === yesterday) return '昨天';
  var bits = String(day || '').split('-');
  if (bits.length < 3) return day || '';
  return String(Number(bits[1])) + '/' + String(Number(bits[2]));
}

function showLedger() {
  var token = ++renderToken;
  setView('ledger');
  clearBanner();
  if (!ledgerLoaded) renderLedger();
  else renderLedger();
  restoreMainScroll('ledger');
  refreshLedger().then(function () {
    if (token !== renderToken) return;
    renderLedger();
    restoreMainScroll('ledger');
  }).catch(function (err) {
    if (token !== renderToken) return;
    renderLedger();
    restoreMainScroll('ledger');
    if (!(err && err.code === 'network' && ledgerLoaded)) showBanner(err);
  });
}

function renderExpenseCategories(selected) {
  if (!expenseCategoryList) return;
  expenseCategoryList.replaceChildren();
  var names = ledgerCategories.map(function (row) { return row.name; }).filter(Boolean);
  if (!names.length) names = defaultLedgerCategories().map(function (row) { return row.name; });
  var current = selected || names[0] || '其他';
  names.forEach(function (name) {
    var chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip' + (name === current ? ' is-on' : '');
    chip.textContent = name;
    chip.addEventListener('click', function () {
      expenseCategory.value = name;
      renderExpenseCategories(name);
    });
    expenseCategoryList.appendChild(chip);
  });
  expenseCategory.value = current;
}

function openExpenseForm(id) {
  editingExpenseId = id || null;
  var expense = null;
  if (id) {
    for (var i = 0; i < expenses.length; i++) {
      if (expenses[i].id === id) expense = expenses[i];
    }
  }
  expenseDialogTitle.textContent = expense ? '修改支出' : '記一筆';
  expenseAmount.value = expense ? String(expense.amount) : '';
  expenseDate.value = expense ? expense.date : taipeiDay(new Date());
  expenseNote.value = expense ? (expense.note || '') : '';
  expenseInvoice.value = expense ? (expense.invoiceNumber || '') : '';
  scannedInvoice = null;
  updateInvoiceHint();
  expenseMessage.hidden = true;
  expenseDeleteBtn.hidden = !expense;
  renderExpenseCategories(expense ? expense.category : (ledgerCategories[0] && ledgerCategories[0].name));
  openDialog(expenseDialog);
  setTimeout(function () { expenseAmount.focus(); }, 0);
}

function closeExpenseForm() {
  stopInvoiceScan();
  closeDialog(scanDialog);
  closeDialog(expenseDialog);
  editingExpenseId = null;
  pendingDuplicateSave = null;
}

function readExpenseFields() {
  return {
    amount: expenseAmount.value.trim(),
    category: expenseCategory.value.trim(),
    date: expenseDate.value,
    note: expenseNote.value.trim(),
    invoiceNumber: expenseInvoice ? expenseInvoice.value.trim() : '',
  };
}

function updateInvoiceHint() {
  if (!expenseInvoiceHint) return;
  var number = expenseInvoice && expenseInvoice.value ? expenseInvoice.value.trim() : '';
  if (!number) {
    expenseInvoiceHint.hidden = true;
    expenseInvoiceHint.textContent = '';
    return;
  }
  expenseInvoiceHint.hidden = false;
  expenseInvoiceHint.textContent = '發票號碼 ' + number;
}

function showExpenseMessage(text) {
  expenseMessage.hidden = false;
  expenseMessage.className = 'banner';
  expenseMessage.textContent = text;
}

function queueLocalExpenseAdd(payload) {
  var localId = genLocalId();
  enqueueLedgerOp('addExpense', localId, payload);
  var now = new Date().toISOString();
  expenses.unshift({
    id: localId,
    amount: Number(payload.amount),
    category: payload.category,
    date: payload.date,
    note: payload.note || '',
    invoiceNumber: payload.invoiceNumber || '',
    createdAt: now,
    updatedAt: now,
    _pending: true,
  });
  ledgerLoaded = true;
  saveLedgerCache();
  renderLedger();
  setTimeout(function () { flushLedgerPendingOps(); scheduleLedgerFlush(); }, 0);
}

function applyLocalExpenseUpdate(id, payload) {
  enqueueLedgerOp('updateExpense', id, payload);
  expenses = expenses.map(function (row) {
    if (row.id !== id) return row;
    return Object.assign({}, row, payload, { amount: Number(payload.amount), _pending: true });
  });
  saveLedgerCache();
  renderLedger();
  scheduleLedgerFlush();
}

function applyLocalExpenseDelete(id) {
  enqueueLedgerOp('deleteExpense', id, {});
  expenses = expenses.filter(function (row) { return row.id !== id; });
  saveLedgerCache();
  renderLedger();
  scheduleLedgerFlush();
}

function findLocalDuplicateInvoice(invoiceNumber, exceptId) {
  return Mnemosyne.findDuplicateInvoice(expenses, invoiceNumber, exceptId || '');
}

function saveExpensePayload(payload, allowDuplicate) {
  var body = Object.assign({}, payload);
  if (allowDuplicate) body.allowDuplicateInvoice = true;
  expenseSaveBtn.disabled = true;
  var done = function () { expenseSaveBtn.disabled = false; };
  if (!editingExpenseId) {
    queueLocalExpenseAdd(body);
    done();
    closeExpenseForm();
    return;
  }
  if (String(editingExpenseId).startsWith('local-')) {
    applyLocalExpenseUpdate(editingExpenseId, body);
    done();
    closeExpenseForm();
    return;
  }
  callApi('updateExpense', Object.assign({ id: editingExpenseId }, body)).then(function (result) {
    var saved = result.expense;
    expenses = expenses.map(function (row) { return row.id === saved.id ? saved : row; });
    saveLedgerCache();
    renderLedger();
    closeExpenseForm();
  }).catch(function (err) {
    if (err && err.code === 'duplicate_invoice' && !allowDuplicate) {
      askDuplicateInvoice(payload);
      return;
    }
    if (err && err.code === 'network') {
      applyLocalExpenseUpdate(editingExpenseId, body);
      closeExpenseForm();
      return;
    }
    showExpenseMessage(errorMessage(err));
  }).then(done);
}

function askDuplicateInvoice(payload) {
  pendingDuplicateSave = payload;
  confirmDeleteBtn.textContent = '仍要儲存';
  openConfirmAction(
    '這張發票已經記過了，仍要儲存嗎？',
    '同一張發票號碼已經在記帳裡。',
    function () {
      var next = pendingDuplicateSave;
      pendingDuplicateSave = null;
      confirmDeleteBtn.textContent = '刪除';
      if (next) saveExpensePayload(next, true);
      return Promise.resolve();
    }
  );
  confirmRequiresNetwork = false;
}

function onSaveExpense(event) {
  event.preventDefault();
  var fields = readExpenseFields();
  var parsed = Mnemosyne.parseAddExpense(fields, ledgerCategories);
  if (!parsed.ok) {
    showExpenseMessage('請填金額（大於 0 的整數）、分類和日期。發票號碼若有填，要像 AB12345678。');
    return;
  }
  var payload = parsed.fields;
  if (payload.invoiceNumber && findLocalDuplicateInvoice(payload.invoiceNumber, editingExpenseId)) {
    askDuplicateInvoice(payload);
    return;
  }
  saveExpensePayload(payload, false);
}

function confirmDeleteExpense(id) {
  openConfirmAction('要刪除這筆支出嗎？', '刪除後不會留在記帳裡。', function () {
    if (String(id).startsWith('local-')) {
      applyLocalExpenseDelete(id);
      closeExpenseForm();
      return Promise.resolve();
    }
    return callApi('deleteExpense', { id: id }).then(function () {
      expenses = expenses.filter(function (row) { return row.id !== id; });
      saveLedgerCache();
      renderLedger();
      closeExpenseForm();
    }).catch(function (err) {
      if (err && err.code === 'network') {
        applyLocalExpenseDelete(id);
        closeExpenseForm();
        return;
      }
      throw err;
    });
  });
  confirmRequiresNetwork = false;
}

function renderLedgerCategoryPanel() {
  if (!ledgerCatPanel || !ledgerCatList) return;
  ledgerCatPanel.hidden = !ledgerCatsOpen;
  if (!ledgerCatsOpen) return;
  ledgerCatList.replaceChildren();
  ledgerCategories.forEach(function (cat) {
    var row = document.createElement('div');
    row.className = 'manage-item';
    var name = document.createElement('span');
    name.textContent = cat.name;
    var actions = document.createElement('div');
    actions.className = 'manage-actions';
    var rename = document.createElement('button');
    rename.type = 'button';
    rename.className = 'ghost';
    rename.textContent = '重新命名';
    rename.addEventListener('click', function () {
      var next = window.prompt('新的分類名稱', cat.name);
      if (next == null) return;
      next = String(next).trim();
      if (!next || next === cat.name) return;
      callApi('renameLedgerCategory', { from: cat.name, to: next }).then(function () {
        return refreshLedger();
      }).then(renderLedger).catch(function (err) {
        showBanner(err);
      });
    });
    var del = document.createElement('button');
    del.type = 'button';
    del.className = 'ghost';
    del.textContent = '刪除';
    del.addEventListener('click', function () {
      openConfirmAction('要刪除分類「' + cat.name + '」嗎？', '用這個分類的支出會改到「其他」。', function () {
        return callApi('deleteLedgerCategory', { name: cat.name }).then(function () {
          return refreshLedger();
        }).then(renderLedger);
      });
    });
    actions.append(rename, del);
    row.append(name, actions);
    ledgerCatList.appendChild(row);
  });
}

function dialogIsOpen() {
  return !!document.querySelector('dialog[open]');
}

function swipeBlockedTarget(target) {
  if (!target || !target.closest) return false;
  if (target.closest('.ledger-expense')) return false;
  if (target.closest('.card') && !target.closest('button, .card-menu, .card-actions')) return false;
  return !!target.closest('button, a, input, textarea, select, label, dialog, .card-menu, .card-actions, .bulk-toolbar, .search-sticky');
}

function prefersReducedMotion() {
  return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function saveMainScroll() {
  if (currentView === 'list' || currentView === 'ledger') {
    var y = window.scrollY || window.pageYOffset || 0;
    if (y === 0 && mainScroll[currentView] > 0) return;
    mainScroll[currentView] = y;
  }
}

function restoreMainScroll(view) {
  var y = mainScroll[view] || 0;
  window.scrollTo(0, y);
  requestAnimationFrame(function () { window.scrollTo(0, y); });
}

function paneFor(view) {
  return view === 'ledger' ? viewLedger : viewList;
}

function preparePane(view) {
  if (view === 'ledger') {
    if (!ledgerLoaded) renderLedger();
    else renderLedger();
  } else if (itemsLoaded) {
    renderResults();
  }
}

function setPaneShift(view, px, animate) {
  var pane = paneFor(view);
  if (!pane) return;
  pane.classList.toggle('is-sliding', !!animate);
  pane.style.transform = 'translate3d(' + px + 'px,0,0)';
}

function clearPaneShift(view) {
  var pane = paneFor(view);
  if (!pane) return;
  pane.classList.remove('is-sliding');
  pane.style.transform = '';
  pane.scrollTop = 0;
}

function beginPager(fromView, toView) {
  if (!screenPager || pagerBusy) return false;
  var liveY = window.scrollY || window.pageYOffset || 0;
  var touchY = swipeStart && swipeStart.view === fromView ? (swipeStart.scrollY || 0) : 0;
  if (liveY > 0) mainScroll[fromView] = liveY;
  else if (touchY > 0) mainScroll[fromView] = touchY;
  else if (!(mainScroll[fromView] > 0)) mainScroll[fromView] = 0;
  pagerScrollSaved = true;
  preparePane(toView);
  var fromPane = paneFor(fromView);
  var toPane = paneFor(toView);
  var height = Math.max(fromPane.offsetHeight, window.innerHeight - screenPager.getBoundingClientRect().top);
  screenPager.style.height = height + 'px';
  screenPager.classList.add('is-switching');
  fromPane.hidden = false;
  toPane.hidden = false;
  fromPane.scrollTop = mainScroll[fromView] || 0;
  toPane.scrollTop = mainScroll[toView] || 0;
  var width = screenPager.clientWidth || window.innerWidth;
  setPaneShift(fromView, 0, false);
  setPaneShift(toView, toView === 'ledger' ? width : -width, false);
  return true;
}

function endPager(showView) {
  if (screenPager) {
    screenPager.classList.remove('is-switching');
    screenPager.style.height = '';
  }
  clearPaneShift('list');
  clearPaneShift('ledger');
  pagerScrollSaved = true;
  if (showView === 'ledger') {
    if ((location.hash || '') !== '#/ledger') location.hash = '#/ledger';
    else {
      setView('ledger');
      restoreMainScroll('ledger');
    }
  } else if (showView === 'list') {
    if ((location.hash || '#/') !== '#/' && location.hash !== '#') location.hash = '#/';
    else {
      setView('list');
      restoreMainScroll('list');
    }
  }
  pagerBusy = false;
  scrollSaveFrozen = false;
}

function animatePager(fromView, toView, complete) {
  var width = (screenPager && screenPager.clientWidth) || window.innerWidth;
  var done = function () {
    if (pagerAnimTimer) {
      clearTimeout(pagerAnimTimer);
      pagerAnimTimer = null;
    }
    endPager(complete ? toView : fromView);
  };
  if (prefersReducedMotion()) {
    done();
    return;
  }
  pagerBusy = true;
  if (complete) {
    setPaneShift(fromView, toView === 'ledger' ? -width : width, true);
    setPaneShift(toView, 0, true);
  } else {
    setPaneShift(fromView, 0, true);
    setPaneShift(toView, toView === 'ledger' ? width : -width, true);
  }
  pagerAnimTimer = setTimeout(done, 260);
}

function switchMainScreen(toView) {
  var fromView = currentView;
  if (fromView !== 'list' && fromView !== 'ledger') {
    location.hash = toView === 'ledger' ? '#/ledger' : '#/';
    return;
  }
  if (fromView === toView || pagerBusy) return;
  if (prefersReducedMotion() || !beginPager(fromView, toView)) {
    location.hash = toView === 'ledger' ? '#/ledger' : '#/';
    return;
  }
  animatePager(fromView, toView, true);
}

function bindScreenSwipe() {
  document.addEventListener('touchstart', function (event) {
    swipeConsumed = false;
    if ((currentView === 'list' || currentView === 'ledger') && (window.scrollY || window.pageYOffset)) {
      mainScroll[currentView] = window.scrollY || window.pageYOffset || 0;
    }
    scrollSaveFrozen = true;
    if (pagerBusy) { swipeStart = null; return; }
    if (event.touches.length !== 1) { swipeStart = null; return; }
    if (dialogIsOpen() || selectionMode) { swipeStart = null; return; }
    if (currentView !== 'list' && currentView !== 'ledger') { swipeStart = null; return; }
    if (swipeBlockedTarget(event.target)) { swipeStart = null; return; }
    swipeStart = {
      x: event.touches[0].clientX,
      y: event.touches[0].clientY,
      view: currentView,
      lock: '',
      dragging: false,
      lastX: event.touches[0].clientX,
      lastT: Date.now(),
      vx: 0,
      scrollY: window.scrollY || window.pageYOffset || 0,
    };
  }, { passive: true });

  document.addEventListener('touchmove', function (event) {
    if (!swipeStart || event.touches.length !== 1) return;
    var x = event.touches[0].clientX;
    var y = event.touches[0].clientY;
    var dx = x - swipeStart.x;
    var dy = y - swipeStart.y;
    if (!swipeStart.lock) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      swipeStart.lock = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      if (swipeStart.lock === 'x') {
        var allowed = (swipeStart.view === 'list' && dx < 0) || (swipeStart.view === 'ledger' && dx > 0);
        if (!allowed) {
          swipeStart.lock = 'y';
          return;
        }
        swipeStart.toView = swipeStart.view === 'list' ? 'ledger' : 'list';
        if (!beginPager(swipeStart.view, swipeStart.toView)) {
          swipeStart = null;
          return;
        }
        swipeStart.dragging = true;
        clearTimeout(longPressTimer);
      }
    }
    if (swipeStart.lock !== 'x' || !swipeStart.dragging) return;
    event.preventDefault();
    var now = Date.now();
    var dt = Math.max(1, now - swipeStart.lastT);
    swipeStart.vx = (x - swipeStart.lastX) / dt;
    swipeStart.lastX = x;
    swipeStart.lastT = now;
    var width = (screenPager && screenPager.clientWidth) || window.innerWidth;
    var shift = swipeStart.view === 'list' ? Math.min(0, dx) : Math.max(0, dx);
    if (shift > width) shift = width;
    if (shift < -width) shift = -width;
    setPaneShift(swipeStart.view, shift, false);
    setPaneShift(swipeStart.toView, (swipeStart.toView === 'ledger' ? width : -width) + shift, false);
  }, { passive: false });

  function finishSwipe(event) {
    if (!swipeStart) {
      scrollSaveFrozen = false;
      return;
    }
    var state = swipeStart;
    swipeStart = null;
    if (!state.dragging) return;
    var touch = event.changedTouches && event.changedTouches[0];
    var dx = touch ? touch.clientX - state.x : 0;
    var width = (screenPager && screenPager.clientWidth) || window.innerWidth;
    var flicked = state.view === 'list' ? state.vx < -0.45 : state.vx > 0.45;
    var far = Math.abs(dx) > width / 3;
    var complete = far || flicked;
    swipeConsumed = true;
    setTimeout(function () { swipeConsumed = false; }, 400);
    animatePager(state.view, state.toView, complete);
  }

  document.addEventListener('touchend', finishSwipe, { passive: true });
  document.addEventListener('touchcancel', finishSwipe, { passive: true });
  document.addEventListener('click', function (event) {
    if (!swipeConsumed) return;
    swipeConsumed = false;
    event.preventDefault();
    event.stopPropagation();
  }, true);
}

if (toggleBookmarks) toggleBookmarks.addEventListener('click', function () { switchMainScreen('list'); });
if (toggleLedger) toggleLedger.addEventListener('click', function () { switchMainScreen('ledger'); });
if (ledgerAddBtn) ledgerAddBtn.addEventListener('click', function () { openExpenseForm(null); });
if (ledgerPrevMonth) ledgerPrevMonth.addEventListener('click', function () {
  ledgerMonth = shiftMonth(ledgerMonth, -1);
  renderLedger();
});
if (ledgerNextMonth) ledgerNextMonth.addEventListener('click', function () {
  ledgerMonth = shiftMonth(ledgerMonth, 1);
  renderLedger();
});
if (ledgerManageCatsBtn) ledgerManageCatsBtn.addEventListener('click', function () {
  ledgerCatsOpen = !ledgerCatsOpen;
  renderLedgerCategoryPanel();
});
if (ledgerNewCatAdd) ledgerNewCatAdd.addEventListener('click', function () {
  var name = ledgerNewCatName ? ledgerNewCatName.value.trim() : '';
  if (!name) return;
  callApi('addLedgerCategory', { name: name }).then(function () {
    if (ledgerNewCatName) ledgerNewCatName.value = '';
    return refreshLedger();
  }).then(renderLedger).catch(function (err) { showBanner(err); });
});
if (expenseForm) expenseForm.addEventListener('submit', onSaveExpense);
if (document.getElementById('expense-close')) document.getElementById('expense-close').addEventListener('click', closeExpenseForm);
if (document.getElementById('expense-cancel')) document.getElementById('expense-cancel').addEventListener('click', closeExpenseForm);
if (expenseDialog) {
  expenseDialog.addEventListener('click', function (event) {
    if (event.target === expenseDialog) closeExpenseForm();
  });
}
if (expenseDeleteBtn) {
  expenseDeleteBtn.addEventListener('click', function () {
    if (editingExpenseId) confirmDeleteExpense(editingExpenseId);
  });
}

function fillExpenseFromInvoice(parsed) {
  if (!parsed || !parsed.ok) return;
  if (parsed.totalAmount) expenseAmount.value = String(parsed.totalAmount);
  if (parsed.date) expenseDate.value = parsed.date;
  if (parsed.note) expenseNote.value = parsed.note;
  if (expenseInvoice) expenseInvoice.value = parsed.invoiceNumber || '';
  updateInvoiceHint();
  var category = Mnemosyne.guessLedgerCategory(parsed.items || [], ledgerCategories);
  renderExpenseCategories(category);
}

function stopInvoiceScan() {
  scanBusy = false;
  if (scanTimer) {
    clearTimeout(scanTimer);
    scanTimer = null;
  }
  if (scanStream) {
    scanStream.getTracks().forEach(function (track) { track.stop(); });
    scanStream = null;
  }
  if (scanVideo) scanVideo.srcObject = null;
}

function closeScanDialog() {
  stopInvoiceScan();
  closeDialog(scanDialog);
}

function setScanStatus(text) {
  if (scanStatus) scanStatus.textContent = text;
}

function decodeQrFromImageData(imageData) {
  var jobs = [];
  if (window.BarcodeDetector) {
    jobs.push(Promise.resolve().then(function () {
      var detector = new BarcodeDetector({ formats: ['qr_code'] });
      return detector.detect(imageData).then(function (codes) {
        if (codes && codes[0] && codes[0].rawValue) return { text: codes[0].rawValue, bytes: null };
        return null;
      }).catch(function () { return null; });
    }));
  }
  return Promise.all(jobs).then(function (found) {
    if (found[0]) return found[0];
    if (typeof jsQR !== 'function') return null;
    var result = jsQR(imageData.data, imageData.width, imageData.height, { inversionAttempts: 'attemptBoth' });
    if (!result || !result.data) return null;
    return { text: result.data, bytes: result.binaryData || null };
  });
}

function handleScannedQr(decoded) {
  if (!decoded || !decoded.text) return false;
  var text = String(decoded.text);
  if (text.indexOf('**') === 0) {
    if (!scannedInvoice) {
      setScanStatus('請先掃發票左邊的 QR Code。');
      return false;
    }
    var merged = Mnemosyne.applyEInvoiceRightQr(scannedInvoice, text, decoded.bytes);
    if (!merged.ok) {
      setScanStatus('右邊的 QR Code 讀不到，可以再試一次。');
      return false;
    }
    scannedInvoice = merged;
    fillExpenseFromInvoice(merged);
    if (merged.needsRightQr) {
      setScanStatus('已補上部分品項。若還有右邊的 QR，請繼續掃。');
      return true;
    }
    setScanStatus('已填入發票資料，請確認後再儲存。');
    closeScanDialog();
    return true;
  }
  var parsed = Mnemosyne.parseEInvoiceLeftQr(text, decoded.bytes);
  if (!parsed.ok) {
    setScanStatus(parsed.error === 'right_qr' ? '請先掃發票左邊的 QR Code。' : '這不是電子發票的 QR Code。');
    return false;
  }
  scannedInvoice = parsed;
  fillExpenseFromInvoice(parsed);
  if (parsed.needsRightQr) {
    setScanStatus('已填入金額和日期。請再掃右邊的 QR Code，補上其餘品項。');
    return true;
  }
  setScanStatus('已填入發票資料，請確認後再儲存。');
  closeScanDialog();
  return true;
}

function scanVideoFrame() {
  if (!scanVideo || !scanCanvas || scanVideo.readyState < 2) return Promise.resolve(null);
  var width = scanVideo.videoWidth;
  var height = scanVideo.videoHeight;
  if (!width || !height) return Promise.resolve(null);
  scanCanvas.width = width;
  scanCanvas.height = height;
  var ctx = scanCanvas.getContext('2d');
  ctx.drawImage(scanVideo, 0, 0, width, height);
  return decodeQrFromImageData(ctx.getImageData(0, 0, width, height));
}

function loopInvoiceScan() {
  if (!scanDialog || !scanDialog.open) return;
  if (scanBusy) {
    scanTimer = setTimeout(loopInvoiceScan, 280);
    return;
  }
  scanBusy = true;
  scanVideoFrame().then(function (decoded) {
    if (decoded) handleScannedQr(decoded);
  }).catch(function () {}).then(function () {
    scanBusy = false;
    if (scanDialog && scanDialog.open) scanTimer = setTimeout(loopInvoiceScan, 280);
  });
}

function startInvoiceCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setScanStatus('這台裝置不能開相機，請改從相簿選照片。');
    return;
  }
  navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false }).then(function (stream) {
    scanStream = stream;
    scanVideo.srcObject = stream;
    return scanVideo.play();
  }).then(function () {
    loopInvoiceScan();
  }).catch(function () {
    setScanStatus('無法開啟相機，請改從相簿選照片。');
  });
}

function openInvoiceScan() {
  scannedInvoice = scannedInvoice && expenseInvoice && expenseInvoice.value ? scannedInvoice : null;
  setScanStatus('請對準發票左邊的 QR Code。');
  openDialog(scanDialog);
  startInvoiceCamera();
}

function decodeQrFromFile(file) {
  return new Promise(function (resolve, reject) {
    var url = URL.createObjectURL(file);
    var image = new Image();
    image.onload = function () {
      scanCanvas.width = image.naturalWidth || image.width;
      scanCanvas.height = image.naturalHeight || image.height;
      var ctx = scanCanvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      URL.revokeObjectURL(url);
      decodeQrFromImageData(ctx.getImageData(0, 0, scanCanvas.width, scanCanvas.height)).then(resolve, reject);
    };
    image.onerror = function () {
      URL.revokeObjectURL(url);
      reject(new Error('bad_image'));
    };
    image.src = url;
  });
}

if (expenseScanBtn) expenseScanBtn.addEventListener('click', openInvoiceScan);
if (document.getElementById('scan-close')) document.getElementById('scan-close').addEventListener('click', closeScanDialog);
if (document.getElementById('scan-cancel')) document.getElementById('scan-cancel').addEventListener('click', closeScanDialog);
if (scanDialog) {
  scanDialog.addEventListener('close', stopInvoiceScan);
  scanDialog.addEventListener('click', function (event) {
    if (event.target === scanDialog) closeScanDialog();
  });
}
if (scanGalleryBtn && scanFile) {
  scanGalleryBtn.addEventListener('click', function () { scanFile.click(); });
  scanFile.addEventListener('change', function () {
    var file = scanFile.files && scanFile.files[0];
    scanFile.value = '';
    if (!file) return;
    setScanStatus('正在讀取照片…');
    decodeQrFromFile(file).then(function (decoded) {
      if (!decoded) {
        setScanStatus('照片裡找不到 QR Code。');
        return;
      }
      handleScannedQr(decoded);
    }).catch(function () {
      setScanStatus('照片讀取失敗，請再試一次。');
    });
  });
}

window.addEventListener('scroll', function () {
  if (pagerBusy || scrollSaveFrozen) return;
  if (screenPager && screenPager.classList.contains('is-switching')) return;
  if (currentView === 'list' || currentView === 'ledger') {
    var y = window.scrollY || window.pageYOffset || 0;
    if (y === 0 && mainScroll[currentView] > 0 && (pagerBusy || scrollSaveFrozen)) return;
    mainScroll[currentView] = y;
  }
}, { passive: true });

bindScreenSwipe();

localStorage.removeItem('mnemosyne.execUrl');
rememberShareFromLocation();

if ('serviceWorker' in navigator) {
  var SW_RELOAD = 'mnemosyne.swReload';
  sessionStorage.removeItem(SW_RELOAD);
  navigator.serviceWorker.addEventListener('controllerchange', function () {
    if (sessionStorage.getItem(SW_RELOAD) === '1') return;
    sessionStorage.setItem(SW_RELOAD, '1');
    location.reload();
  });
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('./sw.js').catch(function () {});
  });
}

document.querySelector('.theme-choice').addEventListener('change', function (event) {
  var value = event.target && event.target.value;
  if (value !== 'dark' && value !== 'light' && value !== 'system') return;
  localStorage.setItem(THEME_KEY, value);
  applyTheme(value);
});
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () {
  if (themeChoice() === 'system') applyTheme('system');
});
syncThemeControls();
applyViewMode();

window.addEventListener('hashchange', renderRoute);

// Show the last list this device saw right away; showList refreshes it from the sheet.
if (hasSettings()) {
  loadPendingOps();
  var cachedItems = loadItemsCache();
  if (cachedItems) {
    items = applyPendingOpsToItems(cachedItems).map(function (item) {
      item._search = '';
      searchText(item);
      return item;
    });
    itemsLoaded = true;
  }
  try {
    var cachedCategories = JSON.parse(localStorage.getItem('mnemosyne.categoriesCache') || 'null');
    if (Array.isArray(cachedCategories)) categories = cachedCategories;
  } catch (err) {}
  loadLedgerCache();
}

window.addEventListener('online', function () { flushPendingOps(); flushLedgerPendingOps(); });
document.addEventListener('visibilitychange', function () {
  if (document.visibilityState === 'visible') {
    flushPendingOps();
    flushLedgerPendingOps();
  }
});

function processPendingShareIfAny() {
  if (pendingShare()) {
    setTimeout(function () {
      if (sessionStorage.getItem('mnemosyne.swReload') === '1') return;
      saveSharedNow();
    }, 0);
    return true;
  }
  return false;
}

if (!hasSettings()) {
  if (location.hash !== '#/settings') location.hash = '#/settings';
  else renderRoute();
} else if (!processPendingShareIfAny()) {
  if (!location.hash || location.hash === '#') {
    location.hash = '#/';
  } else {
    renderRoute();
  }
}
if (hasSettings() && pendingOps.length) {
  flushPendingOps();
  scheduleFlush();
}
if (hasSettings() && ledgerPendingOps.length) {
  flushLedgerPendingOps();
  scheduleLedgerFlush();
}

window.addEventListener('pageshow', function () {
  if (rememberShareFromLocation()) {
    if (!hasSettings()) {
      if (location.hash !== '#/settings') location.hash = '#/settings';
      else renderRoute();
    } else {
      processPendingShareIfAny();
    }
  }
});
