/**
 * Run: node --test apps-script/logic.test.js
 * URL is removed first. Apps Script V8 has no URL global, and these tests
 * must fail if parsing starts calling it again.
 */
delete globalThis.URL;

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const logic = require('./logic.js');

const NOW = '2026-01-01T00:00:00.000Z';
const LATER = '2026-02-01T00:00:00.000Z';

function sampleItem(overrides) {
  return Object.assign(
    {
      id: 'id-1',
      url: 'https://example.com/a',
      platform: 'web',
      title: 'Title',
      summary: 'Summary',
      note: '',
      category: [],
      tags: ['news'],
      createdAt: NOW,
      updatedAt: NOW,
      image: '',
    },
    overrides || {}
  );
}

test('parsing runs with the URL global removed', () => {
  assert.equal(typeof URL, 'undefined');
  assert.equal(logic.normalizeUrl('https://www.bbc.com/news'), 'https://www.bbc.com/news');
  assert.equal(logic.detectPlatform('https://www.bbc.com/news'), 'web');
  assert.equal(logic.normalizeUrl('https://www.bbc.com:443/news/'), 'https://www.bbc.com/news');
  assert.equal(logic.normalizeUrl('https://example.com:8443/a/'), 'https://example.com:8443/a');
  assert.equal(logic.normalizeUrl('https://example.com?q=1#section'), 'https://example.com/?q=1');
});

test('detectPlatform maps hosts and leaves everything else as web', () => {
  const cases = [
    ['https://www.threads.net/@someone/post/abc', 'threads'],
    ['https://threads.net/@someone', 'threads'],
    ['https://www.threads.com/@someone/post/abc', 'threads'],
    ['https://threads.com.evil.example/', 'web'],
    ['https://www.instagram.com/p/abc/', 'instagram'],
    ['https://instagr.am/p/abc', 'instagram'],
    ['https://m.facebook.com/story.php?id=1', 'facebook'],
    ['https://fb.com/page', 'facebook'],
    ['https://www.fb.watch/abc', 'facebook'],
    ['https://fb.me/abc', 'facebook'],
    ['https://x.com/user/status/1', 'x'],
    ['https://twitter.com/user/status/1', 'x'],
    ['https://mobile.twitter.com/user', 'x'],
    ['https://www.example.com/twitter.com', 'web'],
    ['https://nottwitter.com/x', 'web'],
    ['https://twitter.com.evil.example/', 'web'],
    ['https://example.com/path', 'web'],
    ['javascript:alert(1)', 'web'],
    ['', 'web'],
    [null, 'web'],
  ];
  for (const [url, platform] of cases) {
    assert.equal(logic.detectPlatform(url), platform, String(url));
  }
});

test('normalizeUrl canonicalizes http(s) links and rejects the rest', () => {
  assert.equal(logic.normalizeUrl(' https://Example.com/a/ '), 'https://example.com/a');
  assert.equal(logic.normalizeUrl('https://example.com'), 'https://example.com/');
  assert.equal(logic.normalizeUrl('https://example.com/'), 'https://example.com/');
  assert.equal(logic.normalizeUrl('https://example.com/a/#section'), 'https://example.com/a');
  assert.equal(logic.normalizeUrl('https://example.com/a/?q=1'), 'https://example.com/a?q=1');
  assert.equal(logic.normalizeUrl('https://user:secret@example.com/a'), 'https://example.com/a');
  assert.equal(logic.normalizeUrl('HTTPS://X.COM/Ab'), 'https://x.com/Ab');
  assert.equal(logic.normalizeUrl('javascript:alert(1)'), '');
  assert.equal(logic.normalizeUrl('ftp://example.com/a'), '');
  assert.equal(logic.normalizeUrl(''), '');
  assert.equal(logic.normalizeUrl('not a url'), '');
  assert.equal(logic.normalizeUrl('https://example.com/' + 'a'.repeat(5000)), '');
});

test('extractMeta prefers Open Graph, then Twitter, then title and description', () => {
  const full = `
    <html><head>
      <title>Title Tag</title>
      <meta name="description" content="meta desc">
      <meta name="twitter:title" content="twitter title">
      <meta name="twitter:description" content="twitter desc">
      <meta property="og:site_name" content="Site Name">
      <meta property="og:title" content="og title">
      <meta property="og:description" content="og desc">
    </head></html>`;
  assert.deepEqual(logic.extractMeta(full), { title: 'og title', summary: 'og desc', image: '' });

  const swapped = '<meta content="Swapped &amp; ready" property="og:title"><meta content="Desc &#39;here&#39;" property="og:description">';
  assert.deepEqual(logic.extractMeta(swapped), { title: 'Swapped & ready', summary: "Desc 'here'", image: '' });

  const quoted = "<meta property='og:title' content='Single &quot;Q&quot;'>";
  assert.equal(logic.extractMeta(quoted).title, 'Single "Q"');

  const embedded = '<meta property="og:title" content="hello name=description">';
  assert.equal(logic.extractMeta(embedded).title, 'hello name=description');

  const threadsStyle =
    '<meta property="og:title" content="Instagram&#xff08;&#064;instagram&#xff09; &#x2022; Threads&#xff0c;&#x66a2;&#x6240;&#x6b32;&#x8a00;">';
  assert.equal(logic.extractMeta(threadsStyle).title, 'Instagram（@instagram） • Threads，暢所欲言');

  const multiline = '<meta\n  property="og:title"\n  content="Multi line">';
  assert.equal(logic.extractMeta(multiline).title, 'Multi line');

  const twitterOnly = '<meta name="twitter:title" content="T"><meta name="twitter:description" content="D"><title>Other</title>';
  assert.deepEqual(logic.extractMeta(twitterOnly), { title: 'T', summary: 'D', image: '' });

  const fallback = '<html><head><title>  Foo\n  &amp; Bar  </title><meta name="description" content="About"></head></html>';
  assert.deepEqual(logic.extractMeta(fallback), { title: 'Foo & Bar', summary: 'About', image: '' });

  const emptyOg = '<meta property="og:title" content=""><meta property="og:title" content="Second"><title>Tag</title>';
  assert.equal(logic.extractMeta(emptyOg).title, 'Second');

  assert.deepEqual(logic.extractMeta(''), { title: '', summary: '', image: '' });
  assert.deepEqual(logic.extractMeta(null), { title: '', summary: '', image: '' });
  assert.deepEqual(logic.extractMeta('<html><<not really'), { title: '', summary: '', image: '' });
});

