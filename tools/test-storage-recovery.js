// node --test tools/test-storage-recovery.js (Node 22+)
// 僅用合成資料。載入原始腳本，透過 Enter、去抖動計時器和切換分頁事件存檔。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const main = 'synthetic.json';
const today = 'backups/synthetic-2026-12-19.json';
const prior = 'backups/synthetic-2026-12-18.json';
const other = 'other.json';
// 模擬另一個分頁或程式：同一位學生多了 1 分與一筆登記
const editedElsewhere = raw => {
  const data = JSON.parse(raw);
  data.students[0].xp += 1;
  data.log.push(
    { id: 'other-award', ts: '', student_id: 'synthetic-01', delta: 1, xp_after: 1, reason: '', undone: false },
    { id: 'other-note', ts: '', student_id: 'synthetic-01', delta: 0, xp_after: 1, reason: '合成', undone: false, kind: 'note' },
  );
  return JSON.stringify(data, null, 2);
};
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

async function fixture(t) {
  const files = new Map();
  const events = [];
  const permissionRequests = [];
  const confirmations = [];
  let deny;
  let writePause;
  let failAfterClose = false;
  let retryClickActive = false;
  let acceptConfirm = false;
  let requestPermission = () => 'denied';
  function operation(op, name) {
    const key = op + ' ' + name;
    events.push(key);
    if (key === deny) throw new DOMException(key, 'NotAllowedError');
  }
  // getFileHandle(create) 立即建立空檔。只有 close 成功才發布暫存內容。
  function directory(prefix) {
    return {
      async requestPermission({ mode }) {
        permissionRequests.push({ mode, fromClick: retryClickActive });
        return requestPermission();
      },
      async getDirectoryHandle(name) {
        operation('directory', name);
        return directory(name + '/');
      },
      async getFileHandle(name, { create = false } = {}) {
        const key = prefix + name;
        if (create) operation('create', key);
        if (!files.has(key)) {
          if (!create) throw new DOMException(key, 'NotFoundError');
          files.set(key, '');
        }
        return {
          async getFile() {
            operation('read', key);
            return new Blob([files.get(key)]);
          },
          async createWritable() {
            operation('open', key);
            let text;
            return {
              async write(data) { operation('write', key); text = data; },
              async close() {
                operation('close', key);
                if (text === undefined) throw new TypeError('stream errored');
                if (key === main && writePause) {
                  const pause = writePause;
                  writePause = null;
                  pause.reached.resolve();
                  await pause.done.promise;
                }
                files.set(key, text);
                if (key === main && failAfterClose) {
                  failAfterClose = false;
                  throw new DOMException('replaced, then failed', 'InvalidStateError');
                }
              },
              async abort() { operation('abort', key); },
            };
          },
        };
      },
      async *entries() {
        operation('entries', prefix);
        for (const key of files.keys()) {
          if (key.startsWith(prefix)) yield [key.slice(prefix.length), { kind: 'file' }];
        }
      },
      async removeEntry(name) {
        operation('remove', prefix + name);
        assert.ok(files.delete(prefix + name));
      },
    };
  }

  const element = () => ({
    dataset: {}, style: {}, disabled: false,
    addEventListener(type, handler) { this[type] = handler; },
  });
  const nodes = new Map();
  function get(id) {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  }
  const window = element();
  const document = { ...element(), getElementById: get, querySelectorAll: () => [] };
  const noop = () => {};
  const off = () => false;
  const ctx = vm.createContext({
    window, document, appearanceEditorOpen: off, noteModalOpen: off,
    editKeyDown: off, lotteryActive: off, panelIsOpen: () => true,
    confirm: message => { confirmations.push(message); return typeof acceptConfirm === 'function' ? acceptConfirm(message) : acceptConfirm; },
    panelCat: () => ({ student: state.data.students[0] }),
    refreshPanel: noop, flashLevelUp: noop, closePanel: noop, hideToast: noop,
    setTimeout: (fn, delay) => ({ fn, delay }), clearTimeout: noop,
    console: {
      warn: (msg, err) => events.push('warn ' + msg + ' ' + err?.name),
      error: (msg, err) => events.push('error ' + msg + ' ' + err?.name),
    },
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [2026, 11, 19, 12])); }
    },
  });
  for (const file of ['config', 'model', 'storage', 'main']) {
    const src = fs.readFileSync(path.join(__dirname, '../js', file + '.js'), 'utf8');
    vm.runInContext(src, ctx, { filename: file + '.js' });
  }
  const state = vm.runInContext('S', ctx);
  ctx.loadMap = ctx.rebuildCats = noop;
  state.stage = element();
  state.dirHandle = directory('');
  state.classId = 'synthetic';
  get('class-select').value = state.classId;
  const data = ctx.createFreshData(state.classId, 1);
  data.students[0].id = 'synthetic-01';
  const raw = JSON.stringify(data) + '\n';
  files.set(main, raw);
  files.set(other, JSON.stringify(ctx.createFreshData('other', 1)));
  assert.equal(await ctx.loadFromDisk(), true);
  ctx.wireControls();

  let last;
  const settle = async () => {
    await nextTurn();
    assert.equal(state.saving, false);
    last = events.splice(0);
    t.diagnostic(JSON.stringify({
      operations: last, xp: files.has(main) ? JSON.parse(files.get(main)).students[0].xp : null,
      originalBackup: files.get(today) === raw, backupBytes: files.has(today) ? Buffer.byteLength(files.get(today)) : null,
      seq: [state.savedSeq, state.dataSeq], classId: state.classId,
      status: get('save-state').textContent, banner: !get('banner').hidden,
    }));
  };
  const fireSaveTimer = () => state.saveTimer.fn();
  const hidePage = () => {
    document.visibilityState = 'hidden';
    document.visibilitychange();
  };
  return {
    ctx, files, raw, state, get, settle, acceptConfirm(answer = true) { acceptConfirm = answer; }, permissionRequests, confirmations, showBanner: ctx.showBanner,
    fireSaveTimer, hidePage,
    trace: () => last,
    block(key) { deny = key; },
    failAfterNextClose() { failAfterClose = true; },
    pauseMainClose() {
      const reached = Promise.withResolvers();
      const done = Promise.withResolvers();
      writePause = { reached, done };
      return { reached: reached.promise, resume: done.resolve };
    },
    setPermissionResponse(response) { requestPermission = response; },
    clickRetry() {
      const button = get('btn-retry-save');
      assert.equal(typeof button.click, 'function', 'retry button has a click handler');
      retryClickActive = true;
      try {
        return button.click({ target: button, currentTarget: button, preventDefault: noop });
      } finally {
        retryClickActive = false;
      }
    },
    assertUnloadWarning(expected) {
      let prevented = false;
      const event = { preventDefault() { prevented = true; } };
      assert.equal(typeof window.beforeunload, 'function', 'beforeunload handler is registered');
      window.beforeunload(event);
      assert.equal(prevented, expected);
      assert.equal(Object.hasOwn(event, 'returnValue'), expected);
    },
    pressEnter() { window.keydown({ key: 'Enter', preventDefault: noop }); },
    award() {
      this.pressEnter();
      assert.equal(state.saveTimer.delay, 1000);
    },
    async tick() { fireSaveTimer(); await settle(); },
    async retry() { hidePage(); await settle(); },
    saved(xp) {
      const data = JSON.parse(files.get(main));
      assert.equal(data.students[0].xp, xp);
      assert.equal(data.log.length, xp);
      assert.equal(state.lastRaw, files.get(main));
      assert.equal(state.savedSeq, state.dataSeq);
      assert.match(get('save-state').textContent, /^已存檔/);
    },
    failed() {
      assert.equal(files.get(main), raw);
      assert.equal(state.lastRaw, raw);
      assert.equal(state.savedSeq, 0);
      assert.equal(state.dataSeq, 1);
      assert.equal(get('save-state').textContent, '存檔失敗');
      assert.equal(get('banner').hidden, false);
    },
  };
}

