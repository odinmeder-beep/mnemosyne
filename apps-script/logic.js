/**
 * 純邏輯：判斷平台、讀取標題、列和資料的轉換、檢查金鑰。
 * 這個檔案不要呼叫試算表或 UrlFetchApp。Node 測試會直接載入它。
 * Apps Script 會把 var Mnemosyne 當成全域物件；其他檔案請用 Mnemosyne.函式名稱。
 */
var Mnemosyne = (function () {
  'use strict';

  var ITEMS_HEADERS = Object.freeze([
    'id',
    'url',
    'platform',
    'title',
    'summary',
    'note',
    'category',
    'tags',
    'createdAt',
    'updatedAt',
    'image',
  ]);

  var USER_FIELDS = Object.freeze([
    'url',
    'platform',
    'title',
    'summary',
    'note',
    'category',
    'tags',
  ]);

  var MAX_HTML_CHARS = 500000;
  var MAX_URL_LENGTH = 4096;

  // Threads returns og:title to preview crawlers and an empty shell to a browser UA.
  var FETCH_REQUEST = Object.freeze({
    userAgent: 'Twitterbot/1.0',
    accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
    acceptLanguage: 'zh-TW,zh;q=0.9,en;q=0.8',
  });

  var NAMED_ENTITIES = {
    nbsp: ' ',
    amp: '&',
    quot: '"',
    apos: "'",
    lt: '<',
    gt: '>',
  };

  function hostIs(hostname, domain) {
    return hostname === domain || hostname.endsWith('.' + domain);
  }

  // Apps Script V8 has no URL constructor. Parse http(s) links directly.
  function parseHttpUrl(input) {
    if (typeof input !== 'string') return null;
    var trimmed = input.trim();
    if (!trimmed || trimmed.length > MAX_URL_LENGTH) return null;
    if (/[\u0000-\u0020\u007f]/.test(trimmed)) return null;

    var match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(trimmed);
    if (!match) return null;

    var scheme = match[1].toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') return null;

    var authority = match[2];
    if (!authority) return null;
    var at = authority.lastIndexOf('@');
    var hostport = at === -1 ? authority : authority.slice(at + 1);
    if (!hostport || hostport.indexOf('[') !== -1 || hostport.indexOf(']') !== -1) return null;

    var hostname = hostport;
    var port = '';
    var colon = hostport.lastIndexOf(':');
    if (colon !== -1) {
      if (hostport.indexOf(':') !== colon) return null;
      hostname = hostport.slice(0, colon);
      port = hostport.slice(colon + 1);
      if (!/^\d+$/.test(port)) return null;
      var portNumber = parseInt(port, 10);
      if (portNumber < 0 || portNumber > 65535) return null;
      if ((scheme === 'https' && portNumber === 443) || (scheme === 'http' && portNumber === 80)) {
        port = '';
      } else {
        port = String(portNumber);
      }
    }

    hostname = hostname.toLowerCase();
    if (!hostname) return null;

    var pathname = match[3] || '';
    if (!pathname) pathname = '/';
    if (pathname.length > 1 && pathname.charAt(pathname.length - 1) === '/') {
      pathname = pathname.slice(0, -1);
    }

    return {
      href: scheme + '://' + hostname + (port ? ':' + port : '') + pathname + (match[4] || ''),
      hostname: hostname,
      pathname: pathname,
      search: match[4] || '',
      port: port,
    };
  }

  function detectPlatform(url) {
    var parsed = parseHttpUrl(url);
    if (!parsed) return 'web';
    var hostname = parsed.hostname.replace(/^www\./, '');
    if (hostIs(hostname, 'threads.net') || hostIs(hostname, 'threads.com')) return 'threads';
    if (hostIs(hostname, 'instagram.com') || hostIs(hostname, 'instagr.am')) return 'instagram';
    if (
      hostIs(hostname, 'facebook.com') ||
      hostIs(hostname, 'fb.com') ||
      hostIs(hostname, 'fb.watch') ||
      hostIs(hostname, 'fb.me')
    ) {
      return 'facebook';
    }
    if (hostIs(hostname, 'x.com') || hostIs(hostname, 'twitter.com')) return 'x';
    return 'web';
  }

  function normalizeUrl(input) {
    var parsed = parseHttpUrl(input);
    return parsed ? parsed.href : '';
  }

  var TRACKING_PARAMS = {
    fbclid: true,
    gclid: true,
    gclsrc: true,
    dclid: true,
    gbraid: true,
    wbraid: true,
    msclkid: true,
    twclid: true,
    ttclid: true,
    yclid: true,
    li_fat_id: true,
    mc_cid: true,
    mc_eid: true,
    _hsenc: true,
    _hsmi: true,
    mibextid: true,
    __cft__: true,
    __tn__: true,
    igsh: true,
    igshid: true,
    ig_rid: true,
    xmt: true,
    slof: true,
    si: true,
    ref: true,
    ref_src: true,
    ref_url: true,
    fb_ref: true,
    fb_source: true,
    _ga: true,
    _gl: true,
    srsltid: true,
    gad_source: true,
    gad_campaignid: true,
    vrfl: true,
    xtok: true,
  };

  var SOCIAL_TRACKING_PARAMS = {
    s: true,
    t: true,
    hl: true,
  };

  function decodeQueryName(name) {
    try {
      return decodeURIComponent(String(name).replace(/\+/g, ' '));
    } catch (err) {
      return String(name);
    }
  }

  function canonicalHost(hostname) {
    var h = String(hostname || '').toLowerCase();
    if (h.indexOf('www.') === 0) h = h.slice(4);
    if (h.indexOf('m.') === 0) {
      var afterM = h.slice(2);
      if (
        hostIs(afterM, 'threads.net') ||
        hostIs(afterM, 'threads.com') ||
        hostIs(afterM, 'instagram.com') ||
        hostIs(afterM, 'facebook.com') ||
        hostIs(afterM, 'fb.com') ||
        hostIs(afterM, 'x.com') ||
        hostIs(afterM, 'twitter.com')
      ) {
        h = afterM;
      }
    }
    if (h.indexOf('mobile.') === 0) {
      var afterMobile = h.slice(7);
      if (
        hostIs(afterMobile, 'twitter.com') ||
        hostIs(afterMobile, 'x.com') ||
        hostIs(afterMobile, 'facebook.com')
      ) {
        h = afterMobile;
      }
    }
    if (h === 'threads.com' || hostIs(h, 'threads.com')) {
      h = h === 'threads.com' ? 'threads.net' : h.slice(0, -'threads.com'.length) + 'threads.net';
    }
    if (h === 'twitter.com' || hostIs(h, 'twitter.com')) {
      h = h === 'twitter.com' ? 'x.com' : h.slice(0, -'twitter.com'.length) + 'x.com';
    }
    if (h === 'instagr.am' || hostIs(h, 'instagr.am')) {
      h = h === 'instagr.am' ? 'instagram.com' : h.slice(0, -'instagr.am'.length) + 'instagram.com';
    }
    if (h === 'fb.com' || hostIs(h, 'fb.com')) {
      h = h === 'fb.com' ? 'facebook.com' : h.slice(0, -'fb.com'.length) + 'facebook.com';
    }
    return h;
  }

  function isSocialCompareHost(host) {
    return (
      host === 'threads.net' ||
      hostIs(host, 'threads.net') ||
      host === 'instagram.com' ||
      hostIs(host, 'instagram.com') ||
      host === 'facebook.com' ||
      hostIs(host, 'facebook.com') ||
      host === 'x.com' ||
      hostIs(host, 'x.com')
    );
  }

  function isTrackingParam(name, host) {
    var n = decodeQueryName(name).toLowerCase();
    if (n.indexOf('utm_') === 0) return true;
    if (Object.prototype.hasOwnProperty.call(TRACKING_PARAMS, n)) return true;
    if (Object.prototype.hasOwnProperty.call(SOCIAL_TRACKING_PARAMS, n) && isSocialCompareHost(host)) {
      return true;
    }
    return false;
  }

  function filterSearch(search, host) {
    if (!search) return '';
    var raw = search.charAt(0) === '?' ? search.slice(1) : search;
    if (!raw) return '';
    var kept = [];
    var parts = raw.split('&');
    var i;
    for (i = 0; i < parts.length; i++) {
      if (!parts[i]) continue;
      var eq = parts[i].indexOf('=');
      var name = eq === -1 ? parts[i] : parts[i].slice(0, eq);
      var value = eq === -1 ? '' : parts[i].slice(eq + 1);
      if (isTrackingParam(name, host)) continue;
      kept.push({ raw: parts[i], name: name, value: value, sort: decodeQueryName(name).toLowerCase() });
    }
    kept.sort(function (a, b) {
      if (a.sort < b.sort) return -1;
      if (a.sort > b.sort) return 1;
      if (a.value < b.value) return -1;
      if (a.value > b.value) return 1;
      return 0;
    });
    if (!kept.length) return '';
    return '?' + kept.map(function (part) { return part.raw; }).join('&');
  }

  // Compare-only: does not change the URL that gets saved.
  function canonicalUrl(input) {
    var parsed = parseHttpUrl(input);
    if (!parsed) return '';
    var host = canonicalHost(parsed.hostname);
    var search = filterSearch(parsed.search, host);
    return 'https://' + host + (parsed.port ? ':' + parsed.port : '') + parsed.pathname + search;
  }

  function groupDuplicateItems(items) {
    var groups = {};
    var order = [];
    var list = items || [];
    var i;
    for (i = 0; i < list.length; i++) {
      var item = list[i];
      var key = canonicalUrl(item && item.url);
      if (!key) continue;
      if (!Object.prototype.hasOwnProperty.call(groups, key)) {
        groups[key] = [];
        order.push(key);
      }
      groups[key].push(item);
    }
    var result = [];
    for (i = 0; i < order.length; i++) {
      if (groups[order[i]].length > 1) result.push(groups[order[i]]);
    }
    return result;
  }

  function decodeHtmlEntities(text) {
    return String(text)
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/&#(\d+);/g, function (_, dec) {
        var code = Number(dec);
        if (!code || code > 0x10ffff) return _;
        return String.fromCodePoint(code);
      })
      .replace(/&#x([0-9a-f]+);/gi, function (_, hex) {
        var code = parseInt(hex, 16);
        if (!code || code > 0x10ffff) return _;
        return String.fromCodePoint(code);
      })
      .replace(/&([a-z]+);/gi, function (_, name) {
        var key = name.toLowerCase();
        return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, key) ? NAMED_ENTITIES[key] : _;
      })
      .replace(/\s+/g, ' ')
      .trim();
  }

  function readAttributes(tag) {
    var attrs = {};
    var start = tag.search(/\s/);
    if (start === -1) return attrs;
    var body = tag.slice(start).replace(/\/?\s*>$/, '');
    var re = /([^\s=\/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/g;
    var match;
    while ((match = re.exec(body))) {
      var key = match[1].toLowerCase();
      var value = match[2] != null ? match[2] : match[3] != null ? match[3] : match[4] || '';
      if (!Object.prototype.hasOwnProperty.call(attrs, key)) attrs[key] = value;
    }
    return attrs;
  }

  function readMetaContent(html, key) {
    var re = /<meta\b[^>]*>/gi;
    var wanted = key.toLowerCase();
    var match;
    while ((match = re.exec(html))) {
      var attrs = readAttributes(match[0]);
      var labels = [attrs.property, attrs.name, attrs.itemprop];
      var hit = false;
      for (var i = 0; i < labels.length; i++) {
        if (labels[i] && String(labels[i]).toLowerCase() === wanted) hit = true;
      }
      if (!hit) continue;
      var content = decodeHtmlEntities(attrs.content || '');
      if (content) return content;
    }
    return '';
  }

  function readTitleText(html) {
    var match = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
    if (!match) return '';
    return decodeHtmlEntities(match[1].replace(/<[^>]+>/g, ''));
  }

  function firstNonEmpty(values) {
    for (var i = 0; i < values.length; i++) {
      if (values[i]) return values[i];
    }
    return '';
  }

  function readLinkHref(html, relValue) {
    var re = /<link\b[^>]*>/gi;
    var wanted = relValue.toLowerCase();
    var match;
    while ((match = re.exec(html))) {
      var attrs = readAttributes(match[0]);
      var rel = String(attrs.rel || '').toLowerCase().split(/\s+/);
      var hit = false;
      for (var i = 0; i < rel.length; i++) {
        if (rel[i] === wanted) hit = true;
      }
      if (!hit) continue;
      var href = decodeHtmlEntities(attrs.href || '');
      if (href) return href;
    }
    return '';
  }

  function pageBase(pageUrl) {
    if (typeof pageUrl !== 'string') return null;
    var match = /^(https?):\/\/([^/?#]+)([^?#]*)/i.exec(pageUrl.trim());
    if (!match) return null;
    return { scheme: match[1].toLowerCase(), host: match[2], path: match[3] || '/' };
  }

  function resolveUrl(pageUrl, raw) {
    if (!raw || typeof raw !== 'string') return '';
    var ref = raw.trim();
    if (!ref || /[\u0000-\u001f\u007f]/.test(ref)) return '';
    if (/^https?:\/\//i.test(ref)) return ref;
    var base = pageBase(pageUrl);
    if (!base) return '';
    if (ref.indexOf('//') === 0) return base.scheme + ':' + ref;
    if (ref.charAt(0) === '/') return base.scheme + '://' + base.host + ref;
    if (ref.charAt(0) === '?' || ref.charAt(0) === '#') return '';
    var slash = base.path.lastIndexOf('/');
    var dir = slash >= 0 ? base.path.slice(0, slash + 1) : '/';
    var parts = (dir + ref).split('/');
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      if (parts[i] === '' || parts[i] === '.') {
        if (i === 0) out.push('');
        continue;
      }
      if (parts[i] === '..') {
        if (out.length > 1) out.pop();
        continue;
      }
      out.push(parts[i]);
    }
    var path = out.join('/');
    if (path.charAt(0) !== '/') path = '/' + path;
    return base.scheme + '://' + base.host + path;
  }

  function extractMeta(html, pageUrl) {
    var empty = { title: '', summary: '', image: '' };
    if (typeof html !== 'string' || !html) return empty;
    var source = html.length > MAX_HTML_CHARS ? html.slice(0, MAX_HTML_CHARS) : html;
    var imageRaw = firstNonEmpty([
      readMetaContent(source, 'og:image'),
      readMetaContent(source, 'twitter:image'),
      readLinkHref(source, 'image_src'),
    ]);
    return {
      title: firstNonEmpty([
        readMetaContent(source, 'og:title'),
        readMetaContent(source, 'twitter:title'),
        readTitleText(source),
      ]),
      summary: firstNonEmpty([
        readMetaContent(source, 'og:description'),
        readMetaContent(source, 'twitter:description'),
        readMetaContent(source, 'description'),
      ]),
      image: resolveUrl(pageUrl, imageRaw),
    };
  }

  function previewFromFetch(url, httpStatus, html) {
    var normalized = normalizeUrl(url);
    var preview = {
      url: normalized,
      platform: detectPlatform(normalized),
      title: '',
      summary: '',
      image: '',
      fetched: false,
    };
    if (!normalized) return preview;
    if (typeof httpStatus !== 'number' || httpStatus < 200 || httpStatus >= 300) return preview;
    var meta = extractMeta(html, typeof url === 'string' && url.trim() ? url.trim() : normalized);
    preview.title = meta.title;
    preview.summary = meta.summary;
    preview.image = meta.image;
    preview.fetched = true;
    return preview;
  }

  var CATEGORY_HEADERS = Object.freeze(['name', 'color', 'parent', 'createdAt']);

  var CATEGORY_COLORS = Object.freeze([
    '#e74c3c',
    '#e67e22',
    '#f1c40f',
    '#7cb342',
    '#2e7d32',
    '#00897b',
    '#3d8195',
    '#5dade2',
    '#2980b9',
    '#8e44ad',
    '#d81b60',
    '#f48fb1',
    '#90a4ae',
    '#b0bec5',
    '#37474f',
    '#1c1c1c',
  ]);

  function categoryColorAt(index) {
    var size = CATEGORY_COLORS.length;
    var n = Number(index);
    if (!n || n < 0) n = 0;
    return CATEGORY_COLORS[Math.floor(n) % size];
  }

  function parseCategoryList(value) {
    var pieces = [];
    if (Array.isArray(value)) {
      for (var i = 0; i < value.length; i++) pieces.push(value[i]);
    } else if (value != null && String(value).trim() !== '') {
      pieces.push(value);
    }
    var names = [];
    var seen = {};
    for (var p = 0; p < pieces.length; p++) {
      var parts = String(pieces[p] == null ? '' : pieces[p]).split(';');
      for (var j = 0; j < parts.length; j++) {
        var name = parts[j].trim();
        if (!name || seen[name]) continue;
        seen[name] = true;
        names.push(name);
      }
    }
    return names;
  }

  function serializeCategoryList(value) {
    return parseCategoryList(value).join('; ');
  }

  function distinctCategoryNames(items) {
    var seen = {};
    var names = [];
    var list = items || [];
    for (var i = 0; i < list.length; i++) {
      var raw = list[i] && list[i].category != null ? list[i].category : '';
      var parsed = parseCategoryList(raw);
      for (var n = 0; n < parsed.length; n++) {
        if (seen[parsed[n]]) continue;
        seen[parsed[n]] = true;
        names.push(parsed[n]);
      }
    }
    return names;
  }

  function seedCategories(items, existing, nowIso) {
    var have = {};
    var rows = existing || [];
    for (var i = 0; i < rows.length; i++) {
      var known = rows[i] && rows[i].name != null ? String(rows[i].name).trim() : '';
      if (known) have[known] = true;
    }
    var names = distinctCategoryNames(items);
    var created = [];
    var next = 0;
    for (var h = 0; h < rows.length; h++) {
      if (rows[h] && String(rows[h].name || '').trim()) next += 1;
    }
    for (var j = 0; j < names.length; j++) {
      if (have[names[j]]) continue;
      created.push({
        name: names[j],
        color: categoryColorAt(next),
        parent: '',
        createdAt: nowIso,
      });
      next += 1;
    }
    return created;
  }

  function duplicateCategory(categories, name) {
    var wanted = String(name || '').trim();
    if (!wanted) return false;
    var list = categories || [];
    for (var i = 0; i < list.length; i++) {
      var current = list[i] && list[i].name != null ? String(list[i].name).trim() : '';
      if (current === wanted) return true;
    }
    return false;
  }

  function validHexColor(value) {
    return /^#[0-9a-fA-F]{6}$/.test(String(value || '').trim());
  }

  function categoryDescendants(categories, root) {
    var children = {};
    var list = categories || [];
    for (var i = 0; i < list.length; i++) {
      var name = list[i] && list[i].name != null ? String(list[i].name).trim() : '';
      var parent = list[i] && list[i].parent != null ? String(list[i].parent).trim() : '';
      if (!name || !parent) continue;
      if (!children[parent]) children[parent] = [];
      children[parent].push(name);
    }
    var matched = {};
    var stack = [String(root || '').trim()];
    var guard = 0;
    while (stack.length && guard < 1000) {
      guard += 1;
      var current = stack.pop();
      if (!current || matched[current]) continue;
      matched[current] = true;
      var kids = children[current] || [];
      for (var k = 0; k < kids.length; k++) stack.push(kids[k]);
    }
    return matched;
  }

  function itemMatchesCategory(itemCategory, filterName, categories) {
    var filter = String(filterName || '').trim();
    var names = parseCategoryList(itemCategory);
    if (filter === '__none__') return names.length === 0;
    if (!filter) return true;
    var allowed = categoryDescendants(categories, filter);
    for (var i = 0; i < names.length; i++) {
      if (allowed[names[i]]) return true;
    }
    return false;
  }

  function planAddCategory(categories, input, nowIso) {
    var name = input && input.name != null ? String(input.name).trim() : '';
    if (!name) return { ok: false, error: 'bad_request' };
    var list = categories || [];
    if (duplicateCategory(list, name)) return { ok: false, error: 'duplicate' };
    var parent = input && input.parent != null ? String(input.parent).trim() : '';
    if (parent === name) return { ok: false, error: 'bad_request' };
    if (parent && !duplicateCategory(list, parent)) return { ok: false, error: 'bad_request' };
    var color = input && input.color != null ? String(input.color).trim() : '';
    if (!validHexColor(color)) color = categoryColorAt(list.length);
    else color = color.toLowerCase();
    return {
      ok: true,
      category: { name: name, color: color, parent: parent, createdAt: nowIso },
    };
  }

  function planUpdateCategory(categories, input) {
    var name = input && input.name != null ? String(input.name).trim() : '';
    if (!name) return { ok: false, error: 'bad_request' };
    var list = categories || [];
    var found = null;
    for (var i = 0; i < list.length; i++) {
      var current = list[i] && list[i].name != null ? String(list[i].name).trim() : '';
      if (current === name) found = list[i];
    }
    if (!found) return { ok: false, error: 'not_found' };
    var next = {
      name: name,
      color: found.color || '',
      parent: found.parent ? String(found.parent).trim() : '',
      createdAt: found.createdAt || '',
    };
    if (input.color != null) {
      var color = String(input.color).trim();
      if (!validHexColor(color)) return { ok: false, error: 'bad_request' };
      next.color = color.toLowerCase();
    }
    if (input.parent != null) {
      var parent = String(input.parent).trim();
      if (parent === name) return { ok: false, error: 'bad_request' };
      if (parent && !duplicateCategory(list, parent)) return { ok: false, error: 'bad_request' };
      var descendants = categoryDescendants(list, name);
      if (parent && descendants[parent]) return { ok: false, error: 'bad_request' };
      next.parent = parent;
    }
    return { ok: true, category: next };
  }

  function imageNeedsFetch(value) {
    return String(value == null ? '' : value).trim() === '';
  }

  function pickImageBackfill(entries, limit) {
    var n = Number(limit);
    if (!n || n < 1) n = 25;
    n = Math.floor(n);
    var batch = [];
    var pending = 0;
    var list = entries || [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i] && list[i].item ? list[i].item : list[i];
      if (!item || !imageNeedsFetch(item.image)) continue;
      pending += 1;
      if (batch.length < n) batch.push(list[i]);
    }
    return { batch: batch, remaining: pending - batch.length };
  }

  function parseTags(value) {
    if (Array.isArray(value)) {
      var fromList = [];
      for (var i = 0; i < value.length; i++) {
        var piece = String(value[i] == null ? '' : value[i]).trim();
        if (piece) fromList.push(piece);
      }
      return fromList;
    }
    if (value == null || value === '') return [];
    return String(value)
      .split(',')
      .map(function (part) {
        return part.trim();
      })
      .filter(Boolean);
  }

  function readTagsInput(value) {
    if (value == null || value === '') return { ok: true, value: [] };
    if (typeof value === 'string') return { ok: true, value: parseTags(value) };
    if (Array.isArray(value)) {
      var tags = [];
      for (var i = 0; i < value.length; i++) {
        if (typeof value[i] !== 'string') return { ok: false, value: [] };
        var parts = parseTags(value[i]);
        for (var j = 0; j < parts.length; j++) tags.push(parts[j]);
      }
      return { ok: true, value: tags };
    }
    return { ok: false, value: [] };
  }

  function serializeTags(value) {
    return parseTags(value).join(', ');
  }

  function cellToString(value) {
    if (value == null || value === '') return '';
    if (value instanceof Date) {
      if (Number.isNaN(value.getTime())) return '';
      return value.toISOString();
    }
    return String(value);
  }

  function rowToItem(row) {
    var source = row || [];
    var item = {};
    for (var i = 0; i < ITEMS_HEADERS.length; i++) {
      item[ITEMS_HEADERS[i]] = cellToString(source[i]);
    }
    item.tags = parseTags(item.tags);
    item.category = parseCategoryList(item.category);
    return item;
  }

  function itemToRow(item) {
    return ITEMS_HEADERS.map(function (key) {
      if (key === 'tags') return serializeTags(item.tags);
      if (key === 'category') return serializeCategoryList(item.category);
      var value = item[key];
      return value == null ? '' : String(value);
    });
  }

  function authorize(providedKey, expectedKey) {
    if (typeof expectedKey !== 'string' || expectedKey.length === 0) return false;
    if (typeof providedKey !== 'string') return false;
    if (providedKey.length !== expectedKey.length) return false;
    var diff = 0;
    for (var i = 0; i < expectedKey.length; i++) {
      diff |= providedKey.charCodeAt(i) ^ expectedKey.charCodeAt(i);
    }
    return diff === 0;
  }

  function readCategoryInput(value) {
    if (value == null || value === '') return { ok: true, value: [] };
    if (typeof value === 'string') return { ok: true, value: parseCategoryList(value) };
    if (Array.isArray(value)) {
      for (var i = 0; i < value.length; i++) {
        if (typeof value[i] !== 'string') return { ok: false, value: [] };
      }
      return { ok: true, value: parseCategoryList(value) };
    }
    return { ok: false, value: [] };
  }

  function readOptionalText(input, field) {
    if (!Object.prototype.hasOwnProperty.call(input, field) || input[field] == null) {
      return { ok: true, value: '' };
    }
    if (typeof input[field] !== 'string') return { ok: false, value: '' };
    return { ok: true, value: input[field].trim() };
  }

  function parseAddFields(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return { ok: false, error: 'bad_request' };
    }
    var url = normalizeUrl(input.url);
    if (!url) return { ok: false, error: 'invalid_url' };
    var note = readOptionalText(input, 'note');
    if (!note.ok) return { ok: false, error: 'bad_request' };
    var category = readCategoryInput(input.category);
    if (!category.ok) return { ok: false, error: 'bad_request' };
    var tags = readTagsInput(input.tags);
    if (!tags.ok) return { ok: false, error: 'bad_request' };
    var fields = {
      url: url,
      note: note.value,
      category: category.value,
      tags: tags.value,
    };
    // 沒帶 title、或只帶空白，就留給抓到的標題。帶了非空白字串才覆寫。
    if (Object.prototype.hasOwnProperty.call(input, 'title') && input.title != null) {
      if (typeof input.title !== 'string') return { ok: false, error: 'bad_request' };
      var clientTitle = input.title.trim();
      if (clientTitle) fields.title = clientTitle;
    }
    return { ok: true, fields: fields };
  }

  function buildNewItem(fields, fetched, nowIso, id) {
    var title = fetched && typeof fetched.title === 'string' ? fetched.title : '';
    if (fields && typeof fields.title === 'string' && fields.title.trim()) title = fields.title.trim();
    var summary = fetched && typeof fetched.summary === 'string' ? fetched.summary : '';
    var image = fetched && typeof fetched.image === 'string' ? fetched.image : '';
    return {
      id: id,
      url: fields.url,
      platform: detectPlatform(fields.url),
      title: title,
      summary: summary,
      note: fields.note,
      category: parseCategoryList(fields.category),
      tags: parseTags(fields.tags),
      createdAt: nowIso,
      updatedAt: nowIso,
      image: image,
    };
  }

  function cloneItem(item) {
    return {
      id: item.id,
      url: item.url,
      platform: item.platform,
      title: item.title,
      summary: item.summary,
      note: item.note,
      category: parseCategoryList(item.category),
      tags: parseTags(item.tags),
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      image: item.image == null ? '' : String(item.image),
    };
  }

  function applyUpdate(item, patch, nowIso) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return { ok: false, error: 'bad_request' };
    }
    var changes = {};
    var any = false;
    for (var i = 0; i < USER_FIELDS.length; i++) {
      var field = USER_FIELDS[i];
      if (!Object.prototype.hasOwnProperty.call(patch, field) || patch[field] == null) continue;
      any = true;
      if (field === 'url') {
        var url = normalizeUrl(patch.url);
        if (!url) return { ok: false, error: 'invalid_url' };
        changes.url = url;
      } else if (field === 'tags') {
        var tags = readTagsInput(patch.tags);
        if (!tags.ok) return { ok: false, error: 'bad_request' };
        changes.tags = tags.value;
      } else if (field === 'category') {
        var categories = readCategoryInput(patch.category);
        if (!categories.ok) return { ok: false, error: 'bad_request' };
        changes.category = categories.value;
      } else if (typeof patch[field] !== 'string') {
        return { ok: false, error: 'bad_request' };
      } else {
        changes[field] = patch[field].trim();
      }
    }
    if (!any) return { ok: false, error: 'bad_request' };

    var next = cloneItem(item);
    var keys = Object.keys(changes);
    for (var k = 0; k < keys.length; k++) next[keys[k]] = changes[keys[k]];
    if (
      Object.prototype.hasOwnProperty.call(changes, 'url') &&
      !Object.prototype.hasOwnProperty.call(changes, 'platform')
    ) {
      next.platform = detectPlatform(changes.url);
    }
    next.updatedAt = nowIso;
    return { ok: true, item: next };
  }

  function findDuplicate(items, url) {
    var target = canonicalUrl(url);
    if (!target) return null;
    for (var i = 0; i < items.length; i++) {
      if (canonicalUrl(items[i].url) === target) return items[i];
    }
    return null;
  }

  function sortNewestFirst(items) {
    return items.slice().sort(function (a, b) {
      if (a.createdAt !== b.createdAt) {
        if (!a.createdAt) return 1;
        if (!b.createdAt) return -1;
        return a.createdAt < b.createdAt ? 1 : -1;
      }
      if (a.updatedAt === b.updatedAt) return 0;
      if (!a.updatedAt) return 1;
      if (!b.updatedAt) return -1;
      return a.updatedAt < b.updatedAt ? 1 : -1;
    });
  }

  function planRenameCategory(categories, from, to) {
    var fromName = String(from || '').trim();
    var toName = String(to || '').trim();
    if (!fromName || !toName) return { ok: false, error: 'bad_request' };
    if (fromName === toName) return { ok: false, error: 'bad_request' };
    var list = categories || [];
    if (!duplicateCategory(list, fromName)) return { ok: false, error: 'not_found' };
    if (duplicateCategory(list, toName)) return { ok: false, error: 'duplicate' };
    var updated = [];
    var targetCategory = null;
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      var name = c.name === fromName ? toName : c.name;
      var parent = c.parent === fromName ? toName : (c.parent || '');
      var row = {
        name: name,
        color: c.color || '',
        parent: parent,
        createdAt: c.createdAt || '',
      };
      if (c.name === fromName) targetCategory = row;
      updated.push(row);
    }
    return { ok: true, categories: updated, category: targetCategory };
  }

  function planDeleteCategory(categories, name) {
    var targetName = String(name || '').trim();
    if (!targetName) return { ok: false, error: 'bad_request' };
    var list = categories || [];
    var found = null;
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].name || '').trim() === targetName) {
        found = list[i];
        break;
      }
    }
    if (!found) return { ok: false, error: 'not_found' };
    var fallbackParent = found.parent ? String(found.parent).trim() : '';
    var updated = [];
    for (var j = 0; j < list.length; j++) {
      var c = list[j];
      if (String(c.name || '').trim() === targetName) continue;
      var parent = String(c.parent || '').trim() === targetName ? fallbackParent : (c.parent || '');
      updated.push({
        name: c.name,
        color: c.color || '',
        parent: parent,
        createdAt: c.createdAt || '',
      });
    }
    return { ok: true, categories: updated, fallbackParent: fallbackParent };
  }

  function renameCategoryInItems(items, from, to, nowIso) {
    var fromName = String(from || '').trim();
    var toName = String(to || '').trim();
    if (!fromName || !toName) return { ok: false, error: 'bad_request' };
    if (fromName === toName) return { ok: false, error: 'bad_request' };
    var list = items || [];
    var changed = 0;
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var isRow = Array.isArray(item);
      var rawCat = isRow ? item[6] : (item ? item.category : '');
      var catNames = parseCategoryList(rawCat);
      var hasFrom = false;
      for (var j = 0; j < catNames.length; j++) {
        if (catNames[j] === fromName) {
          hasFrom = true;
          break;
        }
      }
      if (hasFrom) {
        var next = [];
        var seen = {};
        for (var k = 0; k < catNames.length; k++) {
          var n = catNames[k] === fromName ? toName : catNames[k];
          if (!seen[n]) {
            seen[n] = true;
            next.push(n);
          }
        }
        if (isRow) {
          item[6] = serializeCategoryList(next);
          if (nowIso && item.length > 9) item[9] = nowIso;
        } else if (item) {
          item.category = next;
          if (nowIso) item.updatedAt = nowIso;
        }
        changed += 1;
      }
    }
    return { ok: true, changed: changed, items: list };
  }

  function deleteCategoryFromItems(items, name, nowIso) {
    var targetName = String(name || '').trim();
    if (!targetName) return { ok: false, error: 'bad_request' };
    var list = items || [];
    var changed = 0;
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var isRow = Array.isArray(item);
      var rawCat = isRow ? item[6] : (item ? item.category : '');
      var catNames = parseCategoryList(rawCat);
      var hasTarget = false;
      for (var j = 0; j < catNames.length; j++) {
        if (catNames[j] === targetName) {
          hasTarget = true;
          break;
        }
      }
      if (hasTarget) {
        var next = [];
        for (var k = 0; k < catNames.length; k++) {
          if (catNames[k] !== targetName) next.push(catNames[k]);
        }
        if (isRow) {
          item[6] = serializeCategoryList(next);
          if (nowIso && item.length > 9) item[9] = nowIso;
        } else if (item) {
          item.category = next;
          if (nowIso) item.updatedAt = nowIso;
        }
        changed += 1;
      }
    }
    return { ok: true, changed: changed, items: list };
  }

  function renameTagInItems(items, from, to, nowIso) {
    var fromTag = String(from || '').trim();
    var toTag = String(to || '').trim();
    if (!fromTag || !toTag) return { ok: false, error: 'bad_request' };
    if (fromTag === toTag) return { ok: false, error: 'bad_request' };
    var list = items || [];
    var changed = 0;
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var isRow = Array.isArray(item);
      var rawTags = isRow ? item[7] : (item ? item.tags : '');
      var tagList = parseTags(rawTags);
      var hasFrom = false;
      for (var j = 0; j < tagList.length; j++) {
        if (tagList[j] === fromTag) {
          hasFrom = true;
          break;
        }
      }
      if (hasFrom) {
        var next = [];
        var seen = {};
        for (var k = 0; k < tagList.length; k++) {
          var t = tagList[k] === fromTag ? toTag : tagList[k];
          if (!seen[t]) {
            seen[t] = true;
            next.push(t);
          }
        }
        if (isRow) {
          item[7] = serializeTags(next);
          if (nowIso && item.length > 9) item[9] = nowIso;
        } else if (item) {
          item.tags = next;
          if (nowIso) item.updatedAt = nowIso;
        }
        changed += 1;
      }
    }
    return { ok: true, changed: changed, items: list };
  }

  function deleteTagFromItems(items, name, nowIso) {
    var targetTag = String(name || '').trim();
    if (!targetTag) return { ok: false, error: 'bad_request' };
    var list = items || [];
    var changed = 0;
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var isRow = Array.isArray(item);
      var rawTags = isRow ? item[7] : (item ? item.tags : '');
      var tagList = parseTags(rawTags);
      var hasTarget = false;
      for (var j = 0; j < tagList.length; j++) {
        if (tagList[j] === targetTag) {
          hasTarget = true;
          break;
        }
      }
      if (hasTarget) {
        var next = [];
        for (var k = 0; k < tagList.length; k++) {
          if (tagList[k] !== targetTag) next.push(tagList[k]);
        }
        if (isRow) {
          item[7] = serializeTags(next);
          if (nowIso && item.length > 9) item[9] = nowIso;
        } else if (item) {
          item.tags = next;
          if (nowIso) item.updatedAt = nowIso;
        }
        changed += 1;
      }
    }
    return { ok: true, changed: changed, items: list };
  }

  // ---- 自動分類 ----

  // A：用標題、摘要的字詞，跟各分類既有收藏常見的字詞比對，猜一個分類。
  // 不確定就回傳空字串。免費、不連網，跑一次只要幾毫秒。
  var GUESS_MIN_DF = 2;
  var GUESS_MIN_SCORE = 5;
  var GUESS_MARGIN = 2;

  function guessTokens(text) {
    var t = String(text == null ? '' : text).toLowerCase();
    t = t.replace(/https?:\/\/\S+/g, ' ');
    t = t.replace(/threads 上的[^（(]*[（(]@[^）)]*[）)]/g, ' ');
    t = t.replace(/[\w.]+\s*\(@[^)]*\)\s*on threads/g, ' ');
    t = t.replace(/在 instagram[:：]?/g, ' ').replace(/threads|instagram|facebook/g, ' ');
    var seen = {};
    var out = [];
    var re = /[\u3400-\u9fff]+|[a-z0-9][a-z0-9_.+#-]*/g;
    var m;
    while ((m = re.exec(t))) {
      var piece = m[0];
      if (/^[a-z0-9]/.test(piece)) {
        if (piece.length >= 2 && !seen[piece]) {
          seen[piece] = true;
          out.push(piece);
        }
      } else {
        for (var i = 0; i + 1 < piece.length; i++) {
          var gram = piece.slice(i, i + 2);
          if (!seen[gram]) {
            seen[gram] = true;
            out.push(gram);
          }
        }
      }
    }
    return out;
  }

  function guessCategory(items, text, categoryNames) {
    var allowed = {};
    var names = categoryNames || [];
    for (var a = 0; a < names.length; a++) allowed[String(names[a]).trim()] = true;
    var df = {};
    var perCat = {};
    var list = items || [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i] || {};
      var cats = parseCategoryList(item.category);
      if (!cats.length) continue;
      var tokens = guessTokens((item.title || '') + ' ' + (item.summary || ''));
      for (var t = 0; t < tokens.length; t++) df[tokens[t]] = (df[tokens[t]] || 0) + 1;
      for (var c = 0; c < cats.length; c++) {
        if (!allowed[cats[c]]) continue;
        if (!perCat[cats[c]]) perCat[cats[c]] = {};
        for (var u = 0; u < tokens.length; u++) {
          perCat[cats[c]][tokens[u]] = (perCat[cats[c]][tokens[u]] || 0) + 1;
        }
      }
    }
    var words = guessTokens(text);
    var score = {};
    var catNames = Object.keys(perCat);
    for (var w = 0; w < words.length; w++) {
      var d = df[words[w]];
      if (!d || d < GUESS_MIN_DF) continue;
      for (var n = 0; n < catNames.length; n++) {
        var k = perCat[catNames[n]][words[w]];
        if (!k) continue;
        var share = k / d;
        score[catNames[n]] = (score[catNames[n]] || 0) + share * share * Math.log(1 + d);
      }
    }
    var ranked = Object.keys(score).sort(function (x, y) { return score[y] - score[x]; });
    if (!ranked.length) return '';
    var top = ranked[0];
    var second = ranked[1] ? score[ranked[1]] : 0;
    if (score[top] < GUESS_MIN_SCORE || score[top] < second * GUESS_MARGIN) return '';
    return top;
  }

  // B：每天（或手動）請 Gemini 把「沒有分類」的收藏，從現有分類裡挑一個。
  var GEMINI_MODELS = Object.freeze(['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite']);
  var AUTO_BATCH_SIZE = 25;
  var AUTO_MAX_BATCHES = 4;
  var AUTO_MIN_CONFIDENCE = 0.7;
  var AUTO_SKIP_LIMIT = 300;

  function skipKey(item) {
    return String(item.id) + '@' + String(item.updatedAt || '');
  }

  // 只挑沒有分類、而且有標題或摘要可以參考的收藏。skipKeys 是之前問過但不確定的。
  function pickUncategorized(items, skipKeys, limit) {
    var skip = {};
    var skipList = skipKeys || [];
    for (var s = 0; s < skipList.length; s++) skip[skipList[s]] = true;
    var picked = [];
    var list = items || [];
    for (var i = 0; i < list.length && picked.length < limit; i++) {
      var item = list[i];
      if (!item || !item.id) continue;
      if (parseCategoryList(item.category).length) continue;
      if (!String(item.title || '').trim() && !String(item.summary || '').trim()) continue;
      if (skip[skipKey(item)]) continue;
      picked.push(item);
    }
    return picked;
  }

  function buildClassifyPrompt(batch, categoryNames) {
    var rows = [];
    for (var i = 0; i < batch.length; i++) {
      rows.push({
        n: i + 1,
        platform: String(batch[i].platform || ''),
        title: String(batch[i].title || '').slice(0, 120),
        summary: String(batch[i].summary || '').slice(0, 300),
      });
    }
    return (
      '你是收藏整理助手。下面是一批網路收藏，請替每一則從「分類清單」中挑出最適合的一個分類。\n' +
      '規則：\n' +
      '1. 只能使用分類清單裡的名稱，名稱要跟清單完全一樣。\n' +
      '2. 沒把握、看不出內容、或沒有適合的分類，category 填空字串 ""。不要自創分類。\n' +
      '3. 另外給 confidence（0 到 1 的數字）：內容明確屬於該分類才給 0.8 以上；只是勉強猜的給 0.5 以下；' +
      '只有短短幾個字、看不出在講什麼的，category 填空字串、confidence 給 0。\n' +
      '4. 每一則都要回覆，n 要對應收藏的編號。\n\n' +
      '分類清單：\n' + categoryNames.map(function (name) { return '- ' + name; }).join('\n') +
      '\n\n收藏：\n' + JSON.stringify(rows)
    );
  }

  function buildGeminiBody(prompt) {
    return {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0,
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              n: { type: 'INTEGER' },
              category: { type: 'STRING' },
              confidence: { type: 'NUMBER' },
            },
            required: ['n', 'category', 'confidence'],
          },
        },
      },
    };
  }

  function categoryMatchKey(name) {
    return String(name == null ? '' : name).replace(/[\s\u200d\ufe0f]/g, '');
  }

  function geminiText(response) {
    var cands = response && response.candidates;
    if (!cands || !cands.length || !cands[0] || !cands[0].content) return '';
    var parts = cands[0].content.parts || [];
    var text = '';
    for (var i = 0; i < parts.length; i++) {
      if (parts[i] && typeof parts[i].text === 'string') text += parts[i].text;
    }
    return text;
  }

  // 把 Gemini 的回覆變成「哪一則放哪個分類」。分類名不在清單內的、信心不夠的都當作不確定。
  function parseClassifyResponse(response, batch, categoryNames) {
    var text = geminiText(response);
    var data;
    try {
      data = JSON.parse(text);
    } catch (err) {
      return { ok: false, picks: [], unsure: [] };
    }
    if (data && !Array.isArray(data) && Array.isArray(data.results)) data = data.results;
    if (!Array.isArray(data)) return { ok: false, picks: [], unsure: [] };
    var canonical = {};
    for (var c = 0; c < categoryNames.length; c++) canonical[categoryMatchKey(categoryNames[c])] = categoryNames[c];
    var answered = {};
    var picks = [];
    for (var i = 0; i < data.length; i++) {
      var row = data[i];
      if (!row || typeof row !== 'object') continue;
      var n = Number(row.n);
      if (!isFinite(n) || n < 1 || n > batch.length || Math.floor(n) !== n) continue;
      if (answered[n]) continue;
      answered[n] = true;
      var name = typeof row.category === 'string' ? canonical[categoryMatchKey(row.category)] : '';
      var confidence = Number(row.confidence);
      if (!name || !isFinite(confidence) || confidence < AUTO_MIN_CONFIDENCE) continue;
      picks.push({ item: batch[n - 1], category: name });
    }
    var picked = {};
    for (var p = 0; p < picks.length; p++) picked[picks[p].item.id] = true;
    var unsure = [];
    for (var b = 0; b < batch.length; b++) {
      if (!picked[batch[b].id]) unsure.push(batch[b]);
    }
    return { ok: true, picks: picks, unsure: unsure };
  }

  var AUTO_CATEGORY_TAG = 'AI自動分類';

  function withAutoCategoryTag(tags) {
    var list = parseTags(tags);
    if (list.indexOf(AUTO_CATEGORY_TAG) === -1) list.push(AUTO_CATEGORY_TAG);
    return list;
  }

  // 只在這則還沒有分類時才寫入，不蓋掉你自己選的分類。同時加上「AI自動分類」標籤，已有的標籤會保留、不重複加。
  function applyAutoCategory(item, category, nowIso) {
    if (!item || parseCategoryList(item.category).length) return { ok: false, error: 'already_categorized' };
    return applyUpdate(item, { category: [category], tags: withAutoCategoryTag(item.tags) }, nowIso);
  }

  function mergeSkipKeys(existing, added) {
    var seen = {};
    var out = [];
    var all = (existing || []).concat(added || []);
    for (var i = 0; i < all.length; i++) {
      if (typeof all[i] !== 'string' || seen[all[i]]) continue;
      seen[all[i]] = true;
      out.push(all[i]);
    }
    if (out.length > AUTO_SKIP_LIMIT) out = out.slice(out.length - AUTO_SKIP_LIMIT);
    return out;
  }

  // ---- 記帳（只記支出）----

  var LEDGER_HEADERS = Object.freeze([
    'id',
    'amount',
    'category',
    'date',
    'note',
    'createdAt',
    'updatedAt',
    'invoiceNumber',
  ]);

  var LEDGER_CATEGORY_HEADERS = Object.freeze(['name', 'createdAt']);

  var DEFAULT_LEDGER_CATEGORIES = Object.freeze(['餐飲', '交通', '購物', '育兒', '娛樂', '其他']);

  var MAX_LEDGER_NOTE = 500;
  var MAX_LEDGER_CATEGORY = 40;
  var MAX_LEDGER_AMOUNT = 999999999;

  function parseLedgerAmount(value) {
    if (typeof value === 'number') {
      if (!isFinite(value) || Math.floor(value) !== value) return { ok: false };
      if (value < 1 || value > MAX_LEDGER_AMOUNT) return { ok: false };
      return { ok: true, value: value };
    }
    if (typeof value !== 'string') return { ok: false };
    var text = value.trim();
    if (!/^[1-9]\d*$/.test(text)) return { ok: false };
    var n = Number(text);
    if (!isFinite(n) || n > MAX_LEDGER_AMOUNT) return { ok: false };
    return { ok: true, value: n };
  }

  function parseLedgerDate(value) {
    if (typeof value !== 'string') return { ok: false };
    var text = value.trim();
    var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (!match) return { ok: false };
    var year = Number(match[1]);
    var month = Number(match[2]);
    var day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return { ok: false };
    var utc = new Date(Date.UTC(year, month - 1, day));
    if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== day) {
      return { ok: false };
    }
    return { ok: true, value: text };
  }

  function parseLedgerMonth(value) {
    if (typeof value !== 'string') return { ok: false };
    var text = value.trim();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(text)) return { ok: false };
    return { ok: true, value: text };
  }

  function parseLedgerCategoryName(value) {
    if (typeof value !== 'string') return { ok: false, value: '' };
    var name = value.trim();
    if (!name || name.length > MAX_LEDGER_CATEGORY) return { ok: false, value: '' };
    return { ok: true, value: name };
  }

  function parseLedgerNote(value) {
    if (value == null || value === '') return { ok: true, value: '' };
    if (typeof value !== 'string') return { ok: false, value: '' };
    var note = value.trim();
    if (note.length > MAX_LEDGER_NOTE) return { ok: false, value: '' };
    return { ok: true, value: note };
  }

  function ledgerCategoryNames(categories) {
    var names = [];
    var list = categories || [];
    for (var i = 0; i < list.length; i++) {
      var name = list[i] && list[i].name != null ? String(list[i].name).trim() : '';
      if (name) names.push(name);
    }
    return names;
  }

  function hasLedgerCategory(categories, name) {
    var wanted = String(name || '').trim();
    if (!wanted) return false;
    var names = ledgerCategoryNames(categories);
    for (var i = 0; i < names.length; i++) {
      if (names[i] === wanted) return true;
    }
    return false;
  }

  function seedLedgerCategories(existing, nowIso) {
    var have = {};
    var rows = existing || [];
    for (var i = 0; i < rows.length; i++) {
      var known = rows[i] && rows[i].name != null ? String(rows[i].name).trim() : '';
      if (known) have[known] = true;
    }
    if (rows.length) return [];
    var created = [];
    for (var j = 0; j < DEFAULT_LEDGER_CATEGORIES.length; j++) {
      created.push({ name: DEFAULT_LEDGER_CATEGORIES[j], createdAt: nowIso });
    }
    return created;
  }

  function parseAddExpense(input, categories) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return { ok: false, error: 'bad_request' };
    }
    var amount = parseLedgerAmount(input.amount);
    if (!amount.ok) return { ok: false, error: 'bad_request' };
    var date = parseLedgerDate(input.date);
    if (!date.ok) return { ok: false, error: 'bad_request' };
    var category = parseLedgerCategoryName(input.category);
    if (!category.ok) return { ok: false, error: 'bad_request' };
    if (categories && categories.length && !hasLedgerCategory(categories, category.value)) {
      return { ok: false, error: 'bad_request' };
    }
    var note = parseLedgerNote(input.note);
    if (!note.ok) return { ok: false, error: 'bad_request' };
    var invoice = parseInvoiceNumber(input.invoiceNumber);
    if (!invoice.ok) return { ok: false, error: 'bad_request' };
    return {
      ok: true,
      fields: {
        amount: amount.value,
        category: category.value,
        date: date.value,
        note: note.value,
        invoiceNumber: invoice.value,
      },
    };
  }

  function buildNewExpense(fields, nowIso, id) {
    return {
      id: id,
      amount: fields.amount,
      category: fields.category,
      date: fields.date,
      note: fields.note || '',
      createdAt: nowIso,
      updatedAt: nowIso,
      invoiceNumber: fields.invoiceNumber || '',
    };
  }

  function cloneExpense(expense) {
    return {
      id: expense.id,
      amount: Number(expense.amount) || 0,
      category: expense.category == null ? '' : String(expense.category),
      date: expense.date == null ? '' : String(expense.date),
      note: expense.note == null ? '' : String(expense.note),
      createdAt: expense.createdAt == null ? '' : String(expense.createdAt),
      updatedAt: expense.updatedAt == null ? '' : String(expense.updatedAt),
      invoiceNumber: expense.invoiceNumber == null ? '' : String(expense.invoiceNumber),
    };
  }

  function applyExpenseUpdate(expense, patch, nowIso, categories) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return { ok: false, error: 'bad_request' };
    }
    var next = cloneExpense(expense);
    var any = false;
    if (Object.prototype.hasOwnProperty.call(patch, 'amount') && patch.amount != null) {
      var amount = parseLedgerAmount(patch.amount);
      if (!amount.ok) return { ok: false, error: 'bad_request' };
      next.amount = amount.value;
      any = true;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'date') && patch.date != null) {
      var date = parseLedgerDate(patch.date);
      if (!date.ok) return { ok: false, error: 'bad_request' };
      next.date = date.value;
      any = true;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'category') && patch.category != null) {
      var category = parseLedgerCategoryName(patch.category);
      if (!category.ok) return { ok: false, error: 'bad_request' };
      if (categories && categories.length && !hasLedgerCategory(categories, category.value)) {
        return { ok: false, error: 'bad_request' };
      }
      next.category = category.value;
      any = true;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'note') && patch.note != null) {
      var note = parseLedgerNote(patch.note);
      if (!note.ok) return { ok: false, error: 'bad_request' };
      next.note = note.value;
      any = true;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'invoiceNumber') && patch.invoiceNumber != null) {
      var invoice = parseInvoiceNumber(patch.invoiceNumber);
      if (!invoice.ok) return { ok: false, error: 'bad_request' };
      next.invoiceNumber = invoice.value;
      any = true;
    }
    if (!any) return { ok: false, error: 'bad_request' };
    next.updatedAt = nowIso;
    return { ok: true, expense: next };
  }

  function rowToExpense(row) {
    var source = row || [];
    var amount = parseLedgerAmount(cellToString(source[1]));
    return {
      id: cellToString(source[0]),
      amount: amount.ok ? amount.value : 0,
      category: cellToString(source[2]),
      date: cellToString(source[3]),
      note: cellToString(source[4]),
      createdAt: cellToString(source[5]),
      updatedAt: cellToString(source[6]),
      invoiceNumber: cellToString(source[7]),
    };
  }

  function expenseToRow(expense) {
    return LEDGER_HEADERS.map(function (key) {
      var value = expense[key];
      return value == null ? '' : String(value);
    });
  }

  function sortExpensesNewestFirst(expenses) {
    var list = (expenses || []).slice();
    list.sort(function (a, b) {
      var dateA = String(a && a.date || '');
      var dateB = String(b && b.date || '');
      if (dateA !== dateB) return dateA < dateB ? 1 : -1;
      var createdA = String(a && a.createdAt || '');
      var createdB = String(b && b.createdAt || '');
      if (createdA !== createdB) return createdA < createdB ? 1 : -1;
      var idA = String(a && a.id || '');
      var idB = String(b && b.id || '');
      if (idA === idB) return 0;
      return idA < idB ? 1 : -1;
    });
    return list;
  }

  function expensesInMonth(expenses, month) {
    var prefix = String(month || '');
    var list = [];
    var all = expenses || [];
    for (var i = 0; i < all.length; i++) {
      var date = all[i] && all[i].date != null ? String(all[i].date) : '';
      if (date.slice(0, 7) === prefix) list.push(all[i]);
    }
    return list;
  }

  function sumExpenseAmounts(expenses) {
    var total = 0;
    var list = expenses || [];
    for (var i = 0; i < list.length; i++) {
      var amount = Number(list[i] && list[i].amount);
      if (isFinite(amount) && amount > 0) total += Math.floor(amount);
    }
    return total;
  }

  function groupExpensesByDay(expenses) {
    var sorted = sortExpensesNewestFirst(expenses);
    var groups = [];
    var current = null;
    for (var i = 0; i < sorted.length; i++) {
      var date = String(sorted[i].date || '');
      if (!current || current.date !== date) {
        current = { date: date, expenses: [], total: 0 };
        groups.push(current);
      }
      current.expenses.push(sorted[i]);
      current.total += Number(sorted[i].amount) || 0;
    }
    return groups;
  }

  function categorySubtotals(expenses) {
    var totals = {};
    var order = [];
    var list = expenses || [];
    for (var i = 0; i < list.length; i++) {
      var name = list[i] && list[i].category != null ? String(list[i].category).trim() : '';
      if (!name) name = '其他';
      if (!Object.prototype.hasOwnProperty.call(totals, name)) {
        totals[name] = 0;
        order.push(name);
      }
      totals[name] += Number(list[i].amount) || 0;
    }
    order.sort(function (a, b) {
      if (totals[b] !== totals[a]) return totals[b] - totals[a];
      return a < b ? -1 : 1;
    });
    return order.map(function (name) {
      return { category: name, total: totals[name] };
    });
  }

  function planAddLedgerCategory(categories, input, nowIso) {
    var parsed = parseLedgerCategoryName(input && input.name);
    if (!parsed.ok) return { ok: false, error: 'bad_request' };
    if (hasLedgerCategory(categories, parsed.value)) return { ok: false, error: 'duplicate' };
    return { ok: true, category: { name: parsed.value, createdAt: nowIso } };
  }

  function planRenameLedgerCategory(categories, from, to) {
    var source = parseLedgerCategoryName(from);
    var target = parseLedgerCategoryName(to);
    if (!source.ok || !target.ok) return { ok: false, error: 'bad_request' };
    if (!hasLedgerCategory(categories, source.value)) return { ok: false, error: 'not_found' };
    if (source.value !== target.value && hasLedgerCategory(categories, target.value)) {
      return { ok: false, error: 'duplicate' };
    }
    var next = [];
    var list = categories || [];
    var renamed = null;
    for (var i = 0; i < list.length; i++) {
      var name = list[i] && list[i].name != null ? String(list[i].name).trim() : '';
      if (!name) continue;
      if (name === source.value) {
        renamed = { name: target.value, createdAt: list[i].createdAt || '' };
        next.push(renamed);
      } else {
        next.push({ name: name, createdAt: list[i].createdAt || '' });
      }
    }
    return { ok: true, categories: next, category: renamed, from: source.value, to: target.value };
  }

  function planDeleteLedgerCategory(categories, name) {
    var parsed = parseLedgerCategoryName(name);
    if (!parsed.ok) return { ok: false, error: 'bad_request' };
    if (!hasLedgerCategory(categories, parsed.value)) return { ok: false, error: 'not_found' };
    var next = [];
    var list = categories || [];
    for (var i = 0; i < list.length; i++) {
      var current = list[i] && list[i].name != null ? String(list[i].name).trim() : '';
      if (!current || current === parsed.value) continue;
      next.push({ name: current, createdAt: list[i].createdAt || '' });
    }
    if (!next.length) return { ok: false, error: 'bad_request' };
    return { ok: true, categories: next, name: parsed.value };
  }

  function renameLedgerCategoryInExpenses(rows, from, to, nowIso) {
    var source = String(from || '').trim();
    var target = String(to || '').trim();
    var changed = 0;
    var list = rows || [];
    var categoryIndex = LEDGER_HEADERS.indexOf('category');
    var updatedIndex = LEDGER_HEADERS.indexOf('updatedAt');
    for (var i = 0; i < list.length; i++) {
      var row = list[i];
      if (!row) continue;
      if (String(row[categoryIndex] || '').trim() !== source) continue;
      row[categoryIndex] = target;
      row[updatedIndex] = nowIso;
      changed += 1;
    }
    return { ok: true, changed: changed };
  }

  function fallbackLedgerCategory(categories, deletedName) {
    if (hasLedgerCategory(categories, '其他') && deletedName !== '其他') return '其他';
    var names = ledgerCategoryNames(categories);
    return names.length ? names[0] : '';
  }

  function reassignDeletedLedgerCategory(rows, deletedName, fallback, nowIso) {
    var source = String(deletedName || '').trim();
    var target = String(fallback || '').trim();
    var changed = 0;
    var list = rows || [];
    var categoryIndex = LEDGER_HEADERS.indexOf('category');
    var updatedIndex = LEDGER_HEADERS.indexOf('updatedAt');
    if (!target) return { ok: false, error: 'bad_request', changed: 0 };
    for (var i = 0; i < list.length; i++) {
      var row = list[i];
      if (!row) continue;
      if (String(row[categoryIndex] || '').trim() !== source) continue;
      row[categoryIndex] = target;
      row[updatedIndex] = nowIso;
      changed += 1;
    }
    return { ok: true, changed: changed };
  }

  function parseInvoiceNumber(value) {
    if (value == null || value === '') return { ok: true, value: '' };
    if (typeof value !== 'string' && typeof value !== 'number') return { ok: false, value: '' };
    var text = String(value).trim().toUpperCase();
    if (!text) return { ok: true, value: '' };
    if (!/^[A-Z]{2}\d{8}$/.test(text)) return { ok: false, value: '' };
    return { ok: true, value: text };
  }

  function findDuplicateInvoice(expenses, invoiceNumber, exceptId) {
    var wanted = parseInvoiceNumber(invoiceNumber);
    if (!wanted.ok || !wanted.value) return null;
    var skip = exceptId == null ? '' : String(exceptId);
    var list = expenses || [];
    for (var i = 0; i < list.length; i++) {
      var row = list[i];
      if (!row) continue;
      if (skip && String(row.id) === skip) continue;
      var current = parseInvoiceNumber(row.invoiceNumber);
      if (current.ok && current.value === wanted.value) return row;
    }
    return null;
  }

  function parseHexAmount(hex) {
    var text = String(hex || '').trim();
    if (!/^[0-9A-Fa-f]{8}$/.test(text)) return null;
    var n = parseInt(text, 16);
    if (!isFinite(n) || n < 0) return null;
    return n;
  }

  function rocDateToIso(roc) {
    var text = String(roc || '').trim();
    if (!/^\d{7}$/.test(text)) return '';
    var year = Number(text.slice(0, 3)) + 1911;
    var month = text.slice(3, 5);
    var day = text.slice(5, 7);
    var parsed = parseLedgerDate(year + '-' + month + '-' + day);
    return parsed.ok ? parsed.value : '';
  }

  function bytesFromBinary(bytes) {
    if (!bytes) return null;
    if (typeof Uint8Array !== 'undefined' && bytes instanceof Uint8Array) return bytes;
    if (Array.isArray(bytes)) {
      var out = [];
      for (var i = 0; i < bytes.length; i++) out.push(bytes[i] & 255);
      return out;
    }
    return null;
  }

  function decodeBytes(bytes, encoding) {
    var data = bytesFromBinary(bytes);
    if (!data || typeof TextDecoder === 'undefined') return '';
    try {
      return new TextDecoder(encoding).decode(data instanceof Uint8Array ? data : Uint8Array.from(data));
    } catch (err) {
      return '';
    }
  }

  function latin1BytesFromString(text) {
    var out = [];
    var source = String(text || '');
    for (var i = 0; i < source.length; i++) {
      var code = source.charCodeAt(i);
      if (code > 255) return null;
      out.push(code);
    }
    return out;
  }

  function looksLikeItemText(text) {
    var value = String(text || '');
    if (!value) return false;
    if (/[\u4e00-\u9fff]/.test(value)) return true;
    return /:[0-9.]+:[0-9.]+/.test(value);
  }

  function decodeBase64ToBytes(text) {
    var raw = String(text || '').replace(/\s+/g, '');
    if (!raw) return null;
    try {
      if (typeof Buffer !== 'undefined') {
        var buf = Buffer.from(raw, 'base64');
        var arr = [];
        for (var i = 0; i < buf.length; i++) arr.push(buf[i]);
        return arr;
      }
    } catch (err) {}
    try {
      if (typeof atob === 'function') {
        var bin = atob(raw);
        var bytes = [];
        for (var j = 0; j < bin.length; j++) bytes.push(bin.charCodeAt(j) & 255);
        return bytes;
      }
    } catch (err2) {}
    return null;
  }

  function decodeInvoiceItemText(encoding, text, bytes) {
    var flag = String(encoding || '');
    var payload = String(text || '');
    if (flag === '2') {
      var decodedBytes = decodeBase64ToBytes(payload);
      if (!decodedBytes) return { ok: false, text: '' };
      var utf8 = decodeBytes(decodedBytes, 'utf-8');
      if (looksLikeItemText(utf8) || utf8) return { ok: true, text: utf8 };
      var big5 = decodeBytes(decodedBytes, 'big5');
      if (big5) return { ok: true, text: big5 };
      return { ok: false, text: '' };
    }
    if (flag === '0') {
      if (bytes) {
        var fromBytes = decodeBytes(bytes, 'big5');
        if (fromBytes) return { ok: true, text: fromBytes };
      }
      if (looksLikeItemText(payload) && /[\u4e00-\u9fff]/.test(payload)) return { ok: true, text: payload };
      var latin1 = latin1BytesFromString(payload);
      if (latin1) {
        var recovered = decodeBytes(latin1, 'big5');
        if (recovered) return { ok: true, text: recovered };
      }
      if (looksLikeItemText(payload)) return { ok: true, text: payload };
      return { ok: false, text: '' };
    }
    if (bytes && flag === '1') {
      var utf = decodeBytes(bytes, 'utf-8');
      if (utf) return { ok: true, text: utf };
    }
    if (payload) return { ok: true, text: payload };
    return { ok: true, text: '' };
  }

  function parseItemTriples(text) {
    var parts = String(text || '').split(':');
    var items = [];
    for (var i = 0; i + 2 < parts.length; i += 3) {
      var name = String(parts[i] || '').trim();
      if (!name) continue;
      items.push({
        name: name,
        quantity: String(parts[i + 1] || '').trim(),
        unitPrice: String(parts[i + 2] || '').trim(),
      });
    }
    return items;
  }

  function formatEInvoiceNote(items) {
    var list = items || [];
    var bits = [];
    for (var i = 0; i < list.length; i++) {
      var name = list[i] && list[i].name ? String(list[i].name).trim() : '';
      if (!name) continue;
      var qty = String(list[i].quantity || '').trim();
      if (qty && qty !== '1' && qty !== '1.0') bits.push(name + '×' + qty.replace(/\.0+$/, ''));
      else bits.push(name);
    }
    var note = bits.join('、');
    if (note.length > MAX_LEDGER_NOTE) note = note.slice(0, MAX_LEDGER_NOTE);
    return note;
  }

  var LEDGER_CATEGORY_RULES = [
    { category: '餐飲', words: ['便當', '飯糰', '御飯糰', '飯', '麵', '咖啡', '拿鐵', '飲料', '茶', '奶茶', '早餐', '午餐', '晚餐', '小吃', '漢堡', '水餃'] },
    { category: '交通', words: ['汽油', '加油', '停車', '捷運', '高鐵', '台鐵', '火車', '計程車', '客運', '悠遊卡'] },
    { category: '育兒', words: ['尿布', '奶粉', '奶瓶', '濕紙巾'] },
    { category: '娛樂', words: ['電影', '遊戲', '門票', '展覽'] },
    { category: '購物', words: ['洗衣', '清潔', '電池', '乾電池', '口罩', '牛奶', '衛生紙'] },
  ];

  function guessLedgerCategory(itemNames, categories) {
    var names = [];
    var source = itemNames || [];
    for (var i = 0; i < source.length; i++) {
      var name = typeof source[i] === 'string' ? source[i] : (source[i] && source[i].name);
      if (name) names.push(String(name));
    }
    var text = names.join(' ');
    var available = {};
    var cats = categories || [];
    for (var c = 0; c < cats.length; c++) {
      var catName = cats[c] && cats[c].name != null ? String(cats[c].name).trim() : String(cats[c] || '').trim();
      if (catName) available[catName] = true;
    }
    for (var r = 0; r < LEDGER_CATEGORY_RULES.length; r++) {
      var rule = LEDGER_CATEGORY_RULES[r];
      if (cats.length && !available[rule.category]) continue;
      for (var w = 0; w < rule.words.length; w++) {
        if (text.indexOf(rule.words[w]) !== -1) return rule.category;
      }
    }
    if (!cats.length || available['其他']) return '其他';
    return cats[0] && cats[0].name ? String(cats[0].name) : '其他';
  }

  function splitLeftQr(text) {
    var raw = String(text || '');
    if (raw.length < 77) return null;
    return {
      invoiceNumber: raw.slice(0, 10),
      rocDate: raw.slice(10, 17),
      randomCode: raw.slice(17, 21),
      salesHex: raw.slice(21, 29),
      totalHex: raw.slice(29, 37),
      buyerId: raw.slice(37, 45),
      sellerId: raw.slice(45, 53),
      encryption: raw.slice(53, 77),
      rest: raw.slice(77),
    };
  }

  function parseLeftRest(rest) {
    var text = String(rest || '');
    if (text.charAt(0) === ':') text = text.slice(1);
    var parts = text.split(':');
    return {
      custom: parts[0] || '',
      recordedCount: parts[1] || '',
      totalCount: parts[2] || '',
      encoding: parts[3] || '',
      itemText: parts.slice(4).join(':'),
    };
  }

  function finishEInvoiceParse(base) {
    var decoded = decodeInvoiceItemText(base.encoding, base.itemPayload, base.itemBytes);
    var items = decoded.ok ? parseItemTriples(decoded.text) : [];
    return {
      ok: true,
      side: 'left',
      invoiceNumber: base.invoiceNumber,
      date: base.date,
      randomCode: base.randomCode,
      salesAmount: base.salesAmount,
      totalAmount: base.totalAmount,
      buyerId: base.buyerId,
      sellerId: base.sellerId,
      encoding: base.encoding,
      recordedCount: Number(base.recordedCount) || 0,
      totalCount: Number(base.totalCount) || 0,
      items: items,
      itemsDecoded: decoded.ok && (items.length > 0 || !base.itemPayload),
      itemPayload: base.itemPayload,
      itemBytes: base.itemBytes || null,
      note: formatEInvoiceNote(items),
      needsRightQr: (Number(base.recordedCount) || 0) > items.length,
    };
  }

  function parseEInvoiceLeftQr(text, bytes) {
    var raw = String(text || '').replace(/^\uFEFF/, '');
    if (raw.indexOf('**') === 0) return { ok: false, error: 'right_qr' };
    var fields = splitLeftQr(raw);
    if (!fields) return { ok: false, error: 'bad_qr' };
    var invoice = parseInvoiceNumber(fields.invoiceNumber);
    var date = rocDateToIso(fields.rocDate);
    var total = parseHexAmount(fields.totalHex);
    if (!invoice.ok || !invoice.value || !date || total == null || total < 1) {
      return { ok: false, error: 'bad_qr' };
    }
    var rest = parseLeftRest(fields.rest);
    var itemBytes = null;
    if (bytes && rest.encoding !== '2') {
      var all = bytesFromBinary(bytes);
      if (all && all.length > 77) {
        // Item bytes start after the encoding flag and the colon that follows it.
        var rawBytes = all;
        var colonCount = 0;
        var start = 77;
        for (var i = 77; i < rawBytes.length; i++) {
          if (rawBytes[i] === 58) {
            colonCount += 1;
            if (colonCount === 5) {
              start = i + 1;
              break;
            }
          }
        }
        itemBytes = Array.prototype.slice.call(rawBytes, start);
      }
    }
    return finishEInvoiceParse({
      invoiceNumber: invoice.value,
      date: date,
      randomCode: fields.randomCode,
      salesAmount: parseHexAmount(fields.salesHex),
      totalAmount: total,
      buyerId: fields.buyerId,
      sellerId: fields.sellerId,
      encoding: rest.encoding,
      recordedCount: rest.recordedCount,
      totalCount: rest.totalCount,
      itemPayload: rest.itemText,
      itemBytes: itemBytes,
    });
  }

  function applyEInvoiceRightQr(parsed, text, bytes) {
    if (!parsed || !parsed.ok) return { ok: false, error: 'need_left_qr' };
    var raw = String(text || '');
    if (raw.indexOf('**') !== 0) return { ok: false, error: 'bad_qr' };
    var payload = raw.slice(2);
    var nextPayload = String(parsed.itemPayload || '') + payload;
    var nextBytes = null;
    if (parsed.encoding !== '2') {
      var leftBytes = bytesFromBinary(parsed.itemBytes) || [];
      var rightBytes = bytesFromBinary(bytes);
      if (rightBytes && rightBytes.length > 2) {
        nextBytes = Array.prototype.slice.call(leftBytes).concat(Array.prototype.slice.call(rightBytes, 2));
      } else if (leftBytes.length) {
        nextBytes = Array.prototype.slice.call(leftBytes);
      }
    }
    return finishEInvoiceParse({
      invoiceNumber: parsed.invoiceNumber,
      date: parsed.date,
      randomCode: parsed.randomCode,
      salesAmount: parsed.salesAmount,
      totalAmount: parsed.totalAmount,
      buyerId: parsed.buyerId,
      sellerId: parsed.sellerId,
      encoding: parsed.encoding,
      recordedCount: parsed.recordedCount,
      totalCount: parsed.totalCount,
      itemPayload: nextPayload,
      itemBytes: nextBytes,
    });
  }

  return {
    ITEMS_HEADERS: ITEMS_HEADERS,
    USER_FIELDS: USER_FIELDS,
    MAX_HTML_CHARS: MAX_HTML_CHARS,
    FETCH_REQUEST: FETCH_REQUEST,
    detectPlatform: detectPlatform,
    normalizeUrl: normalizeUrl,
    canonicalUrl: canonicalUrl,
    groupDuplicateItems: groupDuplicateItems,
    extractMeta: extractMeta,
    previewFromFetch: previewFromFetch,
    pickImageBackfill: pickImageBackfill,
    CATEGORY_HEADERS: CATEGORY_HEADERS,
    CATEGORY_COLORS: CATEGORY_COLORS,
    parseCategoryList: parseCategoryList,
    serializeCategoryList: serializeCategoryList,
    seedCategories: seedCategories,
    duplicateCategory: duplicateCategory,
    itemMatchesCategory: itemMatchesCategory,
    planAddCategory: planAddCategory,
    planUpdateCategory: planUpdateCategory,
    parseTags: parseTags,
    serializeTags: serializeTags,
    rowToItem: rowToItem,
    itemToRow: itemToRow,
    authorize: authorize,
    parseAddFields: parseAddFields,
    buildNewItem: buildNewItem,
    applyUpdate: applyUpdate,
    findDuplicate: findDuplicate,
    sortNewestFirst: sortNewestFirst,
    planRenameCategory: planRenameCategory,
    planDeleteCategory: planDeleteCategory,
    renameCategoryInItems: renameCategoryInItems,
    deleteCategoryFromItems: deleteCategoryFromItems,
    renameTagInItems: renameTagInItems,
    deleteTagFromItems: deleteTagFromItems,
    guessCategory: guessCategory,
    GEMINI_MODELS: GEMINI_MODELS,
    AUTO_BATCH_SIZE: AUTO_BATCH_SIZE,
    AUTO_MAX_BATCHES: AUTO_MAX_BATCHES,
    AUTO_MIN_CONFIDENCE: AUTO_MIN_CONFIDENCE,
    skipKey: skipKey,
    pickUncategorized: pickUncategorized,
    buildClassifyPrompt: buildClassifyPrompt,
    buildGeminiBody: buildGeminiBody,
    parseClassifyResponse: parseClassifyResponse,
    AUTO_CATEGORY_TAG: AUTO_CATEGORY_TAG,
    withAutoCategoryTag: withAutoCategoryTag,
    applyAutoCategory: applyAutoCategory,
    mergeSkipKeys: mergeSkipKeys,
    LEDGER_HEADERS: LEDGER_HEADERS,
    LEDGER_CATEGORY_HEADERS: LEDGER_CATEGORY_HEADERS,
    DEFAULT_LEDGER_CATEGORIES: DEFAULT_LEDGER_CATEGORIES,
    parseLedgerAmount: parseLedgerAmount,
    parseLedgerDate: parseLedgerDate,
    parseLedgerMonth: parseLedgerMonth,
    seedLedgerCategories: seedLedgerCategories,
    parseAddExpense: parseAddExpense,
    buildNewExpense: buildNewExpense,
    applyExpenseUpdate: applyExpenseUpdate,
    rowToExpense: rowToExpense,
    expenseToRow: expenseToRow,
    sortExpensesNewestFirst: sortExpensesNewestFirst,
    expensesInMonth: expensesInMonth,
    sumExpenseAmounts: sumExpenseAmounts,
    groupExpensesByDay: groupExpensesByDay,
    categorySubtotals: categorySubtotals,
    planAddLedgerCategory: planAddLedgerCategory,
    planRenameLedgerCategory: planRenameLedgerCategory,
    planDeleteLedgerCategory: planDeleteLedgerCategory,
    renameLedgerCategoryInExpenses: renameLedgerCategoryInExpenses,
    fallbackLedgerCategory: fallbackLedgerCategory,
    reassignDeletedLedgerCategory: reassignDeletedLedgerCategory,
    hasLedgerCategory: hasLedgerCategory,
    parseInvoiceNumber: parseInvoiceNumber,
    findDuplicateInvoice: findDuplicateInvoice,
    parseEInvoiceLeftQr: parseEInvoiceLeftQr,
    applyEInvoiceRightQr: applyEInvoiceRightQr,
    formatEInvoiceNote: formatEInvoiceNote,
    guessLedgerCategory: guessLedgerCategory,
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Mnemosyne;
}