test('extractMeta reads og:image, then twitter:image, then image_src', () => {
  const page = 'https://example.com/news/story';
  assert.equal(
    logic.extractMeta('<meta property="og:image" content="https://cdn.example/og.jpg">', page).image,
    'https://cdn.example/og.jpg'
  );
  assert.equal(
    logic.extractMeta('<meta name="twitter:image" content="https://cdn.example/tw.jpg">', page).image,
    'https://cdn.example/tw.jpg'
  );
  assert.equal(
    logic.extractMeta(
      '<meta property="og:image" content="https://cdn.example/og.jpg"><meta name="twitter:image" content="https://cdn.example/tw.jpg">',
      page
    ).image,
    'https://cdn.example/og.jpg'
  );
  assert.equal(
    logic.extractMeta('<meta property="og:image" content="/images/pic.jpg">', page).image,
    'https://example.com/images/pic.jpg'
  );
  assert.equal(
    logic.extractMeta('<meta property="og:image" content="images/pic.jpg">', page).image,
    'https://example.com/news/images/pic.jpg'
  );
  assert.equal(
    logic.extractMeta('<link rel="image_src" href="//cdn.example/x.jpg">', page).image,
    'https://cdn.example/x.jpg'
  );
  assert.equal(logic.extractMeta('<title>No image</title>', page).image, '');
});

test('pickImageBackfill skips saved images and the empty marker', () => {
  const entries = [
    { item: { id: 'a', image: '' } },
    { item: { id: 'b', image: '  ' } },
    { item: { id: 'c', image: '-' } },
    { item: { id: 'd', image: 'https://cdn.example/a.jpg' } },
    { item: { id: 'e', image: '' } },
  ];
  const plan = logic.pickImageBackfill(entries, 1);
  assert.equal(plan.batch.length, 1);
  assert.equal(plan.batch[0].item.id, 'a');
  assert.equal(plan.remaining, 2);
  assert.equal(logic.pickImageBackfill(entries).batch.length, 3);
});

test('extractMeta ignores markup past the scan window', () => {
  const pad = 'x'.repeat(logic.MAX_HTML_CHARS);
  assert.equal(logic.extractMeta(pad + '<title>Too Late</title>').title, '');
  assert.equal(logic.extractMeta('<title>Early</title>' + pad).title, 'Early');
});

test('previewFromFetch keeps platform and blanks meta when the fetch fails', () => {
  const html = '<meta property="og:title" content="Headline"><meta property="og:description" content="Deck">';
  assert.deepEqual(logic.previewFromFetch('https://x.com/post/1', 200, html), {
    url: 'https://x.com/post/1',
    platform: 'x',
    title: 'Headline',
    summary: 'Deck',
    image: '',
    fetched: true,
  });
  assert.deepEqual(logic.previewFromFetch('https://www.threads.net/@a/post/b/', 403, html), {
    url: 'https://www.threads.net/@a/post/b',
    platform: 'threads',
    title: '',
    summary: '',
    image: '',
    fetched: false,
  });
  const titleOnly = logic.previewFromFetch('https://example.com/story', 200, '<title>Example Domain</title>');
  assert.equal(titleOnly.title, 'Example Domain');
  assert.equal(titleOnly.summary, '');
  assert.equal(titleOnly.fetched, true);
  assert.equal(logic.previewFromFetch('https://example.com', 200, '').fetched, true);
  assert.equal(logic.previewFromFetch('https://example.com', 0, html).fetched, false);
  assert.equal(logic.previewFromFetch('notaurl', 200, html).url, '');
});

test('rowToItem and itemToRow round-trip tags and ISO times', () => {
  const item = sampleItem({ tags: ['hello world', 'later'] });
  const row = logic.itemToRow(item);
  assert.deepEqual(row, [
    'id-1',
    'https://example.com/a',
    'web',
    'Title',
    'Summary',
    '',
    '',
    'hello world, later',
    NOW,
    NOW,
    '',
  ]);
  assert.deepEqual(logic.rowToItem(row), item);

  const fromSheet = logic.rowToItem([
    'id-2',
    'https://example.com/b',
    'web',
    'T',
    'S',
    'N',
    'C',
    'a, b',
    new Date('2026-01-02T03:04:05.000Z'),
    new Date('2026-01-02T04:00:00.000Z'),
  ]);
  assert.equal(fromSheet.createdAt, '2026-01-02T03:04:05.000Z');
  assert.equal(fromSheet.updatedAt, '2026-01-02T04:00:00.000Z');
  assert.deepEqual(fromSheet.tags, ['a', 'b']);
  assert.deepEqual(fromSheet.category, ['C']);
  assert.equal(logic.rowToItem(['only-id']).url, '');
  assert.deepEqual(logic.parseTags('a,b'), ['a', 'b']);
  assert.equal(logic.serializeTags(['a', 'b']), 'a, b');

  const multi = sampleItem({ category: ['好吃的😋', 'AI的👩‍💻'] });
  const multiRow = logic.itemToRow(multi);
  assert.equal(multiRow[6], '好吃的😋; AI的👩‍💻');
  assert.deepEqual(logic.rowToItem(multiRow).category, ['好吃的😋', 'AI的👩‍💻']);
  const updated = logic.applyUpdate(multi, { category: '景點的🌸; 好吃的😋 ; 好吃的😋' }, LATER);
  assert.equal(updated.ok, true);
  assert.deepEqual(updated.item.category, ['景點的🌸', '好吃的😋']);
  assert.equal(logic.itemToRow(updated.item)[6], '景點的🌸; 好吃的😋');
  assert.equal(logic.applyUpdate(multi, { category: 1 }, LATER).error, 'bad_request');
  assert.deepEqual(logic.applyUpdate(multi, { category: ['AI的👩‍💻', '好笑的😄'] }, LATER).item.category, ['AI的👩‍💻', '好笑的😄']);
});

test('authorize accepts only an exact configured key', () => {
  assert.equal(logic.authorize('correct-horse', 'correct-horse'), true);
  assert.equal(logic.authorize('correct-horsE', 'correct-horse'), false);
  assert.equal(logic.authorize('nope', 'correct-horse'), false);
  assert.equal(logic.authorize('', ''), false);
  assert.equal(logic.authorize('correct-horse', ''), false);
  assert.equal(logic.authorize('', 'correct-horse'), false);
  assert.equal(logic.authorize(null, 'correct-horse'), false);
  assert.equal(logic.authorize(undefined, null), false);
});