for (const fault of ['directory backups', ...['create', 'open', 'write', 'close'].map(op => op + ' ' + today)]) {
  test(fault + ' denied → retry preserves exact pre-save bytes', async t => {
    const f = await fixture(t);
    f.block(fault);
    f.award();
    await f.tick();
    f.failed();
    assert.ok(f.trace().includes(fault));
    assert.ok(!f.trace().includes('open ' + main));
    assert.ok(f.trace().includes('error 寫入失敗 NotAllowedError'));
    f.block(null);
    await f.retry();
    f.saved(1);
    assert.equal(f.files.get(today), f.raw);
    assert.ok(f.trace().indexOf('close ' + today) >= 0);
    assert.ok(f.trace().indexOf('close ' + today) < f.trace().indexOf('open ' + main));
    assert.equal(f.get('banner').hidden, true);
    f.award();
    await f.tick();
    f.saved(2);
    assert.equal(f.files.get(today), f.raw);
  });
}

test('persistent denial never permits an unbacked main write', async t => {
  const f = await fixture(t);
  f.block('open ' + today);
  f.award();
  await f.tick();
  f.failed();
  await f.retry();
  f.failed();
  f.block(null);
  f.award();
  await f.tick();
  f.saved(2);
  assert.equal(f.files.get(today), f.raw);
});

