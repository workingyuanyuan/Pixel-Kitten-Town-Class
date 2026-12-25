// node --test tools/test-map-save.js (Node 22+)
// 僅用合成資料。載入原始腳本，從按鈕、下拉選單與編輯器的事件存取地圖；畫面與資料夾是假的。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const today = 'backups/map-a-2026-12-19.json';
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise(resolve => setImmediate(resolve)); };

/* 假資料夾。hook(op, 檔名) 可以拋錯，或回傳 promise 讓那一步停住。 */
function disk(entries = {}) {
  const d = { files: new Map(Object.entries(entries)), hook: () => {}, permission: 'granted', requests: 0 };
  const directory = prefix => ({
    name: 'data',
    async requestPermission() { d.requests++; return d.permission; },
    async getDirectoryHandle(name) { return directory(name + '/'); },
    async getFileHandle(name, { create = false } = {}) {
      const key = prefix + name;
      if (!d.files.has(key)) {
        if (!create) throw new DOMException(key, 'NotFoundError');
        d.files.set(key, '');
      }
      return {
        async getFile() { await d.hook('read', key); return new Blob([d.files.get(key)]); },
        async createWritable() {
          await d.hook('open', key);
          let text;
          return {
            async write(data) { text = data; },
            async close() { await d.hook('close', key); d.files.set(key, text); await d.hook('closed', key); },
            async abort() {},
          };
        },
      };
    },
    async *entries() {
      for (const key of [...d.files.keys()]) {
        const name = key.slice(prefix.length);
        if (key.startsWith(prefix) && !name.includes('/')) yield [name, { kind: 'file' }];
      }
    },
    async removeEntry(name) { d.files.delete(prefix + name); },
  });
  d.handle = directory('');
  return d;
}

async function page() {
  const nodes = new Map();
  const element = () => ({
    dataset: {}, style: {}, disabled: false, hidden: false, textContent: '',
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener(type, handler) { this[type] = handler; },
    appendChild() {}, getContext: () => ({}),
  });
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  const noop = () => {}, off = () => false;
  const p = { confirms: [], answer: () => true, picks: null, rebuilt: noop, get, text: id => get(id).textContent };
  const window = { ...element(), showDirectoryPicker: async () => p.picks.handle };
  const ctx = vm.createContext({
    window, document: { ...element(), getElementById: get, createElement: element, querySelectorAll: () => [] },
    confirm: message => { p.confirms.push(message); return p.answer(message); },
    appearanceEditorOpen: off, noteModalOpen: off, lotteryActive: off, panelIsOpen: off,
    closePanel: noop, stopLottery: noop, initPanel: noop, initLottery: noop, initWeather: noop,
    loadAllAssets: async () => ({ tiles: {} }), requestAnimationFrame: noop,
    fetch: async () => ({ ok: false }), location: { protocol: 'http:', host: 'localhost' },
    setTimeout: (fn, delay) => ({ fn, delay }), clearTimeout: noop, performance,
    console: { info: noop, warn: noop, error: noop },
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [2026, 11, 19, 12])); }
      static now() { return new Date(2026, 11, 19, 12).getTime(); }
    },
  });
  for (const file of ['config', 'tileset', 'storage', 'model', 'map', 'water', 'ground', 'mapedit', 'main']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js', file + '.js'), 'utf8'), ctx, { filename: file + '.js' });
  }
  // 只拿掉畫面：重建貓、排版、調色盤
  ctx.layout = ctx.watchStageSize = ctx.buildPalette = noop;
  ctx.rebuildCats = () => p.rebuilt();
  let remembered = null;
  ctx.idbGet = async () => remembered;
  ctx.idbSet = async (key, handle) => { remembered = handle; };
  ctx.idbDelete = async () => { remembered = null; };
  p.S = vm.runInContext('S', ctx);
  p.ED = vm.runInContext('ED', ctx);
  get('stage').getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 });
  await ctx.boot();
  // 地圖 1 像素 = 螢幕 1 像素
  p.S.scene.width = p.S.scene.height = 100;

  p.count = () => p.S.map.objects.length;
  p.click = async id => { get(id).click({ target: get(id) }); await settle(); };
  p.connect = async d => { p.picks = d; await p.click('btn-connect'); };
  p.pick = async id => { get('class-select').value = id; get('class-select').change({ target: get('class-select') }); await settle(); };
  /* 用滑鼠在還空著的格子放 n 個東西；編輯被擋住時一個都放不進去 */
  p.place = n => {
    if (!p.ED.active) get('btn-mapedit').click();
    p.ED.tool = 'place'; p.ED.kind = 'weed'; p.ED.index = 0;
    const before = p.count();
    for (let c = 1; c < 39 && p.count() < before + n; c++) {
      for (let r = 1; r < 23 && p.count() < before + n; r++) {
        if (ctx.objectAtCell(p.S.map, c, r)) continue;
        p.S.stage.pointerdown({ button: 0, clientX: c * 32 + 4, clientY: r * 32 + 4 });
      }
    }
    return p.count() - before;
  };
  p.leaving = () => {
    let asked = false;
    window.beforeunload({ preventDefault() { asked = true; } });
    return asked;
  };
  return p;
}