test('parseAddFields and buildNewItem fill platform, tags, and blank meta', () => {
  const parsed = logic.parseAddFields({
    url: 'https://twitter.com/a/status/1/',
    note: '  later  ',
    tags: ['閱讀', 'news, later'],
  });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.fields.url, 'https://twitter.com/a/status/1');
  assert.equal(parsed.fields.note, 'later');
  assert.deepEqual(parsed.fields.category, []);
  assert.deepEqual(parsed.fields.tags, ['閱讀', 'news', 'later']);

  const item = logic.buildNewItem(parsed.fields, { title: '', summary: '' }, NOW, 'uuid-1');
  assert.equal(item.platform, 'x');
  assert.equal(item.title, '');
  assert.equal(item.summary, '');
  assert.equal(item.image, '');
  assert.equal(item.createdAt, NOW);
  assert.equal(item.updatedAt, NOW);
  assert.deepEqual(item.tags, ['閱讀', 'news', 'later']);

  assert.equal(logic.parseAddFields({ url: 'https://example.com', note: 1 }).error, 'bad_request');
  assert.equal(logic.parseAddFields({ url: 'https://example.com', tags: [1] }).error, 'bad_request');
  assert.equal(logic.parseAddFields({ url: 'ftp://example.com' }).error, 'invalid_url');
  assert.equal(logic.parseAddFields({}).error, 'invalid_url');
});

test('add stores an optional client title and still uses the fetched summary and image', () => {
  const withTitle = logic.parseAddFields({
    url: 'https://example.com/a',
    title: '  分頁標題  ',
    note: 'n',
  });
  assert.equal(withTitle.ok, true);
  assert.equal(withTitle.fields.title, '分頁標題');
  const stored = logic.buildNewItem(
    withTitle.fields,
    { title: '抓到的標題', summary: '抓到的摘要', image: 'https://cdn.example/a.jpg' },
    NOW,
    'uuid-2'
  );
  assert.equal(stored.title, '分頁標題');
  assert.equal(stored.summary, '抓到的摘要');
  assert.equal(stored.image, 'https://cdn.example/a.jpg');
  assert.equal(stored.note, 'n');

  const omitted = logic.parseAddFields({ url: 'https://example.com/b' });
  assert.equal(Object.prototype.hasOwnProperty.call(omitted.fields, 'title'), false);
  assert.equal(
    logic.buildNewItem(omitted.fields, { title: '抓到的標題', summary: '摘要', image: 'https://cdn.example/b.jpg' }, NOW, 'uuid-3').title,
    '抓到的標題'
  );

  const blank = logic.parseAddFields({ url: 'https://example.com/c', title: '   ' });
  assert.equal(Object.prototype.hasOwnProperty.call(blank.fields, 'title'), false);
  assert.equal(
    logic.buildNewItem(blank.fields, { title: '抓到的標題', summary: '', image: '' }, NOW, 'uuid-4').title,
    '抓到的標題'
  );
  assert.equal(logic.parseAddFields({ url: 'https://example.com/d', title: null }).fields.title, undefined);
  assert.equal(logic.parseAddFields({ url: 'https://example.com/e', title: 1 }).error, 'bad_request');
});

test('findDuplicate matches normalized URLs', () => {
  const items = [sampleItem({ url: 'https://example.com/a' })];
  assert.equal(logic.findDuplicate(items, 'https://example.com/a/').id, 'id-1');
  assert.equal(logic.findDuplicate(items, 'https://example.com/a#x').id, 'id-1');
  assert.equal(logic.findDuplicate(items, 'https://example.com/b'), null);
  assert.equal(logic.findDuplicate(items, 'not a url'), null);
});

test('canonicalUrl treats tracking and host aliases as the same page', () => {
  const same = [
    [
      'https://www.threads.com/@abi55676/post/DVfdV5-k0vG',
      'http://threads.net/@abi55676/post/DVfdV5-k0vG/',
      'https://www.threads.com/@abi55676/post/DVfdV5-k0vG?hl=zh-tw',
      'https://www.threads.com/@abi55676/post/DVfdV5-k0vG?xmt=AQG0cA36nMx#frag',
    ],
    [
      'https://www.instagram.com/reel/De6tpUviAvr/',
      'https://m.instagram.com/reel/De6tpUviAvr/?vrfl=aWpxaDJudjIyamF0',
      'https://www.instagram.com/reel/De6tpUviAvr/?igsh=abc&igshid=def',
    ],
    [
      'https://www.facebook.com/share/p/abc123/',
      'https://m.facebook.com/share/p/abc123/?mibextid=wwXIfr',
      'https://fb.com/share/p/abc123/?fbclid=IwAR123',
    ],
    [
      'https://x.com/user/status/12345',
      'https://twitter.com/user/status/12345?s=20&t=abc',
      'https://mobile.twitter.com/user/status/12345/',
    ],
    [
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      'http://youtube.com/watch?v=dQw4w9WgXcQ&si=ShareTracking',
      'https://www.youtube.com/watch?si=xxx&v=dQw4w9WgXcQ',
    ],
    [
      'https://example.com/a',
      'http://www.example.com/a/',
      'https://example.com/a?utm_source=x&utm_medium=social',
      'https://example.com/a?fbclid=IwAR#section',
    ],
  ];
  for (const group of same) {
    const keys = group.map((url) => logic.canonicalUrl(url));
    for (const key of keys) {
      assert.ok(key, group[0]);
      assert.equal(key, keys[0], `${group[0]} vs key`);
    }
  }
});

test('canonicalUrl keeps meaningful query params and does not merge different pages', () => {
  const different = [
    ['https://www.youtube.com/watch?v=aaaa', 'https://www.youtube.com/watch?v=bbbb'],
    ['https://www.youtube.com/watch?v=aaaa&t=30', 'https://www.youtube.com/watch?v=aaaa&t=60'],
    ['https://www.facebook.com/photo?fbid=111&set=pcb.1', 'https://www.facebook.com/photo?fbid=222&set=pcb.1'],
    ['https://www.facebook.com/story.php?story_fbid=1&id=9', 'https://www.facebook.com/story.php?story_fbid=2&id=9'],
    ['https://www.threads.com/@a/post/AAA', 'https://www.threads.com/@a/post/BBB'],
    ['https://www.instagram.com/p/AAAA/', 'https://www.instagram.com/p/BBBB/'],
    ['https://example.com/path?q=1', 'https://example.com/path?q=2'],
    ['https://m.wikipedia.org/wiki/Tea', 'https://www.wikipedia.org/wiki/Tea'],
    ['https://youtu.be/dQw4w9WgXcQ', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
  ];
  for (const [a, b] of different) {
    const left = logic.canonicalUrl(a);
    const right = logic.canonicalUrl(b);
    assert.ok(left && right, a);
    assert.notEqual(left, right, `${a} should not match ${b}`);
  }
  assert.equal(logic.canonicalUrl('javascript:alert(1)'), '');
  assert.equal(logic.canonicalUrl('not a url'), '');

  // Saved URL itself is unchanged by parseAddFields except existing normalizeUrl rules.
  const added = logic.parseAddFields({ url: 'https://www.threads.com/@user/post/Abc?utm_source=x' });
  assert.equal(added.ok, true);
  assert.equal(added.fields.url, 'https://www.threads.com/@user/post/Abc?utm_source=x');
});

test('findDuplicate and groupDuplicateItems use canonical comparison', () => {
  const items = [
    sampleItem({ id: 'id-1', url: 'https://www.threads.com/@abi55676/post/DVfdV5-k0vG' }),
    sampleItem({ id: 'id-2', url: 'https://www.threads.com/@abi55676/post/DVfdV5-k0vG?hl=zh-tw' }),
    sampleItem({ id: 'id-3', url: 'https://example.com/other' }),
  ];
  assert.equal(logic.findDuplicate(items, 'http://threads.net/@abi55676/post/DVfdV5-k0vG?xmt=1').id, 'id-1');
  const groups = logic.groupDuplicateItems(items);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].map((item) => item.id), ['id-1', 'id-2']);
  assert.equal(logic.groupDuplicateItems(items.slice(2)).length, 0);
});