test('class change must not discard an award when backup fails', async t => {
  const f = await fixture(t);
  f.block('directory backups');
  f.award();
  const select = f.get('class-select');
  select.value = 'other';
  select.change({ target: select });
  await f.settle();
  assert.equal(f.state.classId, 'synthetic');
  assert.equal(select.value, 'synthetic');
  f.failed();
  f.block(null);
  select.value = 'other';
  select.change({ target: select });
  await f.settle();
  assert.equal(f.state.classId, 'other');
  assert.equal(JSON.parse(f.files.get(main)).students[0].xp, 1);
  assert.equal(f.files.get(today), f.raw);
  assert.equal(JSON.parse(f.files.get('other.json')).students[0].xp, 0);
});

test('removeEntry denial warns, saves main and retries on next save', async t => {
  const f = await fixture(t);
  for (let i = 1; i <= 30; ++i) {
    f.files.set('backups/synthetic-2026-11-' + String(i).padStart(2, '0') + '.json', f.raw);
  }
  const oldest = 'backups/synthetic-2026-11-01.json';
  f.block('remove ' + oldest);
  f.award();
  await f.tick();
  assert.ok(f.trace().includes('remove ' + oldest));
  assert.ok(f.trace().some(line => line.startsWith('warn ') && line.endsWith('NotAllowedError')));
  f.saved(1);
  assert.equal(f.files.get(today), f.raw);
  assert.ok(f.files.has(oldest));
  f.block(null);
  f.award();
  await f.tick();
  f.saved(2);
  assert.equal(f.files.get(today), f.raw);
  assert.ok(!f.files.has(oldest));
  assert.equal(f.files.size, 32); // 兩個班級主檔與 30 份備份
  f.award();
  await f.tick();
  f.saved(3);
  assert.ok(!f.trace().includes('entries backups/'));
});

test('existing nonempty snapshot remains untouched', async t => {
  const f = await fixture(t);
  const previous = f.raw + '  ';
  f.files.set(today, previous);
  f.files.set(prior, f.raw);
  f.block('create ' + today);
  f.award();
  await f.tick();
  f.saved(1);
  assert.ok(!f.trace().includes('open ' + today));
  assert.equal(f.files.get(today), previous);
  assert.equal(f.files.get(prior), f.raw);
});

test('retry does not hide a subsequent unrelated warning', async t => {
  const f = await fixture(t);
  f.block('directory backups');
  f.award();
  await f.tick();
  f.failed();
  f.block(null);
  const banner = f.get('banner');
  f.showBanner('synthetic warning', 'warn');
  assert.equal(f.get('btn-retry-save').hidden, false);
  await f.retry();
  f.saved(1);
  assert.equal(banner.hidden, false);
  assert.equal(f.get('banner-text').textContent, 'synthetic warning');
  assert.equal(f.get('btn-retry-save').hidden, true);
});

