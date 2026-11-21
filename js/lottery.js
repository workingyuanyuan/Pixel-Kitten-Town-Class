/* =====================================================================
 * lottery.js — 抽籤：抽一位同學回答問題
 * =====================================================================
 * 按下工具列的 🎲，畫面變暗，一盞聚光燈在貓之間跳來跳去，越跳越慢，
 * 最後落在一隻貓身上，跳出名字卡。
 *
 * 公平性：同一個班級裡，每個人都被抽過一輪之後才會重新開始（抽籤袋），
 * 不會有人連續被抽到、也不會有人整節課都沒被抽到。重新整理網頁就重來。
 *
 * 畫面全部畫在 UI 層（#labels，螢幕原生解析度），不動到像素層與資料，
 * 抽籤不會加分也不會寫進紀錄。
 * ===================================================================== */

const LOT = {
  phase: 'idle',      // idle | spin | land | show
  t: 0,               // 目前階段已經過幾秒
  hops: [],           // [{ cat, at }]：第幾秒跳到哪一隻
  hopIdx: 0,
  from: null,         // 聚光燈上一個位置（UI 層座標）
  target: null,       // 最後抽中的貓
  bags: {},           // classId -> 還沒被抽過的學生 id
  sparks: [],
  audio: null,
  onPick: null,       // 抽中後按「查看」要做的事（main.js 給）
  cardEl: null,
};

const LOT_SPIN = 3.6;     // 跳動總長（秒）
const LOT_PAUSE = 0.35;   // 落定前屏息的停頓
const LOT_LAND = 0.7;     // 落定動畫

function lotteryActive() { return LOT.phase !== 'idle'; }
function lotteryBusy() { return LOT.phase === 'spin' || LOT.phase === 'land'; }

function initLottery({ onPick }) {
  LOT.onPick = onPick;
  LOT.cardEl = document.getElementById('lottery-card');
  document.getElementById('lottery-again').addEventListener('click', (e) => {
    e.stopPropagation();
    startLotteryAgain();
  });
  document.getElementById('lottery-view').addEventListener('click', (e) => {
    e.stopPropagation();
    const cat = LOT.target;
    stopLottery();
    if (cat && LOT.onPick) LOT.onPick(cat);
  });
  document.getElementById('lottery-close').addEventListener('click', (e) => {
    e.stopPropagation();
    stopLottery();
  });
}

/* 從抽籤袋裡拿一個。袋子空了（或名單變了）就重新裝滿。 */
function drawFromBag(cats, classId) {
  const ids = new Set(cats.map((c) => c.student.id));
  let bag = (LOT.bags[classId] || []).filter((id) => ids.has(id));
  if (!bag.length) bag = [...ids];
  const id = bag[Math.floor(Math.random() * bag.length)];
  LOT.bags[classId] = bag.filter((x) => x !== id);
  return cats.find((c) => c.student.id === id);
}

function lotteryProgress(cats, classId) {
  const left = (LOT.bags[classId] || []).length;
  const total = cats.length;
  // 袋子剛被抽空時代表這一輪剛好抽完
  return { done: total - left, total };
}

/* 排好跳動的時間表：一開始很快，越來越慢，最後一跳一定是抽中的那隻。 */
function planHops(cats, target, total) {
  const hops = [];
  let t = 0, prev = null;
  const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const D = reduce ? 1.6 : total;
  while (true) {
    const p = Math.min(1, t / D);
    const gap = 0.07 + 0.5 * Math.pow(p, 2.4);
    if (t + gap > D) break;
    t += gap;
    let cat;
    if (cats.length === 1) cat = target;
    else {
      do { cat = cats[Math.floor(Math.random() * cats.length)]; }
      while (cat === prev || (cats.length > 2 && cat === target && D - t > 0.4));
    }
    hops.push({ cat, at: t });
    prev = cat;
  }
  // 最後一跳換成抽中的貓；如果前一跳剛好也是牠，往前換一個別的
  if (hops.length) {
    hops[hops.length - 1].cat = target;
    const h = hops[hops.length - 2];
    if (h && h.cat === target && cats.length > 1) {
      h.cat = cats.find((c) => c !== target);
    }
  } else {
    hops.push({ cat: target, at: 0.1 });
  }
  return hops;
}

