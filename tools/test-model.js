const fs = require('fs'), vm = require('vm'), path = require('path');
const ROOT = path.resolve(__dirname, '..');
const ctx = { console, Math, Date, Number, JSON, Array, Set, String, Object };
vm.createContext(ctx);
for (const f of ['js/config.js', 'js/model.js']) {
  // vm 的 sandbox 不會暴露 const 宣告，改成 var 才能從外面取用
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/^const /gm, 'var '), ctx);
}

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); }
}

console.log('\n=== 等級推導 ===');
check('xp 0 -> Lv 0', ctx.levelFromXp(0) === 0);
check('xp 2 -> Lv 0（未滿 3 分不升級）', ctx.levelFromXp(2) === 0);
check('xp 3 -> Lv 1', ctx.levelFromXp(3) === 1);
check('xp 29 -> Lv 9', ctx.levelFromXp(29) === 9);
check('xp 30 -> Lv 10', ctx.levelFromXp(30) === 10);
check('xp 999 仍夾在 Lv 10', ctx.levelFromXp(999) === 10);
check('LEVEL_TITLES 有 MAX_LEVEL+1 項', ctx.CONFIG.LEVEL_TITLES.length === ctx.CONFIG.MAX_LEVEL + 1, ctx.CONFIG.LEVEL_TITLES.length);
check('XP_MAX / XP_PER_LEVEL === MAX_LEVEL', ctx.CONFIG.XP_MAX / ctx.CONFIG.XP_PER_LEVEL === ctx.CONFIG.MAX_LEVEL);

console.log('\n=== 加分 ===');
let d = ctx.createFreshData('t', 3);
const id = d.students[0].id;
let r = ctx.awardXp(d, id, 1);
check('加分成功', r.ok === true);
check('xp 變成 1', d.students[0].xp === 1);
check('log 追加一筆', d.log.length === 1);
check('log 記錄 xp_after', d.log[0].xp_after === 1);
check('第一次加分不算升級', r.leveledUp === false);
ctx.awardXp(d, id, 1);
r = ctx.awardXp(d, id, 1);
check('第三次加分觸發升級', r.leveledUp === true && r.toLevel === 1, r);
check('log 累積三筆', d.log.length === 3);

console.log('\n=== 滿分封頂 ===');
d = ctx.createFreshData('t', 1);
const id2 = d.students[0].id;
for (let i = 0; i < 40; i++) ctx.awardXp(d, id2, 1);
check('xp 停在 XP_MAX', d.students[0].xp === ctx.CONFIG.XP_MAX, d.students[0].xp);
check('等級停在 MAX_LEVEL', ctx.levelFromXp(d.students[0].xp) === ctx.CONFIG.MAX_LEVEL);
check('log 只有 XP_MAX 筆（封頂後不再寫紀錄）', d.log.length === ctx.CONFIG.XP_MAX, d.log.length);
r = ctx.awardXp(d, id2, 1);
check('封頂後回傳 maxed 且不改變資料', r.ok === false && r.reason === 'maxed');
check('isMaxed 為 true', ctx.isMaxed(d.students[0]) === true);

console.log('\n=== schema 容錯 ===');
const messy = {
  students: [
    { name: '甲', xp: 5 },                        // 缺 id / seat
    { id: 'dup', seat: 2, name: '乙', xp: '7' },  // xp 是字串
    { id: 'dup', seat: 3, name: '丙', xp: -4 },   // id 重複 + 負分
    { id: 'x4', seat: 4, name: '丁', xp: 999 },   // 超過上限
    'not an object',
  ],
  log: [
    { id: 'e1', student_id: 'x4', delta: 1, xp_after: 1 },
    null,
  ],
};
const { data: nd, warnings } = ctx.normalizeData(messy, 'cls');
check('略過非物件的學生', nd.students.length === 4, nd.students.length);
check('自動補 id', !!nd.students[0].id);
check('自動補 seat', nd.students[0].seat === 1);
check('字串分數轉成數字', nd.students[1].xp === 7);
check('負分修正為 0', nd.students[2].xp === 0);
check('超過上限夾到 XP_MAX', nd.students[3].xp === ctx.CONFIG.XP_MAX);
check('重複 id 被改掉', nd.students[1].id !== nd.students[2].id);
check('有效紀錄保留', nd.log.length === 1, nd.log.length);
check('有發出警告', warnings.length >= 5, warnings.length);
check('version 標成 2', nd.version === 2);