test('cleanup enumeration denial does not block main after backup close', async t => {
  const f = await fixture(t);
  f.block('entries backups/');
  f.award();
  await f.tick();
  assert.ok(f.trace().includes('entries backups/'));
  assert.ok(f.trace().some(line => line.startsWith('warn ')));
  f.saved(1);
  assert.equal(f.files.get(today), f.raw);
  f.block(null);
  f.award();
  await f.tick();
  f.saved(2);
  assert.ok(f.trace().includes('entries backups/'));
  assert.ok(!f.trace().includes('open ' + today));
});

test('main close denial retries without replacing a completed backup', async t => {
  const f = await fixture(t);
  f.block('close ' + main);
  f.award();
  await f.tick();
  f.failed();
  assert.equal(f.files.get(today), f.raw);
  f.block(null);
  await f.retry();
  f.saved(1);
  assert.ok(!f.trace().includes('open ' + today));
  assert.equal(f.files.get(today), f.raw);
});

for (const [label, response] of [
  ['denied', () => 'denied'],
  ['rejected', () => { throw new DOMException('synthetic', 'NotAllowedError'); }],
]) {
  test(`permission ${label} preserves scores and a later grant saves once`, async t => {
    const f = await fixture(t);
    f.block('open ' + today);
    f.award();
    await f.tick();
    await f.retry();
    f.failed();
    assert.deepEqual(f.permissionRequests, []);
    assert.ok(f.get('save-error-text').textContent?.trim(), 'save error is shown in the banner');
    const data = f.state.data;

    f.setPermissionResponse(response);
    await f.clickRetry();
    await f.settle();
    const request = { mode: 'readwrite', fromClick: true };
    assert.deepEqual(f.permissionRequests, [request]);
    assert.equal(f.state.data, data);
    assert.equal(f.state.data.students[0].xp, 1);
    assert.equal(f.files.get(main), f.raw);
    assert.equal(f.get('banner').hidden, false);
    const button = f.get('btn-retry-save');
    assert.equal(button.hidden, false);
    assert.equal(button.disabled, false);

    const permission = Promise.withResolvers();
    f.setPermissionResponse(() => permission.promise);
    const retry = f.clickRetry();
    const pending = [retry];
    try {
      assert.equal(button.disabled, true);
      assert.deepEqual(f.permissionRequests, [request, request]);
      pending.push(f.clickRetry(), f.get('btn-reload').click(), f.get('btn-disconnect').click());
      await nextTurn();
      assert.deepEqual(f.confirmations, []);
      f.award();
      f.block(null);
    } finally {
      permission.resolve('granted');
    }
    await Promise.all(pending);
    await f.settle();
    f.saved(2);
    assert.equal(f.state.data, data);
    assert.deepEqual(f.permissionRequests, [request, request]);
    assert.equal(f.files.get(today), f.raw);
    assert.ok(f.trace().indexOf('close ' + today) >= 0);
    assert.ok(f.trace().indexOf('close ' + today) < f.trace().indexOf('open ' + main));
    assert.equal(f.trace().filter(event => event === 'open ' + main).length, 1);
    assert.equal(f.get('banner').hidden, true);
  });
}

for (const action of ['edited', 'deleted']) {
  test(`retry leaves an externally ${action} class file alone until restored`, async t => {
    const f = await fixture(t);
    f.block('open ' + today);
    f.award();
    await f.tick();
    f.failed();

    const edited = JSON.parse(f.raw);
    edited.students[0].xp = 42;
    const external = action === 'edited' ? JSON.stringify(edited) : undefined;
    if (external === undefined) f.files.delete(main);
    else f.files.set(main, external);
    f.block(null);
    f.setPermissionResponse(() => 'granted');
    await f.clickRetry();
    await f.settle();
    assert.equal(f.files.get(main), external);
    assert.equal(f.state.data.students[0].xp, 1);
    assert.equal(f.state.lastRaw, f.raw);
    assert.equal(f.get('btn-retry-save').hidden, false);
    assert.match(f.get('save-error-text').textContent, /已變更或遺失/);
    assert.ok(!f.trace().includes('open ' + main));

    f.files.set(main, f.raw);
    await f.retry();
    f.saved(1);
    assert.equal(f.files.get(today), f.raw);
    assert.equal(f.permissionRequests.length, 1);
  });
}