function startLottery(cats, classId) {
  if (!cats || !cats.length) return false;
  releaseTarget();
  LOT.classId = classId;
  LOT.cats = cats;
  LOT.target = drawFromBag(cats, classId);
  LOT.hops = planHops(cats, LOT.target, LOT_SPIN);
  LOT.hopIdx = -1;
  LOT.from = null;
  LOT.sparks = [];
  LOT.t = 0;
  LOT.phase = 'spin';
  hideLotteryCard();
  document.body.classList.add('lottery-on');
  return true;
}

function startLotteryAgain() {
  if (lotteryBusy()) return;
  startLottery(LOT.cats, LOT.classId);
}

function stopLottery() {
  releaseTarget();
  LOT.phase = 'idle';
  LOT.target = null;
  hideLotteryCard();
  document.body.classList.remove('lottery-on');
}

/* 抽中的貓在名字卡顯示期間站著不動，聚光燈才不會追著跑 */
function holdTarget(cat) {
  cat.held = true;
  cat.mode = 'idle';
  if (typeof playLevelUp === 'function') playLevelUp(cat);
}
function releaseTarget() {
  if (LOT.target) LOT.target.held = false;
}

/* ---------------------------------------------------------------------
 * 更新
 * ------------------------------------------------------------------- */
function updateLottery(dt) {
  if (LOT.phase === 'idle') return;
  LOT.t += dt;

  for (let i = LOT.sparks.length - 1; i >= 0; i--) {
    const s = LOT.sparks[i];
    s.t += dt;
    s.vy += 160 * dt;
    s.x += s.vx * dt; s.y += s.vy * dt;
    if (s.t > s.life) LOT.sparks.splice(i, 1);
  }

  if (LOT.phase === 'spin') {
    while (LOT.hopIdx + 1 < LOT.hops.length && LOT.hops[LOT.hopIdx + 1].at <= LOT.t) {
      LOT.hopIdx++;
      LOT.hopT = LOT.hops[LOT.hopIdx].at;
      LOT.from = LOT.cur ? { ...LOT.cur } : null;
      const last = LOT.hopIdx === LOT.hops.length - 1;
      tick(last ? 620 : 900 + Math.random() * 200, last ? 0.12 : 0.05);
      if (last) holdTarget(LOT.target);
    }
    const end = LOT.hops[LOT.hops.length - 1].at;
    if (LOT.t >= end + LOT_PAUSE) { LOT.phase = 'land'; LOT.t = 0; burst(); fanfare(); }
  } else if (LOT.phase === 'land') {
    if (LOT.t >= LOT_LAND) { LOT.phase = 'show'; LOT.t = 0; showLotteryCard(); }
  }
}

/* ---------------------------------------------------------------------
 * 繪製（UI 層，呼叫前 lctx 已平移到地圖左上角）
 * ------------------------------------------------------------------- */
function catCenter(cat, scale) {
  return { x: (cat.x + TILE_SIZE / 2) * scale, y: (cat.y + TILE_SIZE / 2) * scale };
}

function spotRadius(scale, ui) {
  return Math.max(TILE_SIZE * scale * 1.15, 30 * ui);
}

function easeOutBack(x) {
  const c1 = 1.70158, c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
}