test('applyUpdate edits provided user fields and bumps updatedAt', () => {
  const original = sampleItem();
  const renamed = logic.applyUpdate(original, { note: '  keep  ', tags: 'a, b' }, LATER);
  assert.equal(renamed.ok, true);
  assert.equal(renamed.item.note, 'keep');
  assert.deepEqual(renamed.item.tags, ['a', 'b']);
  assert.equal(renamed.item.createdAt, NOW);
  assert.equal(renamed.item.updatedAt, LATER);
  assert.equal(renamed.item.id, 'id-1');
  assert.equal(original.note, '');
  assert.deepEqual(original.tags, ['news']);

  const moved = logic.applyUpdate(original, { url: 'https://www.instagram.com/p/abc/' }, LATER);
  assert.equal(moved.item.url, 'https://www.instagram.com/p/abc');
  assert.equal(moved.item.platform, 'instagram');

  const forced = logic.applyUpdate(original, { url: 'https://x.com/a', platform: 'web' }, LATER);
  assert.equal(forced.item.platform, 'web');

  const ignored = logic.applyUpdate(original, { id: 'other', createdAt: LATER, note: 'x' }, LATER);
  assert.equal(ignored.item.id, 'id-1');
  assert.equal(ignored.item.createdAt, NOW);

  assert.equal(logic.applyUpdate(original, { url: 'nope' }, LATER).error, 'invalid_url');
  assert.equal(original.url, 'https://example.com/a');
  assert.equal(logic.applyUpdate(original, { action: 'update', id: 'id-1' }, LATER).error, 'bad_request');
  assert.equal(logic.applyUpdate(original, { title: 1 }, LATER).error, 'bad_request');
  assert.deepEqual(logic.applyUpdate(original, { tags: [] }, LATER).item.tags, []);
});

test('sortNewestFirst orders by createdAt without mutating the input', () => {
  const items = [
    sampleItem({ id: 'old', createdAt: '2026-01-01T00:00:00.000Z' }),
    sampleItem({ id: 'new', createdAt: '2026-03-01T00:00:00.000Z' }),
    sampleItem({ id: 'mid', createdAt: '2026-02-01T00:00:00.000Z', updatedAt: '2026-02-02T00:00:00.000Z' }),
    sampleItem({ id: 'blank', createdAt: '' }),
  ];
  const sorted = logic.sortNewestFirst(items);
  assert.deepEqual(sorted.map((item) => item.id), ['new', 'mid', 'old', 'blank']);
  assert.equal(items[0].id, 'old');
});

test('seedCategories keeps distinct item categories and skips names that exist', () => {
  const items = [
    { category: 'AI的👩‍💻' },
    { category: ' AI的👩‍💻 ' },
    { category: '' },
    { category: '  ' },
    { category: '好笑的😄' },
    { category: '好吃的😋' },
    { category: '景點的🌸; 好吃的😋' },
  ];
  const seeded = logic.seedCategories(items, [{ name: '好笑的😄', color: '#111111', parent: '', createdAt: NOW }], NOW);
  assert.deepEqual(seeded.map((row) => row.name), ['AI的👩‍💻', '好吃的😋', '景點的🌸']);
  assert.equal(seeded[0].color, logic.CATEGORY_COLORS[1]);
  assert.equal(seeded[0].parent, '');
  assert.equal(seeded[0].createdAt, NOW);
  assert.equal(logic.seedCategories([{ category: '' }], [], NOW).length, 0);
});

test('planAddCategory rejects duplicate names and unknown parents', () => {
  const existing = [{ name: 'AI的👩‍💻', color: '#3d8195', parent: '', createdAt: NOW }];
  assert.equal(logic.duplicateCategory(existing, ' AI的👩‍💻 '), true);
  assert.equal(logic.duplicateCategory(existing, '其他'), false);
  assert.equal(logic.planAddCategory(existing, { name: 'AI的👩‍💻', color: '#112233' }, LATER).error, 'duplicate');
  assert.equal(logic.planAddCategory(existing, { name: '  ', color: '#112233' }, LATER).error, 'bad_request');
  assert.equal(logic.planAddCategory(existing, { name: '新分類', parent: '沒有', color: '#112233' }, LATER).error, 'bad_request');
  const created = logic.planAddCategory(existing, { name: '新分類', parent: 'AI的👩‍💻', color: '#3D8195' }, LATER);
  assert.equal(created.ok, true);
  assert.equal(created.category.color, '#3d8195');
  assert.equal(created.category.parent, 'AI的👩‍💻');
});

test('itemMatchesCategory includes child categories and planUpdateCategory blocks cycles', () => {
  const categories = [
    { name: '食物', parent: '' },
    { name: '好吃的😋', parent: '食物' },
    { name: '拉麵', parent: '好吃的😋' },
    { name: '景點的🌸', parent: '' },
  ];
  assert.equal(logic.itemMatchesCategory('好吃的😋', '食物', categories), true);
  assert.equal(logic.itemMatchesCategory('拉麵', '食物', categories), true);
  assert.equal(logic.itemMatchesCategory('拉麵', '好吃的😋', categories), true);
  assert.equal(logic.itemMatchesCategory('景點的🌸', '食物', categories), false);
  assert.equal(logic.itemMatchesCategory('景點的🌸; 拉麵', '食物', categories), true);
  assert.equal(logic.itemMatchesCategory('景點的🌸; 其他', '食物', categories), false);
  assert.deepEqual(logic.parseCategoryList(' AI的👩‍💻; 好笑的😄 ; AI的👩‍💻 '), ['AI的👩‍💻', '好笑的😄']);
  assert.equal(logic.serializeCategoryList(['AI的👩‍💻', '好笑的😄']), 'AI的👩‍💻; 好笑的😄');
  assert.equal(logic.serializeCategoryList('好笑的😄; AI的👩‍💻'), '好笑的😄; AI的👩‍💻');
  assert.equal(logic.itemMatchesCategory('食物', '食物', categories), true);
  assert.equal(logic.itemMatchesCategory('', '__none__', categories), true);
  assert.equal(logic.itemMatchesCategory('食物', '__none__', categories), false);
  assert.equal(logic.planUpdateCategory(categories, { name: '食物', parent: '拉麵' }).error, 'bad_request');
  assert.equal(logic.planUpdateCategory(categories, { name: '景點的🌸', color: '#112233' }).category.color, '#112233');
});