test('a normal save leaves a class file changed elsewhere alone and lists what is unsaved', async t => {
  const f = await fixture(t);
  const external = editedElsewhere(f.raw);
  f.files.set(main, external);
  f.award();
  await f.tick();
  assert.equal(f.files.get(main), external);
  assert.equal(f.files.has(today), false);
  assert.equal(f.get('save-state').textContent, '存檔失敗');
  assert.equal(f.get('banner').hidden, false);
  assert.match(f.get('save-error-text').textContent, /座號 1　＋1/);
  f.assertUnloadWarning(true);
  f.award();
  await f.tick();
  assert.equal(f.files.get(main), external);
  assert.match(f.get('save-error-text').textContent, /座號 1　＋2/);

  // 載入之後清單還在，補上去的分數與另一邊的分數都在檔案裡
  f.acceptConfirm();
  await f.get('btn-reload').click();
  await f.settle();
  assert.equal(f.state.data.students[0].xp, 1);
  assert.match(f.get('owed-text').textContent, /座號 1　＋2/);
  f.award();
  f.award();
  await f.tick();
  const saved = JSON.parse(f.files.get(main));
  assert.equal(saved.students[0].xp, 3);
  assert.deepEqual(saved.log.slice(0, 2).map(e => e.id), ['other-award', 'other-note']);
  assert.equal(saved.log.length, 4);
  assert.equal(f.files.get(today), external);
  assert.match(f.get('save-state').textContent, /^已存檔/);

  await f.get('btn-reload').click();
  await f.settle();
  assert.equal(f.get('banner').hidden, true);
});

test('a save that waited for another tab compares the file after that tab has written', async t => {
  const f = await fixture(t);
  const turn = Promise.withResolvers();
  f.ctx.navigator = { locks: { request: async (name, fn) => { await turn.promise; return fn(); } } };
  f.award();
  f.fireSaveTimer();
  await nextTurn();
  const external = editedElsewhere(f.raw);
  f.files.set(main, external);
  turn.resolve();
  await nextTurn();
  await f.settle();
  assert.equal(f.files.get(main), external);
  assert.equal(f.get('save-state').textContent, '存檔失敗');
});

for (const [label, broken] of [['deleted', undefined], ['corrupt', '{']]) {
  test(`a ${label} class file is not replaced, and reload keeps the scores on screen`, async t => {
    const f = await fixture(t);
    f.award();
    await f.tick();
    f.saved(1);
    const good = f.files.get(main);
    if (broken === undefined) f.files.delete(main);
    else f.files.set(main, broken);
    f.award();
    f.fireSaveTimer();
    await nextTurn();
    assert.equal(f.files.get(main), broken);
    f.acceptConfirm();
    await f.get('btn-reload').click();
    assert.equal(f.files.get(main), broken);
    assert.equal(f.state.data.students[0].xp, 2);
    assert.equal(f.state.readOnly, false);
    assert.equal(f.get('banner').hidden, false);
    f.files.set(main, good);
    await f.retry();
    f.saved(2);
  });
}

test('a write that landed although it reported an error is not taken for a change elsewhere', async t => {
  const f = await fixture(t);
  f.failAfterNextClose();
  f.award();
  await f.tick();
  assert.equal(f.get('save-state').textContent, '存檔失敗');
  await f.retry();
  f.saved(1);
  assert.equal(f.get('banner').hidden, true);

  // 寫進去之後別處又改了：清單不可以再列已經在檔案裡的那一分
  f.failAfterNextClose();
  f.award();
  await f.tick();
  f.files.set(main, editedElsewhere(f.files.get(main)));
  f.award();
  await f.tick();
  assert.match(f.get('save-error-text').textContent, /座號 1　＋1$/);
});

test('reload before the save timer also lists what the changed file lacks', async t => {
  const f = await fixture(t);
  f.award();
  f.files.set(main, editedElsewhere(f.raw));
  f.acceptConfirm();
  await f.get('btn-reload').click();
  assert.equal(f.state.data.students[0].xp, 1);
  assert.match(f.get('owed-text').textContent, /座號 1　＋1/);
  f.assertUnloadWarning(true);   // 還沒補上，關頁前要提醒
});