console.log('\n=== 紀錄只增不減 ===');
d = ctx.createFreshData('t', 2);
const a = d.students[0].id, b = d.students[1].id;
ctx.awardXp(d, a, 1); ctx.awardXp(d, b, 1); ctx.awardXp(d, a, 1);
check('recentLogFor 只取該學生', ctx.recentLogFor(d, a, 10).length === 2);
check('recentLogFor 新的在前', ctx.recentLogFor(d, a, 10)[0].xp_after === 2);
check('log 全域仍有 3 筆', d.log.length === 3);
const ids = new Set(d.log.map(e => e.id));
check('每筆 log 的 id 唯一', ids.size === 3);

console.log('\n=== 今日之星：這次開網頁之後的淨加分 ===');
d = ctx.createFreshData('t', 3);
const g1 = d.students[0].id, g2 = d.students[1].id;
ctx.awardXp(d, g1, 1);
d.log[0].ts = '2020-01-01T08:00:00+08:00';   // 上一節課加的分
const since = Date.now() - 1000;
ctx.awardXp(d, g1, 1); ctx.awardXp(d, g2, 1); ctx.awardXp(d, g2, 1);
let gains = ctx.gainsSince(d, since);
check('上一節課的分不算', gains[g1] === 1, gains);
check('這節課的分照算', gains[g2] === 2, gains);
check('沒有加分的學生不出現', !(d.students[2].id in gains), gains);
const lastG2 = d.log[d.log.length - 1].id;
const u = ctx.undoEvent(d, lastG2);
gains = ctx.gainsSince(d, since);
check('復原會扣回去', gains[g2] === 1, gains);
ctx.cancelUndo(d, u.undoEvent.id);
gains = ctx.gainsSince(d, since);
check('取消復原再加回來', gains[g2] === 2, gains);
ctx.logNote(d, g1, '吵鬧');
check('登記不影響今日之星', ctx.gainsSince(d, since)[g1] === 1);

d = ctx.createFreshData('t', 2);
const h1 = d.students[0].id;
ctx.awardXp(d, h1, 1); ctx.awardXp(d, h1, 1);
d.log[0].ts = ''; d.log[1].ts = 'not a date';
check('沒有時間或時間看不懂的紀錄不算', !(h1 in ctx.gainsSince(d, Date.now() - 1000)));
ctx.awardXp(d, h1, 1);
const sameSecond = Date.parse(d.log[2].ts);
check('跟開網頁同一秒加的分照算', ctx.gainsSince(d, sameSecond)[h1] === 1);

console.log('\n=== 還沒存進檔案的變更 ===');
d = ctx.createFreshData('t', 3);
const [k1, k2, k3] = d.students.map(s => s.id);
ctx.awardXp(d, k1, 1);
const savedNote = ctx.logNote(d, k3, '合成').event.id;
const savedRaw = JSON.stringify(d);
check('沒有變更時是空的', ctx.unsavedChanges(savedRaw, d).length === 0);
ctx.awardXp(d, k2, 1); ctx.awardXp(d, k2, 1); ctx.logNote(d, k2, '合成');
ctx.undoEvent(d, d.log[0].id);
ctx.undoNote(d, savedNote);
d.students[2].isHelper = true;
d.students[2].appearance = { species: 'cow', base: 0, accessory: -1 };
const unsaved = ctx.unsavedChanges(savedRaw, d).map(c => c.student.id + ' ' + c.items.join(','));
check('只列檔案裡沒有的加分、復原、登記與標記', JSON.stringify(unsaved) === JSON.stringify([
  k1 + ' －1', k2 + ' ＋2,登記 1 筆', k3 + ' 撤銷登記 1 筆,設為小老師,換形象',
]), unsaved);

