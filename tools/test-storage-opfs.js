// Run with Node and Playwright. No rendered app, directory picker or OS permission changes.
// Parse the real HTML into a detached document and use only a fresh context's OPFS.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

(async () => {
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try {
    const page = await browser.newPage({ timezoneId: 'Asia/Taipei' });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => route.request().url() === 'http://localhost/'
      ? route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }) : route.abort());
    await page.goto('http://localhost/');
    await page.clock.setFixedTime(new Date('2026-12-20T04:00:00Z'));
    const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const source = ['config', 'model', 'storage', 'main'].map(name => read('js/' + name + '.js')).join('\n');
    const result = await page.evaluate(async ({ source, html }) => {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const el = id => doc.getElementById(id);
      // Only the panel and drawing routines are stubs. Use real listeners, timers and streams.
      const app = new Function('document', source + `
        const appearanceEditorOpen = () => false, noteModalOpen = () => false,
          editKeyDown = () => false, lotteryActive = () => false, panelIsOpen = () => true,
          panelCat = () => ({ student: S.data.students[0] }), refreshPanel = () => {};
        return { S, wireControls, loadFromDisk, createFreshData, isDirty };
      `)(doc);
      const { S } = app;
      const dir = await navigator.storage.getDirectory();
      const name = 'synthetic-2026-12-20.json';
      const main = await dir.getFileHandle('synthetic.json', { create: true });
      const data = app.createFreshData('synthetic', 1);
      data.students[0].name = '合成';
      const original = JSON.stringify(data) + '\n';
      const stream = await main.createWritable();
      await stream.write(original);
      await stream.close();
      const readText = async handle => (await handle.getFile()).text();
      let denied = true;
      const open = FileSystemFileHandle.prototype.createWritable;
      FileSystemFileHandle.prototype.createWritable = async function (...args) {
        if (this.name === name && denied) throw new DOMException('synthetic', 'NotAllowedError');
        return open.apply(this, args);
      };
      const requests = [];
      dir.requestPermission = async options => {
        requests.push(options.mode);
        if (requests.length === 1) return 'denied';
        denied = false;
        return 'granted';
      };
      Object.assign(S, { stage: el('stage'), dirHandle: dir, classId: 'synthetic' });
      if (!await app.loadFromDisk()) throw Error('fixture load failed');
      app.wireControls();
      const wait = async predicate => {
        const limit = performance.now() + 5000;
        while (!predicate()) {
          if (performance.now() > limit) throw Error('timed out: ' + el('save-state').textContent);
          await new Promise(resolve => setTimeout(resolve, 10));
        }
      };
      const enter = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      const warns = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
      const retry = el('btn-retry-save');
      const retryAvailable = () => !retry.closest('[hidden]') && !retry.disabled;
      enter();
      await wait(() => !S.saving && !S.saveTimer && retryAvailable());
      const backups = await dir.getDirectoryHandle('backups');
      const backup = await backups.getFileHandle(name);
      const first = { mainUnchanged: await readText(main) === original,
        backupSize: (await backup.getFile()).size, warns: warns(), prompts: requests.length };
      retry.dispatchEvent(new Event('click'));
      await wait(() => !S.saving);
      const refused = { mainUnchanged: await readText(main) === original,
        dirty: app.isDirty(), canRetry: retryAvailable(), xp: S.data.students[0].xp };
      enter();
      retry.dispatchEvent(new Event('click'));
      await wait(() => !S.saving && !app.isDirty());
      const saved = JSON.parse(await readText(main));
      return { first, refused, requests, recovered: {
        xp: saved.students[0].xp, log: saved.log.length, backupExact: await readText(backup) === original,
        warns: warns(), retryVisible: retryAvailable(), seq: [S.savedSeq, S.dataSeq],
      } };
    }, { source, html: read('index.html') });
    console.log('Headless Chrome', browser.version(), JSON.stringify(result));
    assert.deepEqual(errors, []);
    assert.deepEqual(result, {
      first: { mainUnchanged: true, backupSize: 0, warns: true, prompts: 0 },
      refused: { mainUnchanged: true, dirty: true, canRetry: true, xp: 1 },
      requests: ['readwrite', 'readwrite'],
      recovered: { xp: 2, log: 2, backupExact: true, warns: false, retryVisible: false, seq: [2, 2] },
    });
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
