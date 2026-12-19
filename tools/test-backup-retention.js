// Run with Node and Playwright Chromium. Only the disposable browser's OPFS is used.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ timezoneId: 'Asia/Taipei' });
    await page.clock.setFixedTime(new Date('2026-12-19T04:00:00Z'));
    const root = path.resolve(__dirname, '..');
    const raw = JSON.stringify({ version: 2, class_id: 'class-data', log: [],
      students: [{ id: 'fixture', seat: 1, name: '測試', xp: 0, note: '' }] });
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'http://localhost') return route.abort();
      if (url.pathname.startsWith('/data/')) return route.fulfill({ json: JSON.parse(raw) });
      const file = path.resolve(root, '.' + url.pathname);
      if (!file.startsWith(root + path.sep)) return route.abort();
      return route.fulfill({ path: file }).catch(() => route.abort());
    });
    await page.addInitScript(() => {
      window.showDirectoryPicker = () => navigator.storage.getDirectory();
    });
    await page.goto('http://localhost/index.html');
    await page.waitForFunction(() => S.bundle && S.cats.length);
    const days = Array.from({ length: 31 }, (_, i) =>
      'class-data-2020-01-' + String(i + 1).padStart(2, '0') + '.json');
    const protectedNames = [
      'class-data-1-a-2020-01-01.json', 'class-data-west-2020-01-01.json',
      'class-data-import-20200101-120000.json', 'other-2020-01-01.json',
      'class-data-2020-02-31.json', 'class-data-archive.json'
    ];
    const today = await page.evaluate(async ({ names, raw }) => {
      const dir = await navigator.storage.getDirectory();
      const backups = await dir.getDirectoryHandle('backups', { create: true });
      async function write(folder, name, text) {
        const file = await folder.getFileHandle(name, { create: true });
        const writer = await file.createWritable();
        await writer.write(text);
        await writer.close();
      }
      await write(dir, 'class-data.json', raw);
      for (const name of names) await write(backups, name, JSON.stringify({ name }));
      return 'class-data-' + todayStamp() + '.json';
    }, { names: [...days, ...protectedNames], raw });
    await page.dispatchEvent('#btn-connect', 'click');
    await page.waitForFunction(() => !S.readOnly && S.data.students[0].id === 'fixture');
    await page.evaluate(() => openPanel(S.cats[0]));
    for (let i = 1; i <= 2; i++) {
      await page.dispatchEvent('.award-primary', 'click');
      await page.waitForFunction(n => S.savedSeq >= n && !isDirty(), i);
      const actual = await page.evaluate(async () => {
        const dir = await navigator.storage.getDirectory();
        const backups = await dir.getDirectoryHandle('backups');
        const result = {};
        for await (const [name, handle] of backups.entries()) {
          result[name] = await (await handle.getFile()).text();
        }
        const saved = await (await dir.getFileHandle('class-data.json')).getFile();
        return { backups: result, xp: JSON.parse(await saved.text()).students[0].xp };
      });
      assert.equal(actual.xp, i);
      const expected = Object.fromEntries([...days.slice(2), ...protectedNames]
        .map(name => [name, JSON.stringify({ name })]));
      expected[today] = raw;
      console.log('Save', i, 'daily:', [...days, today].filter(n => n in actual.backups).length,
        'missing:', Object.keys(expected).filter(n => !(n in actual.backups)));
      assert.deepEqual(actual.backups, expected);
    }
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