const klass = id => JSON.stringify({ version: 2, class_id: id, updated_at: '', log: [],
  students: [{ id: id + '-1', seat: 1, name: '甲生', xp: 0, note: '' }] });
const objects = (d, name = 'map-a.json') => JSON.parse(d.files.get(name)).objects.length;
/* 先用真的存檔流程做出一份有 n 個新東西的地圖檔 */
async function mapText(n) {
  const d = disk({ 'a.json': klass('a') }), p = await page();
  await p.connect(d);
  p.place(n);
  await p.click('ed-save');
  return d.files.get('map-a.json');
}

test('a map drawn before connecting is kept, and saved once asked', async () => {
  const p = await page(), d = disk({ 'a.json': klass('a') });
  const n = p.count();
  assert.equal(p.place(6), 6);
  await p.click('ed-save');
  assert.match(p.text('banner-text'), /連接資料夾/);
  await p.connect(d);
  assert.equal(p.count(), n + 6);
  assert.equal(p.confirms.length, 0);
  assert.match(p.text('save-state'), /地圖還沒儲存/);
  assert.equal(p.leaving(), true);
  await p.click('ed-save');
  assert.equal(objects(d), n + 6);
  assert.equal(p.leaving(), false);
});

for (const keepMine of [true, false]) {
  test(`connecting to a class that has a map asks which one to use (keep mine: ${keepMine})`, async () => {
    const saved = await mapText(9), theirs = JSON.parse(saved).objects.length;
    const p = await page(), d = disk({ 'a.json': klass('a'), 'map-a.json': saved });
    p.place(4);
    const mine = p.count();
    p.answer = () => !keepMine;
    await p.connect(d);
    assert.equal(p.confirms.length, 1);
    assert.equal(p.count(), keepMine ? mine : theirs);
    assert.equal(p.leaving(), keepMine);
    assert.equal(d.files.get('map-a.json'), saved);
    await p.click('ed-save');
    assert.equal(objects(d), keepMine ? mine : theirs);
    assert.equal(d.files.get(today), saved);
  });
}

for (const [label, fault] of [
  ['locked for a moment', d => { d.hook = (op, key) => { if (op === 'read' && key === 'map-a.json') throw new DOMException('合成', 'NotReadableError'); }; }],
  ['broken', d => d.files.set('map-a.json', d.files.get('map-a.json').slice(0, -2))],
  ['not a map', d => d.files.set('map-a.json', '{}')],
]) {
  test(`a map file that is ${label} is shown as a problem and cannot be overwritten`, async () => {
    const saved = await mapText(5), p = await page(), d = disk({ 'a.json': klass('a'), 'map-a.json': saved });
    fault(d);
    const onDisk = d.files.get('map-a.json');
    await p.connect(d);
    assert.equal(p.get('banner').hidden, false);
    assert.equal(p.get('map-problem').hidden, false);
    assert.match(p.text('map-problem-text'), /map-a\.json[^]*↻/);
    assert.equal(p.S.readOnly, false);        // 加分照常
    assert.equal(p.place(1), 0);
    await p.click('ed-save');
    assert.equal(d.files.get('map-a.json'), onDisk);

    d.hook = () => {};
    d.files.set('map-a.json', saved);
    await p.click('btn-reload');
    assert.equal(p.get('banner').hidden, true);
    assert.equal(p.count(), JSON.parse(saved).objects.length);
    assert.equal(p.place(1), 1);
  });
}

test('edits made before connecting survive an unreadable map file', async () => {
  const saved = await mapText(5), p = await page(), d = disk({ 'a.json': klass('a'), 'map-a.json': saved.slice(0, -2) });
  p.place(3);
  const mine = p.count();
  await p.connect(d);
  assert.equal(p.count(), mine);
  assert.equal(p.leaving(), true);
  assert.equal(p.ED.active, false);
  await p.click('ed-save');
  assert.equal(d.files.get('map-a.json'), saved.slice(0, -2));
  d.files.set('map-a.json', saved);
  p.answer = () => false;
  await p.click('btn-reload');
  assert.equal(p.confirms.length, 1);
  assert.equal(p.count(), mine);
});