test('a second conflict lists only the new change once the first list is made up', async t => {
  const f = await fixture(t);
  f.acceptConfirm();
  f.award(); f.award();
  f.files.set(main, editedElsewhere(f.raw));
  await f.tick();
  await f.get('btn-reload').click();
  f.award(); f.award();
  await f.tick();   // 上一份補完，也存好了
  f.award();
  f.files.set(main, editedElsewhere(f.files.get(main)));
  await f.tick();
  await f.get('btn-reload').click();
  assert.match(f.get('owed-text').textContent, /座號 1　＋1/);
  assert.doesNotMatch(f.get('owed-text').textContent, /＋2|又一次/);
});

test('points made up just before a reload are saved first', async t => {
  const f = await fixture(t);
  f.acceptConfirm();
  f.award(); f.award();
  f.files.set(main, editedElsewhere(f.raw));
  await f.tick();
  await f.get('btn-reload').click();
  f.award(); f.award();
  await f.get('btn-reload').click();   // 自動存檔還沒到期
  await f.settle();
  assert.equal(JSON.parse(f.files.get(main)).students[0].xp, 3);
  assert.equal(f.state.data.students[0].xp, 3);
  assert.equal(f.get('banner').hidden, true);
});

test('the list of unsaved changes survives a second conflict and a declined reload', async t => {
  const f = await fixture(t);
  f.acceptConfirm();
  f.award(); f.award();
  f.files.set(main, editedElsewhere(f.raw));
  await f.tick();
  await f.get('btn-reload').click();
  f.award();
  f.files.set(main, editedElsewhere(f.files.get(main)));
  await f.tick();
  f.acceptConfirm(message => !/上一份/.test(message));
  await f.get('btn-reload').click();
  assert.match(f.get('owed-text').textContent, /座號 1　＋2[^]*又一次沒存進去[^]*座號 1　＋1/);

  f.acceptConfirm(false);
  await f.get('btn-reload').click();
  assert.match(f.get('owed-text').textContent, /座號 1　＋2/);
  assert.equal(f.state.readOnly, false);

  // 其他訊息蓋不掉清單，檔案回來後也還在
  const good = f.files.get(main);
  f.files.delete(main);
  await f.get('btn-reload').click();
  assert.match(f.get('banner-text').textContent, /^沒有重新載入/);
  assert.match(f.get('owed-text').textContent, /座號 1　＋2/);
  f.files.set(main, good);

  // 更換資料夾問到一半反悔：剛補的分數仍會存檔
  f.award();
  f.acceptConfirm(message => /更換資料夾/.test(message));
  await f.get('btn-disconnect').click();
  assert.equal(f.state.savedSeq === f.state.dataSeq, false);
  await f.tick();
  assert.equal(f.files.get(main) === good, false);
  f.acceptConfirm();
  await f.get('btn-reload').click();
  assert.equal(f.get('banner').hidden, true);
  f.assertUnloadWarning(false);
});

test('an award during a reload is refused instead of lost, and a declined reload still saves', async t => {
  const f = await fixture(t);
  const loading = f.get('btn-reload').click();
  f.pressEnter();
  assert.equal(f.state.dataSeq, 0);
  await loading;
  f.award();
  const declined = f.get('btn-reload').click();
  f.fireSaveTimer();
  await declined;
  await nextTurn();
  await f.settle();
  f.saved(1);
});

for (const [label, broken] of [['deleted', undefined], ['corrupt', '{']]) {
  test(`reloading a ${label} class file keeps saved scores on screen and creates nothing`, async t => {
    const f = await fixture(t);
    f.award();
    await f.tick();
    f.saved(1);
    const good = f.files.get(main);
    if (broken === undefined) f.files.delete(main);
    else f.files.set(main, broken);
    await f.get('btn-reload').click();
    assert.equal(f.files.get(main), broken);
    assert.equal(f.state.data.students[0].xp, 1);
    assert.equal(f.state.readOnly, false);
    assert.match(f.get('banner-text').textContent, /^沒有重新載入/);
    f.files.set(main, good);
    await f.get('btn-reload').click();
    assert.equal(f.get('banner').hidden, true);
  });
}