test('planRenameCategory and renameCategoryInItems update names, parents, and items with deduplication', () => {
  const categories = [
    { name: '食物', color: '#e74c3c', parent: '', createdAt: NOW },
    { name: '拉麵', color: '#e67e22', parent: '食物', createdAt: NOW },
    { name: '景點', color: '#3d8195', parent: '', createdAt: NOW },
  ];
  assert.equal(logic.planRenameCategory(categories, '', '美食').error, 'bad_request');
  assert.equal(logic.planRenameCategory(categories, '食物', '食物').error, 'bad_request');
  assert.equal(logic.planRenameCategory(categories, '沒有', '美食').error, 'not_found');
  assert.equal(logic.planRenameCategory(categories, '食物', '拉麵').error, 'duplicate');

  const renamed = logic.planRenameCategory(categories, '食物', '美食');
  assert.equal(renamed.ok, true);
  assert.equal(renamed.category.name, '美食');
  assert.equal(renamed.categories.find((c) => c.name === '美食').parent, '');
  assert.equal(renamed.categories.find((c) => c.name === '拉麵').parent, '美食');

  // Test with item objects
  const items = [
    sampleItem({ id: '1', category: ['食物', '拉麵'] }),
    sampleItem({ id: '2', category: '食物; 景點' }),
    sampleItem({ id: '3', category: ['景點'] }),
  ];
  const res1 = logic.renameCategoryInItems(items, '食物', '拉麵', LATER);
  assert.equal(res1.ok, true);
  assert.equal(res1.changed, 2);
  assert.deepEqual(items[0].category, ['拉麵']); // deduplicated!
  assert.deepEqual(items[1].category, ['拉麵', '景點']);
  assert.deepEqual(items[2].category, ['景點']);
  assert.equal(items[0].updatedAt, LATER);

  // Test with sheet row arrays
  const rows = [
    ['1', 'url', 'web', 't', 's', 'n', '食物; 景點', 'tag1', NOW, NOW, ''],
    ['2', 'url', 'web', 't', 's', 'n', '其他', 'tag1', NOW, NOW, ''],
  ];
  const res2 = logic.renameCategoryInItems(rows, '食物', '美食', LATER);
  assert.equal(res2.ok, true);
  assert.equal(res2.changed, 1);
  assert.equal(rows[0][6], '美食; 景點');
  assert.equal(rows[0][9], LATER);
  assert.equal(rows[1][6], '其他');
});

test('planDeleteCategory and deleteCategoryFromItems re-parent children and strip category from items', () => {
  const categories = [
    { name: '根分類', color: '#111', parent: '', createdAt: NOW },
    { name: '中層', color: '#222', parent: '根分類', createdAt: NOW },
    { name: '底層', color: '#333', parent: '中層', createdAt: NOW },
    { name: '獨立', color: '#444', parent: '', createdAt: NOW },
  ];
  assert.equal(logic.planDeleteCategory(categories, '').error, 'bad_request');
  assert.equal(logic.planDeleteCategory(categories, '不存在').error, 'not_found');

  const planned = logic.planDeleteCategory(categories, '中層');
  assert.equal(planned.ok, true);
  assert.equal(planned.categories.length, 3);
  assert.equal(planned.categories.find((c) => c.name === '底層').parent, '根分類');
  assert.equal(planned.categories.find((c) => c.name === '獨立').parent, '');

  const items = [
    sampleItem({ id: '1', category: ['中層', '獨立'] }),
    sampleItem({ id: '2', category: '中層' }),
    sampleItem({ id: '3', category: ['獨立'] }),
  ];
  const res = logic.deleteCategoryFromItems(items, '中層', LATER);
  assert.equal(res.ok, true);
  assert.equal(res.changed, 2);
  assert.deepEqual(items[0].category, ['獨立']);
  assert.deepEqual(items[1].category, []);
  assert.deepEqual(items[2].category, ['獨立']);

  // Row arrays
  const rows = [
    ['1', 'url', 'web', 't', 's', 'n', '中層; 獨立', '', NOW, NOW, ''],
  ];
  logic.deleteCategoryFromItems(rows, '中層', LATER);
  assert.equal(rows[0][6], '獨立');
});

test('renameTagInItems and deleteTagFromItems update and deduplicate tags', () => {
  assert.equal(logic.renameTagInItems([], '', 'new').error, 'bad_request');
  assert.equal(logic.renameTagInItems([], 'tag', 'tag').error, 'bad_request');
  assert.equal(logic.deleteTagFromItems([], '').error, 'bad_request');

  const items = [
    sampleItem({ id: '1', tags: ['old', 'news'] }),
    sampleItem({ id: '2', tags: ['news'] }),
    sampleItem({ id: '3', tags: ['old'] }),
  ];
  // Rename 'old' to 'news' -> item 1 has ['news', 'news'] which should deduplicate to ['news']
  const renRes = logic.renameTagInItems(items, 'old', 'news', LATER);
  assert.equal(renRes.ok, true);
  assert.equal(renRes.changed, 2);
  assert.deepEqual(items[0].tags, ['news']);
  assert.deepEqual(items[1].tags, ['news']);
  assert.deepEqual(items[2].tags, ['news']);

  // Delete 'news'
  const delRes = logic.deleteTagFromItems(items, 'news', LATER);
  assert.equal(delRes.ok, true);
  assert.equal(delRes.changed, 3);
  assert.deepEqual(items[0].tags, []);

  // Row arrays
  const rows = [
    ['1', 'url', 'web', 't', 's', 'n', '', 'tech, ai', NOW, NOW, ''],
  ];
  logic.renameTagInItems(rows, 'tech', 'technology', LATER);
  assert.equal(rows[0][7], 'technology, ai');
  logic.deleteTagFromItems(rows, 'ai', LATER);
  assert.equal(rows[0][7], 'technology');
});