test('a map saved by another tab is not overwritten, and the replaced one stays in backups', async () => {
  const first = await mapText(2), d = disk({ 'a.json': klass('a'), 'map-a.json': first });
  const one = await page(), two = await page();
  await one.connect(d);
  await two.connect(d);
  one.place(10);
  await one.click('ed-save');
  const other = d.files.get('map-a.json');
  assert.equal(d.files.get(today), first);

  two.place(1);
  const mine = two.count();
  await two.click('ed-save');
  assert.equal(d.files.get('map-a.json'), other);
  assert.match(two.text('map-problem-text'), /別處改過/);
  assert.equal(two.text('save-state'), '地圖沒有儲存');
  assert.equal(two.leaving(), true);

  two.answer = () => false;                  // 留著畫面上的
  await two.click('btn-reload');
  assert.equal(two.count(), mine);
  await two.click('ed-save');
  assert.equal(objects(d), mine);
  assert.equal(two.get('banner').hidden, true);
  // 當天已經有每日備份，被取代的那一份另外留著
  assert.equal(d.files.get(today), first);
  assert.equal(d.files.get('backups/map-a-replaced-20261219-120000.json'), other);
});

test('reload leaves unsaved edits alone when the file has not changed, and takes a newer file when there are none', async () => {
  const d = disk({ 'a.json': klass('a'), 'map-a.json': await mapText(2) }), p = await page();
  await p.connect(d);
  p.place(3);
  const mine = p.count();
  await p.click('btn-reload');
  assert.equal(p.confirms.length, 0);
  assert.equal(p.count(), mine);
  assert.equal(p.leaving(), true);
  await p.click('ed-save');
  const newer = await mapText(8);
  d.files.set('map-a.json', newer);
  await p.click('btn-reload');
  assert.equal(p.confirms.length, 0);
  assert.equal(p.count(), JSON.parse(newer).objects.length);
});

test('a map file that disappears leaves the map on screen as unsaved', async () => {
  const d = disk({ 'a.json': klass('a'), 'map-a.json': await mapText(7) }), p = await page();
  await p.connect(d);
  const n = p.count();
  d.files.delete('map-a.json');
  await p.click('btn-reload');
  assert.equal(p.count(), n);
  assert.equal(p.leaving(), true);
  await p.click('ed-save');
  assert.equal(objects(d), n);
});

test('switching class, changing folder and leaving the page ask about unsaved edits', async () => {
  const d = disk({ 'a.json': klass('a'), 'b.json': klass('b') }), p = await page();
  await p.connect(d);
  assert.equal(p.leaving(), false);
  p.place(5);
  const mine = p.count();
  assert.equal(p.leaving(), true);
  p.answer = () => false;
  await p.pick('b');
  assert.equal(p.S.classId, 'a');
  assert.equal(p.get('class-select').value, 'a');
  await p.click('btn-disconnect');
  assert.equal(p.S.dirHandle, d.handle);
  assert.equal(p.confirms.length, 2);
  assert.equal(p.count(), mine);
  assert.equal(p.place(1), 1);

  p.answer = () => true;
  await p.pick('b');
  assert.equal(p.S.classId, 'b');
  assert.equal(p.leaving(), false);
  p.place(2);
  await p.click('btn-disconnect');
  assert.equal(p.S.dirHandle, null);
  assert.equal(p.leaving(), false);
  assert.equal(d.files.has('map-a.json') || d.files.has('map-b.json'), false);
});

test('while another class is loading, the old map can be neither edited nor saved over the new one', async () => {
  const bMap = await mapText(12);
  const d = disk({ 'a.json': klass('a'), 'b.json': klass('b'), 'map-b.json': bMap }), p = await page();
  await p.connect(d);
  p.place(1);
  await p.click('ed-save');
  const release = Promise.withResolvers();
  d.hook = (op, key) => op === 'read' && key === 'map-b.json' ? release.promise : null;
  await p.pick('b');
  assert.equal(p.place(1), 0);
  await p.click('ed-save');
  release.resolve();
  await settle();
  assert.equal(d.files.get('map-b.json'), bMap);
  assert.equal(p.count(), JSON.parse(bMap).objects.length);
});