test('unload warns while an award is queued, failed or writing', async t => {
  const f = await fixture(t);
  f.assertUnloadWarning(false);
  f.block('open ' + today);
  f.award();
  f.assertUnloadWarning(true);
  await f.tick();
  f.failed();
  f.assertUnloadWarning(true);

  f.block(null);
  const close = f.pauseMainClose();
  f.hidePage();
  await close.reached;
  try {
    f.assertUnloadWarning(true);
  } finally {
    close.resume();
  }
  await f.settle();
  f.saved(1);
  f.assertUnloadWarning(false);
});

test('class selection resets while a write is pending and preserves both awards', async t => {
  const f = await fixture(t);
  const otherRaw = f.files.get(other);
  const close = f.pauseMainClose();
  f.award();
  f.fireSaveTimer();
  await close.reached;
  const select = f.get('class-select');
  try {
    f.award();
    select.value = 'other';
    select.change({ target: select });
    await nextTurn();
    assert.equal(select.value, 'synthetic');
    assert.equal(f.state.classId, 'synthetic');
    assert.match(f.get('save-state').textContent, /稍後再切班/);
    assert.equal(f.state.data.students[0].xp, 2);
    assert.equal(f.files.get(main), f.raw);
    assert.equal(f.files.get(other), otherRaw);
  } finally {
    close.resume();
  }
  await f.settle();
  f.saved(2);
  assert.equal(f.files.get(today), f.raw);
  select.value = 'other';
  select.change({ target: select });
  await f.settle();
  assert.equal(f.state.classId, 'other');
  assert.equal(f.files.get(other), otherRaw);
  assert.equal(JSON.parse(f.files.get(main)).students[0].xp, 2);
});

test('a second class selection while the first flushes cannot desynchronize the selector', async t => {
  const f = await fixture(t);
  const select = f.get('class-select');
  const close = f.pauseMainClose();
  f.award();
  select.value = 'other';
  select.change({ target: select });
  await close.reached;
  try {
    select.value = 'third';
    select.change({ target: select });
    await nextTurn();
    assert.equal(f.state.classId, 'synthetic');
  } finally {
    close.resume();
  }
  await f.settle();
  assert.equal(f.state.classId, 'other');
  assert.equal(select.value, f.state.classId);
  assert.equal(JSON.parse(f.files.get(main)).students[0].xp, 1);
});

test('awards and overlapping class changes are blocked during a delayed class read', async t => {
  const f = await fixture(t);
  const select = f.get('class-select');
  const reached = Promise.withResolvers();
  const release = Promise.withResolvers();
  const dir = f.state.dirHandle;
  const open = dir.getFileHandle.bind(dir);
  dir.getFileHandle = async (name, options) => {
    if (name === other) {
      reached.resolve();
      await release.promise;
    }
    return open(name, options);
  };
  const old = f.state.data;
  const targetRaw = f.files.get(other);
  select.value = 'other';
  select.change({ target: select });
  await reached.promise;
  try {
    f.pressEnter();
    assert.equal(old.students[0].xp, 0);
    assert.equal(f.state.saveTimer, null);
    select.value = 'synthetic';
    select.change({ target: select });
    await nextTurn();
    assert.equal(f.state.classId, 'other');
  } finally {
    release.resolve();
  }
  await f.settle();
  assert.equal(select.value, 'other');
  assert.equal(f.state.data.class_id, 'other');
  assert.equal(f.state.readOnly, false);
  assert.equal(f.files.get(main), f.raw);
  assert.equal(f.files.get(other), targetRaw);
});

test('a failed main write aborts the stream and keeps its original error', async t => {
  const f = await fixture(t);
  f.block('write ' + main);
  f.award();
  await f.tick();
  f.failed();
  assert.ok(f.trace().includes('abort ' + main));
  assert.ok(!f.trace().includes('close ' + main));
  assert.ok(f.trace().includes('error 寫入失敗 NotAllowedError'));
  assert.equal(f.files.get(today), f.raw);
  f.block(null);
  f.setPermissionResponse(() => 'granted');
  await f.clickRetry();
  await f.settle();
  f.saved(1);
  assert.equal(f.files.get(today), f.raw);
  assert.ok(!f.trace().includes('open ' + today));
});