// 檔案現在的內容已經有的變更不再列，老師照清單補才不會重複
const other = ctx.normalizeData(JSON.parse(savedRaw), 'x').data;
ctx.undoEvent(other, other.log[0].id);
ctx.undoNote(other, savedNote);
other.students[2].isHelper = true;
const rest = ctx.unsavedChanges(savedRaw, d, JSON.stringify(other)).map(c => c.student.id + ' ' + c.items.join(','));
check('另一邊做過的復原、撤銷與標記不再列', JSON.stringify(rest) === JSON.stringify([
  k2 + ' ＋2,登記 1 筆', k3 + ' 換形象',
]), rest);
check('自己的內容其實已經寫進檔案時是空的', ctx.unsavedChanges(savedRaw, d, JSON.stringify(d)).length === 0);
// 兩個分頁抽到同一個紀錄 id：對方的紀錄不能當成自己的已經存好
const clash = ctx.normalizeData(JSON.parse(savedRaw), 'x').data;
ctx.awardXp(clash, k3, 1);
const mineClash = ctx.normalizeData(JSON.parse(savedRaw), 'x').data;
ctx.awardXp(mineClash, k2, 1);
clash.log[2].id = mineClash.log[2].id;
check('紀錄 id 剛好相同時仍列出自己沒存的分數',
  ctx.unsavedChanges(savedRaw, mineClash, JSON.stringify(clash)).map(c => c.student.id + ' ' + c.items.join()).join() === k2 + ' ＋1');
// 滿分時取消復原：紀錄寫 ＋1，分數其實沒變
const full = ctx.normalizeData(JSON.parse(savedRaw), 'x').data;
full.students[0].xp = ctx.CONFIG.XP_MAX; full.log[0].xp_after = ctx.CONFIG.XP_MAX;
const fullRaw = JSON.stringify(full);
const undo = ctx.undoEvent(full, full.log[0].id);
ctx.awardXp(full, k1, 1);
ctx.cancelUndo(full, undo.undoEvent.id);
check('滿分時復原、加分、取消復原，已寫進檔案就沒有要補的',
  full.log.length === 5 && full.students[0].xp === ctx.CONFIG.XP_MAX && ctx.unsavedChanges(fullRaw, full, JSON.stringify(full)).length === 0);
check('同樣的操作沒寫進檔案時也不用補', ctx.unsavedChanges(fullRaw, full).length === 0);
// 存好的復原取消後又再復原一次：分數沒變，另一邊改了別的也不能列出 ＋1
const again = ctx.normalizeData(JSON.parse(savedRaw), 'x').data;
const firstUndo = ctx.undoEvent(again, again.log[0].id).undoEvent.id;
const againRaw = JSON.stringify(again);
ctx.cancelUndo(again, firstUndo); ctx.undoEvent(again, again.log[0].id);
const againDisk = ctx.normalizeData(JSON.parse(againRaw), 'x').data;
ctx.awardXp(againDisk, k3, 1);
check('取消復原後再復原一次，沒有要補的', again.log.length === 5 &&
  ctx.unsavedChanges(againRaw, again, JSON.stringify(againDisk)).length === 0);
const undoneNote = JSON.parse(savedRaw);
const n = ctx.normalizeData(undoneNote, 'x').data;
ctx.undoNote(n, ctx.logNote(n, k2, '合成').event.id);
check('登記後又撤銷、都沒存的不列', ctx.unsavedChanges(savedRaw, n).length === 0);
const noId = JSON.parse(savedRaw);
delete noId.students[1].id; noId.log = [];
const noIdRaw = JSON.stringify(noId);
const repaired = ctx.normalizeData(noId, 'x').data;
repaired.students[1].isHelper = true;
ctx.awardXp(repaired, repaired.students[1].id, 1);
check('檔案裡缺 id 的學生也列得出來', ctx.unsavedChanges(noIdRaw, repaired).map(c => c.items.join(',')).join() === '＋1,設為小老師');

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