test('the key is read from script properties and is not hard-coded', () => {
  const files = ['Code.gs', 'logic.js', 'appsscript.json', 'logic.test.js', 'fetch-samples.js'];
  const combined = files.map((name) => fs.readFileSync(path.join(__dirname, name), 'utf8')).join('\n');
  assert.equal(combined.includes("getProperty('MNEMOSYNE_KEY')"), true);
  assert.equal(/MNEMOSYNE_KEY['"]?\s*[:=]\s*['"][^'"]+['"]/.test(combined), false);
});

// ---- 自動分類 ----

const CATS = ['AI的👩‍💻', '好笑的😄', '好吃的😋', '景點的🌸'];

function trainingItems() {
  const items = [];
  for (let i = 0; i < 6; i++) {
    items.push(sampleItem({ id: 'f' + i, title: '台中火鍋美食推薦 ' + i, summary: '好吃的火鍋店 湯頭濃郁', category: ['好吃的😋'] }));
    items.push(sampleItem({ id: 'a' + i, title: 'Claude 寫程式技巧 ' + i, summary: '用 Claude 做網站 提示詞', category: ['AI的👩‍💻'] }));
    items.push(sampleItem({ id: 'l' + i, title: '笑死的貓咪 ' + i, summary: '貓咪搞笑影片', category: ['好笑的😄'] }));
  }
  return items;
}

test('guessCategory picks the matching category and leaves unclear text blank', () => {
  const items = trainingItems();
  assert.equal(logic.guessCategory(items, '新開的火鍋店 湯頭很好吃', CATS), '好吃的😋');
  assert.equal(logic.guessCategory(items, 'Claude 做網站的提示詞', CATS), 'AI的👩‍💻');
  assert.equal(logic.guessCategory(items, '今天天氣不錯', CATS), '');
  assert.equal(logic.guessCategory(items, '', CATS), '');
  assert.equal(logic.guessCategory([], '火鍋', CATS), '');
  // only existing categories can be chosen
  assert.equal(logic.guessCategory(items, '新開的火鍋店 湯頭很好吃', ['AI的👩‍💻']), '');
  // items without a category do not train anything
  const bare = trainingItems().map((it) => Object.assign({}, it, { category: [] }));
  assert.equal(logic.guessCategory(bare, '新開的火鍋店 湯頭很好吃', CATS), '');
});

test('guessCategory stays blank when two categories are equally likely', () => {
  const items = [];
  for (let i = 0; i < 5; i++) {
    items.push(sampleItem({ id: 'x' + i, title: '台中旅遊', summary: '週末出遊', category: ['景點的🌸'] }));
    items.push(sampleItem({ id: 'y' + i, title: '台中旅遊', summary: '週末出遊', category: ['好吃的😋'] }));
  }
  assert.equal(logic.guessCategory(items, '台中旅遊 週末出遊', CATS), '');
});

test('pickUncategorized skips categorized, empty and already-tried items and respects the limit', () => {
  const a = sampleItem({ id: 'a', category: [] });
  const b = sampleItem({ id: 'b', category: ['好笑的😄'] });
  const c = sampleItem({ id: 'c', title: '', summary: '', category: [] });
  const d = sampleItem({ id: 'd', category: [] });
  const e = sampleItem({ id: 'e', category: [] });
  const picked = logic.pickUncategorized([a, b, c, d, e], [logic.skipKey(d)], 5);
  assert.deepEqual(picked.map((i) => i.id), ['a', 'e']);
  assert.equal(logic.pickUncategorized([a, d, e], [], 2).length, 2);
  // edited item (new updatedAt) is tried again
  const edited = Object.assign({}, d, { updatedAt: LATER });
  assert.deepEqual(logic.pickUncategorized([edited], [logic.skipKey(d)], 5).map((i) => i.id), ['d']);
});

test('buildClassifyPrompt sends title, summary, platform and category names but not notes', () => {
  const item = sampleItem({ id: 'zzz-secret-id', note: '我的私人筆記', platform: 'threads', title: '標題甲', summary: '摘要乙' });
  const prompt = logic.buildClassifyPrompt([item], CATS);
  assert.equal(prompt.includes('標題甲'), true);
  assert.equal(prompt.includes('摘要乙'), true);
  assert.equal(prompt.includes('threads'), true);
  assert.equal(prompt.includes('- 好笑的😄'), true);
  assert.equal(prompt.includes('我的私人筆記'), false);
  assert.equal(prompt.includes('zzz-secret-id'), false);
  const body = logic.buildGeminiBody(prompt);
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
});

function geminiReply(rows) {
  return { candidates: [{ content: { parts: [{ text: JSON.stringify(rows) }] } }] };
}

test('parseClassifyResponse only accepts existing categories with enough confidence', () => {
  const batch = [sampleItem({ id: '1' }), sampleItem({ id: '2' }), sampleItem({ id: '3' }), sampleItem({ id: '4' }), sampleItem({ id: '5' })];
  const res = logic.parseClassifyResponse(
    geminiReply([
      { n: 1, category: '好笑的😄', confidence: 0.9 },
      { n: 2, category: '不存在的分類', confidence: 0.95 },
      { n: 3, category: '好吃的😋', confidence: 0.4 },
      { n: 4, category: '', confidence: 0 },
      { n: 99, category: '好笑的😄', confidence: 0.9 },
      { n: 1, category: '景點的🌸', confidence: 0.9 },
    ]),
    batch,
    CATS
  );
  assert.equal(res.ok, true);
  assert.deepEqual(res.picks.map((p) => [p.item.id, p.category]), [['1', '好笑的😄']]);
  assert.deepEqual(res.unsure.map((i) => i.id), ['2', '3', '4', '5']);
});

test('parseClassifyResponse maps emoji spelling differences back to the real category name', () => {
  const batch = [sampleItem({ id: '1' })];
  const res = logic.parseClassifyResponse(geminiReply([{ n: 1, category: 'AI的👩💻', confidence: 0.9 }]), batch, CATS);
  assert.deepEqual(res.picks.map((p) => p.category), ['AI的👩‍💻']);
});

test('parseClassifyResponse reports broken replies as not ok', () => {
  const batch = [sampleItem({ id: '1' })];
  assert.equal(logic.parseClassifyResponse({}, batch, CATS).ok, false);
  assert.equal(logic.parseClassifyResponse({ candidates: [{ content: { parts: [{ text: 'not json' }] } }] }, batch, CATS).ok, false);
  assert.equal(logic.parseClassifyResponse({ candidates: [{ content: { parts: [{ text: '{"a":1}' }] } }] }, batch, CATS).ok, false);
});

test('applyAutoCategory only fills an empty category and changes nothing else', () => {
  const item = sampleItem({ category: [], note: '筆記', tags: ['x'] });
  const res = logic.applyAutoCategory(item, '好笑的😄', LATER);
  assert.equal(res.ok, true);
  assert.deepEqual(res.item.category, ['好笑的😄']);
  assert.equal(res.item.note, '筆記');
  assert.deepEqual(res.item.tags, ['x', 'AI自動分類']);
  assert.equal(res.item.title, item.title);
  assert.equal(res.item.url, item.url);
  const chosen = sampleItem({ category: ['景點的🌸'] });
  assert.equal(logic.applyAutoCategory(chosen, '好笑的😄', LATER).ok, false);
  // already has the tag: do not duplicate
  const tagged = sampleItem({ category: [], tags: ['AI自動分類', 'y'] });
  const again = logic.applyAutoCategory(tagged, '好笑的😄', LATER);
  assert.deepEqual(again.item.tags, ['AI自動分類', 'y']);
});

test('withAutoCategoryTag appends the tag once and keeps existing tags', () => {
  assert.deepEqual(logic.withAutoCategoryTag([]), ['AI自動分類']);
  assert.deepEqual(logic.withAutoCategoryTag(['台中']), ['台中', 'AI自動分類']);
  assert.deepEqual(logic.withAutoCategoryTag(['AI自動分類']), ['AI自動分類']);
  assert.equal(logic.AUTO_CATEGORY_TAG, 'AI自動分類');
});

test('mergeSkipKeys dedupes and keeps the newest entries', () => {
  assert.deepEqual(logic.mergeSkipKeys(['a', 'b'], ['b', 'c']), ['a', 'b', 'c']);
  const many = [];
  for (let i = 0; i < 400; i++) many.push('k' + i);
  const merged = logic.mergeSkipKeys([], many);
  assert.equal(merged.length, 300);
  assert.equal(merged[299], 'k399');
});

test('the Gemini key is read from script properties and is not hard-coded', () => {
  const files = ['Code.gs', 'logic.js', 'appsscript.json'];
  const combined = files.map((name) => fs.readFileSync(path.join(__dirname, name), 'utf8')).join('\n');
  assert.equal(combined.includes("AIza"), false);
  assert.equal(combined.includes("PropertiesService.getScriptProperties().getProperty(GEMINI_KEY_PROP_)"), true);
});

// ---- 記帳 ----

test('parseLedgerAmount accepts positive integers only', () => {
  assert.deepEqual(logic.parseLedgerAmount(120), { ok: true, value: 120 });
  assert.deepEqual(logic.parseLedgerAmount('80'), { ok: true, value: 80 });
  assert.equal(logic.parseLedgerAmount(0).ok, false);
  assert.equal(logic.parseLedgerAmount(-3).ok, false);
  assert.equal(logic.parseLedgerAmount(1.5).ok, false);
  assert.equal(logic.parseLedgerAmount('01').ok, false);
  assert.equal(logic.parseLedgerAmount('').ok, false);
  assert.equal(logic.parseLedgerAmount('12元').ok, false);
});

test('parseLedgerDate accepts real calendar days', () => {
  assert.deepEqual(logic.parseLedgerDate('2026-12-30'), { ok: true, value: '2026-12-30' });
  assert.equal(logic.parseLedgerDate('2026-02-29').ok, false);
  assert.equal(logic.parseLedgerDate('2026-13-01').ok, false);
  assert.equal(logic.parseLedgerDate('2026/12/30').ok, false);
  assert.equal(logic.parseLedgerMonth('2026-12').ok, true);
  assert.equal(logic.parseLedgerMonth('2026-13').ok, false);
});

test('seedLedgerCategories writes the default names only when the list is empty', () => {
  const seeded = logic.seedLedgerCategories([], NOW);
  assert.deepEqual(seeded.map((row) => row.name), ['餐飲', '交通', '購物', '育兒', '娛樂', '其他']);
  assert.equal(logic.seedLedgerCategories([{ name: '餐飲', createdAt: NOW }], NOW).length, 0);
});

test('parseAddExpense requires amount, date and a known category', () => {
  const cats = [{ name: '餐飲' }, { name: '交通' }];
  const ok = logic.parseAddExpense({ amount: '150', category: '餐飲', date: '2026-12-30', note: ' 午餐 ' }, cats);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.fields, { amount: 150, category: '餐飲', date: '2026-12-30', note: '午餐', invoiceNumber: '' });
  assert.equal(logic.parseAddExpense({ amount: 0, category: '餐飲', date: '2026-12-30' }, cats).ok, false);
  assert.equal(logic.parseAddExpense({ amount: 10, category: '娛樂', date: '2026-12-30' }, cats).ok, false);
  assert.equal(logic.parseAddExpense({ amount: 10, category: '餐飲', date: '明天' }, cats).ok, false);
});

test('month totals, day groups and category subtotals use the selected month', () => {
  const expenses = [
    { id: 'a', amount: 100, category: '餐飲', date: '2026-12-30', createdAt: '2026-12-30T01:00:00.000Z' },
    { id: 'b', amount: 40, category: '交通', date: '2026-12-30', createdAt: '2026-12-30T02:00:00.000Z' },
    { id: 'c', amount: 70, category: '餐飲', date: '2026-12-28', createdAt: '2026-12-28T01:00:00.000Z' },
    { id: 'd', amount: 999, category: '購物', date: '2026-11-30', createdAt: '2026-11-30T01:00:00.000Z' },
  ];
  const month = logic.expensesInMonth(expenses, '2026-12');
  assert.equal(logic.sumExpenseAmounts(month), 210);
  const days = logic.groupExpensesByDay(month);
  assert.equal(days.length, 2);
  assert.equal(days[0].date, '2026-12-30');
  assert.equal(days[0].total, 140);
  assert.deepEqual(days[0].expenses.map((row) => row.id), ['b', 'a']);
  assert.equal(days[1].date, '2026-12-28');
  assert.equal(days[1].total, 70);
  assert.deepEqual(logic.categorySubtotals(month), [
    { category: '餐飲', total: 170 },
    { category: '交通', total: 40 },
  ]);
});

test('ledger category rename and delete keep remaining names unique', () => {
  const cats = [
    { name: '餐飲', createdAt: NOW },
    { name: '交通', createdAt: NOW },
    { name: '其他', createdAt: NOW },
  ];
  assert.equal(logic.planAddLedgerCategory(cats, { name: '餐飲' }, NOW).error, 'duplicate');
  const added = logic.planAddLedgerCategory(cats, { name: ' 孝親 ' }, NOW);
  assert.equal(added.ok, true);
  assert.equal(added.category.name, '孝親');
  const renamed = logic.planRenameLedgerCategory(cats, '交通', '通勤');
  assert.equal(renamed.ok, true);
  assert.equal(renamed.category.name, '通勤');
  assert.equal(logic.planRenameLedgerCategory(cats, '交通', '餐飲').error, 'duplicate');
  const deleted = logic.planDeleteLedgerCategory(cats, '交通');
  assert.equal(deleted.ok, true);
  assert.deepEqual(deleted.categories.map((row) => row.name), ['餐飲', '其他']);
  assert.equal(logic.fallbackLedgerCategory(deleted.categories, '交通'), '其他');
  assert.equal(logic.planDeleteLedgerCategory([{ name: '其他', createdAt: NOW }], '其他').error, 'bad_request');
});

test('renaming or deleting a ledger category updates expense rows', () => {
  const rows = [
    ['1', '100', '交通', '2026-12-30', '', NOW, NOW],
    ['2', '50', '餐飲', '2026-12-30', '', NOW, NOW],
  ];
  const renamed = logic.renameLedgerCategoryInExpenses(rows, '交通', '通勤', LATER);
  assert.equal(renamed.changed, 1);
  assert.equal(rows[0][2], '通勤');
  assert.equal(rows[0][6], LATER);
  const moved = logic.reassignDeletedLedgerCategory(rows, '通勤', '其他', LATER);
  assert.equal(moved.changed, 1);
  assert.equal(rows[0][2], '其他');
});

const LEFT_UTF8 = 'AB112233441020523999900000144000001540000000001234567ydXZt4LAN1UHN/j1juVcRA==:**********:3:3:1:乾電池:1:105:';
const RIGHT_UTF8 = '**口罩:1:210:牛奶:1:25';
const LEFT_BASE64 = 'AB112233441020523999900000144000001540000000001234567ydXZt4LAN1UHN/j1juVcRA==:**********:3:3:2:5Lm+6Zu75rGg';
const RIGHT_BASE64 = '**OjE6MTA1OuWPo+e9qToxOjIxMDrniZvlpbY6MToyNQ==';
const LEFT_MODERN = 'XY9876543211512304321000000B4000000BE0000000012345678AAAAAAAAAAAAAAAAAAAAAA==:**********:2:3:1:御飯糰:2:35:';
const RIGHT_MODERN = '**拿鐵:1:55';

test('parseInvoiceNumber accepts the 10-character invoice format and blank values', () => {
  assert.deepEqual(logic.parseInvoiceNumber('ab11223344'), { ok: true, value: 'AB11223344' });
  assert.deepEqual(logic.parseInvoiceNumber(''), { ok: true, value: '' });
  assert.equal(logic.parseInvoiceNumber('AB1122334').ok, false);
  assert.equal(logic.parseInvoiceNumber('1234567890').ok, false);
});

test('official UTF-8 left and right QR codes fill amount, ROC date and items', () => {
  const left = logic.parseEInvoiceLeftQr(LEFT_UTF8);
  assert.equal(left.ok, true);
  assert.equal(left.invoiceNumber, 'AB11223344');
  assert.equal(left.date, '2013-05-23');
  assert.equal(left.totalAmount, 340);
  assert.equal(left.salesAmount, 324);
  assert.equal(left.needsRightQr, true);
  assert.deepEqual(left.items.map((item) => item.name), ['乾電池']);
  const full = logic.applyEInvoiceRightQr(left, RIGHT_UTF8);
  assert.equal(full.ok, true);
  assert.equal(full.needsRightQr, false);
  assert.deepEqual(full.items.map((item) => item.name), ['乾電池', '口罩', '牛奶']);
  assert.equal(logic.formatEInvoiceNote(full.items), '乾電池、口罩、牛奶');
});

test('official Base64 left and right QR codes decode item names', () => {
  const left = logic.parseEInvoiceLeftQr(LEFT_BASE64);
  assert.equal(left.ok, true);
  assert.equal(left.totalAmount, 340);
  const full = logic.applyEInvoiceRightQr(left, RIGHT_BASE64);
  assert.equal(full.itemsDecoded, true);
  assert.deepEqual(full.items.map((item) => item.name), ['乾電池', '口罩', '牛奶']);
});

test('Big5 item bytes decode when the scanner keeps the original bytes', () => {
  const header = 'AB112233441020523999900000144000001540000000001234567ydXZt4LAN1UHN/j1juVcRA==:**********:1:1:0:';
  const name = Buffer.from([0xb0, 0xae, 0xb9, 0x71, 0xa6, 0xc0]);
  const item = Buffer.concat([name, Buffer.from(':1:105:', 'ascii')]);
  const bytes = Buffer.concat([Buffer.from(header, 'ascii'), item]);
  const parsed = logic.parseEInvoiceLeftQr(header + '乾電池:1:105:', Array.from(bytes));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.totalAmount, 340);
  assert.equal(parsed.date, '2013-05-23');
  assert.equal(parsed.items[0].name, '乾電池');
});