test('reload shows the new scores without waiting for a slow map file', async () => {
  const d = disk({ 'a.json': klass('a'), 'map-a.json': await mapText(2) }), p = await page();
  await p.connect(d);
  const shown = [], release = Promise.withResolvers();
  p.rebuilt = () => shown.push(p.S.data);
  d.hook = (op, key) => op === 'read' && key === 'map-a.json' ? release.promise : null;
  await p.click('btn-reload');
  assert.equal(p.S.mapFile.state, 'loading');
  assert.equal(shown.length, 1);
  assert.equal(shown[0], p.S.data);          // 貓和分數是同一份
  release.resolve();
  await settle();
  assert.equal(shown.length, 1);             // 地圖沒變就不用再重建一次
  assert.equal(p.text('save-state'), '已重新載入');
});

test('an edit still counts as unsaved when the cats cannot be rebuilt yet', async () => {
  const p = await page(), d = disk({ 'a.json': klass('a') });
  p.rebuilt = () => { throw new TypeError('名單還沒讀到'); };
  assert.throws(() => p.place(1));
  p.rebuilt = () => {};
  const mine = p.count();
  assert.equal(p.leaving(), true);
  await p.connect(d);
  assert.equal(p.count(), mine);
});

test('edits made while the map is being written reach the file', async () => {
  const d = disk({ 'a.json': klass('a'), 'b.json': klass('b') }), p = await page();
  await p.connect(d);
  p.place(1);
  const release = Promise.withResolvers();
  d.hook = (op, key) => op === 'close' && key === 'map-a.json' ? release.promise : null;
  await p.click('ed-save');
  p.place(4);
  assert.equal(p.leaving(), true);
  await p.pick('b');                          // 存到一半不能切班
  assert.equal(p.S.classId, 'a');
  release.resolve();
  await settle();
  assert.equal(objects(d), p.count());
  assert.equal(p.text('save-state'), '地圖已儲存');
  assert.equal(p.leaving(), false);
});

test('a failed save keeps the map and offers to authorise and retry', async () => {
  const saved = await mapText(3), d = disk({ 'a.json': klass('a'), 'map-a.json': saved }), p = await page();
  await p.connect(d);
  p.place(2);
  // 備份寫不進去時，地圖檔也不能動
  d.hook = (op, key) => { if (op === 'open' && key === today) throw new DOMException('合成', 'NotAllowedError'); };
  await p.click('ed-save');
  assert.equal(d.files.get('map-a.json'), saved);
  assert.equal(p.get('btn-retry-map').hidden, false);
  assert.equal(p.leaving(), true);
  d.hook = () => {};
  await p.click('btn-retry-map');
  assert.equal(d.requests, 1);
  assert.equal(objects(d), p.count());
  assert.equal(d.files.get(today), saved);
  assert.equal(p.get('banner').hidden, true);
});

test('a first save that left an empty file, or landed despite an error, can be retried', async () => {
  const d = disk({ 'a.json': klass('a') }), p = await page();
  await p.connect(d);
  p.place(2);
  d.hook = (op, key) => { if (op === 'open' && key === 'map-a.json') throw new DOMException('合成', 'NotAllowedError'); };
  await p.click('ed-save');
  assert.equal(d.files.get('map-a.json'), '');
  d.hook = (op, key) => { if (op === 'closed' && key === 'map-a.json') throw new DOMException('合成', 'InvalidStateError'); };
  await p.click('btn-retry-map');
  assert.equal(p.text('save-state'), '地圖沒有儲存');
  d.hook = () => {};
  p.place(1);
  await p.click('btn-retry-map');
  assert.equal(p.text('save-state'), '地圖已儲存');
  assert.equal(objects(d), p.count());
});

test('map backups keep the same number of days as the class file and leave other files alone', async () => {
  const saved = await mapText(1), d = disk({ 'a.json': klass('a'), 'map-a.json': saved }), p = await page();
  for (let i = 1; i <= 30; i++) d.files.set(`backups/map-a-2026-11-${String(i).padStart(2, '0')}.json`, saved);
  d.files.set('backups/a-2026-11-01.json', klass('a'));
  await p.connect(d);
  p.place(1);
  await p.click('ed-save');
  assert.equal(d.files.has('backups/map-a-2026-11-01.json'), false);
  assert.equal([...d.files.keys()].filter(name => name.startsWith('backups/map-a-')).length, 30);
  assert.equal(d.files.has('backups/a-2026-11-01.json'), true);
});