/* 目前聚光燈的位置與大小 */
function spotNow(scale, ui) {
  const R = spotRadius(scale, ui);
  if (LOT.phase === 'spin') {
    if (LOT.hopIdx < 0) return null;
    const to = catCenter(LOT.hops[LOT.hopIdx].cat, scale);
    // 每一跳用很短的時間滑過去，看得出是「移動」而不是瞬間換位
    const k = LOT.from ? Math.min(1, (LOT.t - LOT.hopT) / 0.09) : 1;
    const e = 1 - Math.pow(1 - k, 3);
    const p = LOT.from ? { x: LOT.from.x + (to.x - LOT.from.x) * e, y: LOT.from.y + (to.y - LOT.from.y) * e } : to;
    LOT.cur = p;
    const lastHop = LOT.hopIdx === LOT.hops.length - 1;
    return { ...p, r: R * (lastHop ? 1 : 1.05) };
  }
  const c = catCenter(LOT.target, scale);
  LOT.cur = c;
  if (LOT.phase === 'land') {
    const k = Math.min(1, LOT.t / LOT_LAND);
    return { ...c, r: R * (0.55 + 0.45 * easeOutBack(k)) };
  }
  return { ...c, r: R * (1 + 0.04 * Math.sin(LOT.t * 4)) };
}

/* 名字底下那層：整片變暗，聚光燈處挖空 */
function drawLotteryUnder(lctx, scale, uiMin) {
  if (LOT.phase === 'idle') return;
  const ui = Math.max(uiMin, scale);
  const W = lctx.canvas.width, H = lctx.canvas.height;
  const m = lctx.getTransform();
  const fadeIn = LOT.phase === 'spin' ? Math.min(1, LOT.t / 0.3) : 1;
  const dim = (LOT.phase === 'show' ? 0.5 : 0.62) * fadeIn;

  const s = spotNow(scale, ui);
  lctx.save();
  lctx.fillStyle = `rgba(10, 8, 24, ${dim})`;
  lctx.beginPath();
  lctx.rect(-m.e, -m.f, W, H);
  if (s) {
    lctx.moveTo(s.x + s.r, s.y);
    lctx.arc(s.x, s.y, s.r, 0, Math.PI * 2, true);
  }
  lctx.fill('evenodd');

  // 聚光燈邊緣柔一點
  if (s) {
    const g = lctx.createRadialGradient(s.x, s.y, s.r * 0.75, s.x, s.y, s.r);
    g.addColorStop(0, 'rgba(10, 8, 24, 0)');
    g.addColorStop(1, `rgba(10, 8, 24, ${dim * 0.6})`);
    lctx.fillStyle = g;
    lctx.beginPath();
    lctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
    lctx.fill();
  }
  lctx.restore();
}

/* 名字上面那層：光圈、落定的波紋與星星 */
function drawLotteryOver(lctx, scale, uiMin) {
  if (LOT.phase === 'idle') return;
  const ui = Math.max(uiMin, scale);
  const s = spotNow(scale, ui);
  if (!s) return;
  // 記下聚光燈在畫面上的高度（0..1），名字卡要放在不會蓋住牠的那一邊
  const m = lctx.getTransform();
  LOT.screenFrac = (s.y + m.f) / lctx.canvas.height;

  lctx.save();
  // 光圈
  const gold = LOT.phase === 'spin' ? 'rgba(255, 236, 160, 0.9)' : 'rgba(255, 214, 102, 1)';
  lctx.strokeStyle = gold;
  lctx.lineWidth = Math.max(2, 1.6 * ui);
  lctx.setLineDash(LOT.phase === 'spin' ? [6 * ui, 4 * ui] : []);
  lctx.lineDashOffset = -LOT.t * 40 * ui;
  lctx.beginPath();
  lctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
  lctx.stroke();
  lctx.setLineDash([]);

  // 落定的瞬間往外擴散兩圈波紋
  if (LOT.phase === 'land') {
    for (const delay of [0, 0.18]) {
      const k = (LOT.t - delay) / 0.6;
      if (k <= 0 || k >= 1) continue;
      lctx.strokeStyle = `rgba(255, 214, 102, ${1 - k})`;
      lctx.lineWidth = Math.max(2, 3 * ui * (1 - k));
      lctx.beginPath();
      lctx.arc(s.x, s.y, s.r * (1 + k * 1.4), 0, Math.PI * 2);
      lctx.stroke();
    }
  }

  // 顯示名字卡時，貓頭上一個上下浮動的箭頭
  if (LOT.phase === 'show' || LOT.phase === 'land') {
    const bob = Math.sin((LOT.phase === 'show' ? LOT.t : 0) * 5) * 3 * ui;
    const ay = s.y - s.r - 6 * ui + bob;
    const aw = 7 * ui, ah = 8 * ui;
    lctx.fillStyle = '#ffd666';
    lctx.strokeStyle = 'rgba(60, 40, 10, 0.9)';
    lctx.lineWidth = Math.max(1.5, ui);
    lctx.beginPath();
    lctx.moveTo(s.x, ay);
    lctx.lineTo(s.x - aw, ay - ah);
    lctx.lineTo(s.x + aw, ay - ah);
    lctx.closePath();
    lctx.fill();
    lctx.stroke();
  }

  // 星星
  for (const p of LOT.sparks) {
    const a = 1 - p.t / p.life;
    drawStar(lctx, s.x + p.x * ui, s.y + p.y * ui, p.size * ui, p.t * p.spin, `hsla(${p.hue}, 95%, 65%, ${a})`);
  }
  lctx.restore();
}