test('modern invoice QR fills amount, Taipei date, note and guessed category', () => {
  const left = logic.parseEInvoiceLeftQr(LEFT_MODERN);
  assert.equal(left.ok, true);
  assert.equal(left.invoiceNumber, 'XY98765432');
  assert.equal(left.date, '2026-12-30');
  assert.equal(left.totalAmount, 190);
  const full = logic.applyEInvoiceRightQr(left, RIGHT_MODERN);
  assert.equal(full.note, '御飯糰×2、拿鐵');
  const cats = logic.DEFAULT_LEDGER_CATEGORIES.map((name) => ({ name }));
  assert.equal(logic.guessLedgerCategory(full.items, cats), '餐飲');
  assert.equal(logic.guessLedgerCategory(['汽油'], cats), '交通');
  assert.equal(logic.guessLedgerCategory(['尿布'], cats), '育兒');
  assert.equal(logic.guessLedgerCategory(['神秘商品'], cats), '其他');
  assert.equal(logic.guessLedgerCategory(['拿鐵'], [{ name: '其他' }]), '其他');
});

test('undecodable items still keep amount and date', () => {
  const broken = 'AB112233441020523999900000144000001540000000001234567ydXZt4LAN1UHN/j1juVcRA==:**********:1:1:2:@@@not-base64@@@';
  const parsed = logic.parseEInvoiceLeftQr(broken);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.totalAmount, 340);
  assert.equal(parsed.date, '2013-05-23');
  assert.equal(parsed.items.length, 0);
});

test('rowToExpense reads older rows that have no invoice number', () => {
  const expense = logic.rowToExpense(['id-1', '80', '餐飲', '2026-12-30', '午餐', NOW, NOW]);
  assert.equal(expense.invoiceNumber, '');
  assert.equal(expense.amount, 80);
  const withInvoice = logic.buildNewExpense({
    amount: 80,
    category: '餐飲',
    date: '2026-12-30',
    note: '',
    invoiceNumber: 'AB11223344',
  }, NOW, 'id-2');
  assert.equal(logic.expenseToRow(withInvoice)[7], 'AB11223344');
  assert.equal(logic.findDuplicateInvoice([withInvoice], 'ab11223344', '').id, 'id-2');
  assert.equal(logic.findDuplicateInvoice([withInvoice], 'AB11223344', 'id-2'), null);
});