function drawStar(ctx, x, y, r, rot, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const rr = i % 2 ? r * 0.4 : r;
    const a = i * Math.PI / 4;
    ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function burst() {
  const hues = [45, 50, 0, 200, 320, 130];
  for (let i = 0; i < 26; i++) {
    const a = Math.random() * Math.PI * 2;
    const v = 40 + Math.random() * 70;
    LOT.sparks.push({
      x: 0, y: 0,
      vx: Math.cos(a) * v, vy: Math.sin(a) * v - 50,
      t: 0, life: 0.8 + Math.random() * 0.6,
      size: 2.5 + Math.random() * 2.5,
      spin: (Math.random() - 0.5) * 10,
      hue: hues[i % hues.length],
    });
  }
}

/* ---------------------------------------------------------------------
 * 名字卡
 * ------------------------------------------------------------------- */
function showLotteryCard() {
  const el = LOT.cardEl, s = LOT.target.student;
  const name = s.name && s.name.trim() ? s.name.trim() : '';
  document.getElementById('lottery-seat').textContent = `${s.seat} 號`;
  document.getElementById('lottery-name').textContent = name || `${s.seat} 號`;
  document.getElementById('lottery-seat').hidden = !name;
  const { done, total } = lotteryProgress(LOT.cats, LOT.classId);
  document.getElementById('lottery-count').textContent =
    done >= total ? `這一輪 ${total} 位都抽過了，下次重新開始` : `這一輪已抽 ${done} / ${total} 位`;
  el.classList.toggle('bottom', LOT.screenFrac < 0.5);
  el.hidden = false;
  void el.offsetWidth;
  el.classList.add('open');
  document.getElementById('lottery-again').focus({ preventScroll: true });
}

function hideLotteryCard() {
  if (!LOT.cardEl) return;
  LOT.cardEl.classList.remove('open');
  LOT.cardEl.hidden = true;
}

/* ---------------------------------------------------------------------
 * 音效（程式合成，不需要音檔）。CONFIG.LOTTERY_SOUND = false 可關掉。
 * ------------------------------------------------------------------- */
function audioCtx() {
  if (CONFIG.LOTTERY_SOUND === false) return null;
  try {
    if (!LOT.audio) LOT.audio = new (window.AudioContext || window.webkitAudioContext)();
    if (LOT.audio.state === 'suspended') LOT.audio.resume();
    return LOT.audio;
  } catch (e) { return null; }
}

function tone(freq, at, dur, vol, type = 'square') {
  const ac = audioCtx();
  if (!ac) return;
  const t0 = ac.currentTime + at;
  const o = ac.createOscillator(), g = ac.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t0);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(vol, t0 + 0.005);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(ac.destination);
  o.start(t0);
  o.stop(t0 + dur + 0.02);
}

function tick(freq, vol) { tone(freq, 0, 0.06, vol); }

function fanfare() {
  [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.09, i === 3 ? 0.45 : 0.12, 0.09, 'triangle'));
}
