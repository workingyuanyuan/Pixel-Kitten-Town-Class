/* =====================================================================
 * cats.js — 貓的位置分配、行為、繪製與命中測試
 * =====================================================================
 *
 * 設計原則（見實作計畫第 6、8 節）：
 *   - 同一份名單與地圖每次開啟都有相同位置。先由 student.id 雜湊產生
 *     分散落點，再按座號由上到下、同列由左到右分配，與分數完全無關。
 *   - 貓只在自己的錨點周圍 WANDER_RADIUS 格內徘徊，走遠了會自己回來。
 *   - 姿勢由等級決定，且整條階梯只有正向差異：最低階是坐著理毛，
 *     不出現趴臥、睡覺、昏倒。禁用清單由 anims.js 的 assertAnimAllowed 把關。
 *   - 身邊的等級特效（小芽、愛心、光圈…）畫在 catfx.js。
 * ===================================================================== */

/* FNV-1a 32 位元雜湊。同一個字串永遠得到同一個數字。 */
function hash32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/* ---------------------------------------------------------------------
 * 位置分配
 *
 * 每個學生從自己 id 的雜湊算出一個起始候選格，若不合格（被擋住、
 * 離別人太近）就沿著一個同樣由雜湊決定的順序往下找。
 * 保留這些分散落點，再依座號分配。全程不使用 Math.random，結果可重現。
 * ------------------------------------------------------------------- */
function placeCats(students, mapData) {
  const placed = [];
  const cols = mapData.cols;
  const rows = mapData.rows;
  const minDist = CONFIG.MIN_SPACING;

  // 可站立的內部格子清單（固定順序，與雜湊無關）
  const cells = [];
  for (let r = 1; r < rows - 1; r++) {
    for (let c = 1; c < cols - 1; c++) {
      if (!mapData.blocked[r][c]) cells.push([c, r]);
    }
  }

  // 依 id 排序，確保分配順序與 students 陣列的排列無關
  const ordered = students.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  for (const s of ordered) {
    const h = hash32(s.id);
    const start = h % cells.length;
    // 步長取一個與 cells.length 互質的奇數，保證能走遍整個清單
    let step = 1 + (h >>> 8) % (cells.length - 1);
    while (gcd(step, cells.length) !== 1) step++;

    let chosen = null;
    let relaxed = minDist;
    // 先用要求的間距試一輪；真的塞不下就逐步放寬，寧可擠一點也不要沒位置
    while (chosen === null && relaxed >= 1) {
      for (let k = 0; k < cells.length; k++) {
        const [c, r] = cells[(start + k * step) % cells.length];
        let ok = true;
        for (const p of placed) {
          if (Math.max(Math.abs(p.col - c), Math.abs(p.row - r)) < relaxed) { ok = false; break; }
        }
        if (ok) { chosen = { col: c, row: r }; break; }
      }
      if (chosen === null) relaxed--;
    }

    if (chosen === null) {
      console.warn(`地圖放不下所有學生，${s.id} 沒有位置。請調大 MAP_COLS / MAP_ROWS 或調小 MIN_SPACING。`);
      chosen = { col: 1, row: 1 };
    }
    if (relaxed < minDist) {
      console.warn(`學生數偏多，間距已從 ${minDist} 放寬到 ${relaxed} 格。建議調大地圖。`);
    }
    placed.push({ id: s.id, col: chosen.col, row: chosen.row });
  }

  // 只重配落點上的學生，保留原本每一個座標與間距。
  placed.sort((a, b) => a.row - b.row || a.col - b.col);
  const bySeat = ordered.slice().sort((a, b) => a.seat - b.seat);
  const byId = {};
  for (let i = 0; i < bySeat.length; i++) {
    const id = bySeat[i].id;
    byId[id] = { id, col: placed[i].col, row: placed[i].row };
  }
  return byId;
}

function gcd(a, b) { while (b) { const t = a % b; a = b; b = t; } return a; }

/* ---------------------------------------------------------------------
 * 建立貓
 * ------------------------------------------------------------------- */
function createCats(students, mapData, bundle) {
  const spots = placeCats(students, mapData);
  const cats = [];

  for (const s of students) {
    const h = hash32(s.id);
    const spot = spots[s.id];
    const cat = {
      student: s,
      anchorCol: spot.col,
      anchorRow: spot.row,
      // 畫面座標（像素，指向該 32x32 格的左上角）
      x: spot.col * TILE_SIZE,
      y: spot.row * TILE_SIZE,
      targetX: spot.col * TILE_SIZE,
      targetY: spot.row * TILE_SIZE,
      // 毛色與配件是兩個獨立的辨識維度，各自從雜湊的不同段取值
      baseIndex: h % CAT_BASES.length,
      // -1 代表不戴配件。讓「沒有配件」也佔一個名額，畫面才不會人人都掛東西。
      accIndex: ((h >>> 5) % (CAT_ACCESSORIES.length + 1)) - 1,
      // 原地動畫用的固定朝向。走路動畫本身有八方向，播放期間會暫時關閉翻轉。
      baseFlip: ((h >>> 16) & 1) === 1,
      flip: ((h >>> 16) & 1) === 1,
      anim: null,
      mode: 'idle',
      timer: 0.5 + ((h >>> 4) % 30) / 10,  // 錯開每隻貓的第一次換動作時間
      rng: mulberry32(h),
      // 加分時跳一下的計時器
      awardFx: 0,
      // 目前是不是全班最高分（可能好幾個人同分），由 updateCats() 每格更新
      isTop: false,
      // 今日之星與這節課淨加的分，由 main.js 的 refreshTodayStar() 維護
      isStar: false,
      sessionGain: 0,
      // 由 main.js 的 refreshDrowsy() 維護，見 poseOf()
      drowsy: false,
      floats: [],           // 飄字 { text, t }
      barShown: 0,          // 進度條顯示值，用來做緩動
    };
    applyCharacterAppearance(cat, appearanceOf(s));
    cat.anim = makeAnimState(pickIdle(cat));
    cat.barShown = xpProgress(s.xp);
    cats.push(cat);
  }
  return cats;
}

/* 目前等級對應的姿勢設定。
 *
 * 唯一的例外是打瞌睡：當老師的登記次數超過加分次數時（cat.drowsy 由
 * main.js 的 refreshDrowsy() 依 model.js 的 isDrowsy() 設定），改用睡覺
 * 動畫池，並停止走動。這與分數高低無關 —— 分數再低也不會自己睡著，
 * 必須是老師實際登記過才會。地上的等級特效照樣留著（見 catfx.js）。 */
function poseOf(cat) {
  const base = POSE_LADDER[levelFromXp(cat.student.xp)];
  if (!cat.drowsy) return base;
  return {
    idle: DROWSY_IDLE,
    canWalk: false,
    walkChance: 0,
    flourish: false,
  };
}

/* 從該等級的閒置動畫池裡抽一個。 */
function pickIdle(cat) {
  const animal = animalDefinition(cat);
  const pose = poseOf(cat);
  if (animal) {
    // 招牌動作穿插在一般待機之間，三次裡大約一次
    if (pose.flourish && animal.flourish && cat.rng() < 1 / 3) return animal.flourish;
    return animal.idle;
  }
  const pool = pose.idle;
  return pool[Math.floor(cat.rng() * pool.length)];
}

/* 這隻貓現在是坐著還是站著？決定加分時要播哪一種喵叫。 */
function isSitting(cat) {
  return cat.anim && cat.anim.name.indexOf('_sit') !== -1;
}

/* 進度條切成幾格：一級要幾分就切幾格。分數太多格子會太細，最多切 10 格。 */
function barSegments() {
  return Math.max(1, Math.min(10, Math.round(CONFIG.XP_PER_LEVEL)));
}

/* 距離下一級的進度，0..1。滿級固定回 1。 */
function xpProgress(xp) {
  if (levelFromXp(xp) >= CONFIG.MAX_LEVEL) return 1;
  return (xp % CONFIG.XP_PER_LEVEL) / CONFIG.XP_PER_LEVEL;
}

/* ---------------------------------------------------------------------
 * 更新
 * ------------------------------------------------------------------- */
function updateCats(cats, dt, mapData) {
  CAT_FX.t += dt;

  // 全班最高分。同分的一起算；大家都還是 0 分時沒有人是。
  let top = 0;
  for (const cat of cats) top = Math.max(top, cat.student.xp);

  for (const cat of cats) {
    updateAnim(cat.anim, dt);
    cat.isTop = CONFIG.TOP_HALO !== false && top > 0 && cat.student.xp === top;

    // 表演計時器
    if (cat.awardFx > 0) cat.awardFx = Math.max(0, cat.awardFx - dt);
    for (let i = cat.floats.length - 1; i >= 0; i--) {
      cat.floats[i].t += dt;
      if (cat.floats[i].t > 1.2) cat.floats.splice(i, 1);
    }

    // 進度條緩動（約 0.6 秒追上目標值）
    const target = xpProgress(cat.student.xp);
    cat.barShown += (target - cat.barShown) * Math.min(1, dt / 0.6 * 2.5);

    // 抽籤抽中、名字卡還開著的時候站著不動（見 lottery.js）
    if (cat.held) continue;

    if (cat.mode === 'walk') {
      const animal = animalDefinition(cat);
      let speed = animal ? animal.speed : 14;
      // 兔子在落地幀停頓，位移集中在騰空幀，四幀平均速度不變。
      if (cat.species === 'bunny') speed *= [0, 0.75, 2.25, 1][cat.anim.frame % 4];
      if (cat.species === 'frog') speed *= animalFrame(cat.anim).travel;
      const dx = cat.targetX - cat.x;
      const dy = cat.targetY - cat.y;
      const dist = Math.hypot(dx, dy);
      if (dist <= speed * dt || dist < 0.001) {
        cat.x = cat.targetX;
        cat.y = cat.targetY;
        // 青蛙到達目的地後先完成落地，再切換待機，避免在半空瞬間落下。
        if (cat.species !== 'frog' || cat.anim.frame === 0) enterIdle(cat);
      } else {
        cat.x += (dx / dist) * speed * dt;
        cat.y += (dy / dist) * speed * dt;
      }
      continue;
    }

    cat.timer -= dt;
    if (cat.timer > 0) continue;
    // 青蛙原地跳到一半時先等牠落地，不然會從半空瞬間回到地面
    if (cat.anim.name === 'frog_hop' && cat.anim.frame !== 0) continue;

    const pose = poseOf(cat);
    if (pose.canWalk && cat.rng() < pose.walkChance) {
      startWalk(cat, mapData);
    } else {
      enterIdle(cat);
    }
  }
}

function enterIdle(cat) {
  cat.mode = 'idle';
  cat.flip = cat.baseFlip;   // 走完路要把原本的朝向還回來
  setAnim(cat.anim, pickIdle(cat));
  cat.timer = 2 + cat.rng() * 4;
}

/* 從目前位置直線走到目標，途中經過的格子都要能站。
 * 只檢查終點的話，貓會從水（或樹幹）上直接穿過去。 */
function pathClear(mapData, x0, y0, x1, y1) {
  const half = TILE_SIZE / 2;
  for (let k = 1; k < 8; k++) {
    const c = Math.floor((x0 + (x1 - x0) * k / 8 + half) / TILE_SIZE);
    const r = Math.floor((y0 + (y1 - y0) * k / 8 + half) / TILE_SIZE);
    if (mapData.blocked[r] && mapData.blocked[r][c]) return false;
  }
  return true;
}

function startWalk(cat, mapData) {
  const R = CONFIG.WANDER_RADIUS;
  const animal = animalDefinition(cat);
  if (R <= 0) { enterIdle(cat); return; }

  // 在錨點周圍隨機挑一格，必須可站立
  for (let attempt = 0; attempt < 8; attempt++) {
    const dc = Math.floor(cat.rng() * (R * 2 + 1)) - R;
    const dr = animal ? 0 : Math.floor(cat.rng() * (R * 2 + 1)) - R;
    const c = cat.anchorCol + dc;
    const r = animal ? Math.floor(cat.y / TILE_SIZE) : cat.anchorRow + dr;
    if (c < 1 || r < 1 || c >= mapData.cols - 1 || r >= mapData.rows - 1) continue;
    if (mapData.blocked[r][c]) continue;
    if (!pathClear(mapData, cat.x, cat.y, c * TILE_SIZE, r * TILE_SIZE)) continue;
    if (c * TILE_SIZE === cat.x && (animal || r * TILE_SIZE === cat.y)) continue;

    cat.targetX = c * TILE_SIZE;
    cat.targetY = animal ? cat.y : r * TILE_SIZE;
    const sx = Math.sign(cat.targetX - cat.x);
    const sy = Math.sign(cat.targetY - cat.y);
    const animName = animal ? animal.walk : WALK_BY_DIR[`${sx},${sy}`];
    if (!animName) continue;
    setAnim(cat.anim, animName);
    cat.flip = animal ? (animal.facing === 'right' ? sx < 0 : sx > 0) : false;
    cat.mode = 'walk';
    return;
  }
  enterIdle(cat);
}

/* ---------------------------------------------------------------------
 * 加分與升級的表演
 * ------------------------------------------------------------------- */
function playAward(cat, delta) {
  cat.awardFx = 0.6;
  cat.floats.push({ text: `+${delta}`, t: 0 });
  cat.mode = 'idle';
  const animal = animalDefinition(cat);
  setAnim(cat.anim, animal ? animal.celebrate : (isSitting(cat) ? AWARD_REACTION.sitting : AWARD_REACTION.standing));
  if (cat.species === 'frog') cat.anim = makeAnimState(animal.celebrate);
  cat.timer = 0.8;
}

/* 登記當下的表演：打個呵欠，沒有任何負面表現，也沒有飄字。
 * 登記不扣分，所以畫面上不該出現任何像是被扣分的東西。 */
function playNote(cat) {
  cat.mode = 'idle';
  const animal = animalDefinition(cat);
  setAnim(cat.anim, animal ? animal.idle : (isSitting(cat) ? NOTE_REACTION.sitting : NOTE_REACTION.standing));
  cat.timer = 1.2;
}

/* 升級當下換成招牌動作。新解鎖的特效從這一刻起就一直留在身邊，
 * 不另外播只出現一次的動畫。 */
function playLevelUp(cat) {
  cat.mode = 'idle';
  const animal = animalDefinition(cat);
  setAnim(cat.anim, animal ? animal.celebrate : LEVELUP_ANIM);
  if (cat.species === 'frog') cat.anim = makeAnimState(animal.celebrate);
  cat.timer = cat.species === 'frog' ? 0.8 : 1.2;
}

/* ---------------------------------------------------------------------
 * 繪製（像素層）
 *
 * 依貓所在的列呼叫，好讓貓與樹、灌木正確地互相遮擋。
 * ------------------------------------------------------------------- */
function drawCatsInRow(ctx, cats, bundle, row) {
  // 家門口的小花園固定在錨點那一格，貓走開了也還在
  for (const cat of cats) {
    if (cat.anchorRow === row) drawCatGarden(ctx, cat, cat.anchorCol * TILE_SIZE, row * TILE_SIZE);
  }

  for (const cat of cats) {
    if (Math.floor(cat.y / TILE_SIZE) !== row) continue;

    let dy = cat.y;

    // 加分時輕輕跳一下
    if (cat.awardFx > 0 && cat.species !== 'frog') {
      const p = 1 - cat.awardFx / 0.6;
      dy -= Math.sin(p * Math.PI) * 4;
    }

    const dx = Math.round(cat.x);
    const dyr = Math.round(dy);

    // 光環、光圈跟著腳下走，不隨加分的跳躍上下
    drawCatFxBack(ctx, cat, dx, Math.round(cat.y));
    drawCharacter(ctx, cat, bundle, dx, dyr);
    drawCatFxFront(ctx, cat, dx, Math.round(cat.y));
  }
}

/* ---------------------------------------------------------------------
 * 繪製（高解析 UI 層）
 *
 * 名字、進度條、等級都畫在這一層。這一層是原生解析度、不做像素放大，
 * 所以中文字在投影機上才看得清楚。
 * scale 是像素層的放大倍率；uiMin 是字級倍率的下限（螢幕像素）。
 * ------------------------------------------------------------------- */
function drawCatLabels(lctx, cats, scale, uiMin = 2) {
  /* 【重要】字級與進度條大小不跟著地圖縮放走。
   *
   * 標籤畫在原生解析度的那一層畫布上，如果字級乘上地圖倍率，地圖一放大
   * （倍率 1x）中文字就會縮到 9px，投影到教室後排完全看不見。
   * 地圖可以縮小換取更大的場景，但名字必須始終看得清楚 —— 那是這個
   * 工具存在的理由。 */
  const ui = Math.max(uiMin, scale);
  const nameSize = Math.round(9 * ui);
  const lvSize = Math.round(6.5 * ui);
  const barW = 22 * ui;
  const barH = 4 * ui;

  lctx.textBaseline = 'alphabetic';
  lctx.lineJoin = 'round';

  for (const cat of cats) {
    const s = cat.student;
    const lv = levelFromXp(s.xp);
    const cx = (cat.x + TILE_SIZE / 2) * scale;
    const top = cat.y * scale;                  // 貓所在格子的上緣
    const mid = top + (TILE_SIZE / 2) * scale;  // 格子中心

    // 編輯模式下滑鼠移過來時的高亮。刻意做得很輕，只是提示「這隻可以點」。
    if (cat.hovered) {
      lctx.fillStyle = 'rgba(255, 255, 255, 0.13)';
      lctx.beginPath();
      lctx.ellipse(cx, mid + 8 * scale, 15 * ui, 7 * ui, 0, 0, Math.PI * 2);
      lctx.fill();
      lctx.strokeStyle = 'rgba(123, 216, 143, 0.85)';
      lctx.lineWidth = Math.max(2, ui);
      lctx.stroke();
    }

    /* 整個標籤堆疊都排在格子上緣「之外」，絕不覆蓋貓本身：
     *   姓名 + 等級（同一行）
     *   進度條
     *   ── 格子上緣 ──
     *   貓
     */
    const barBottom = top - 3 * ui;
    const barY = barBottom - barH;
    const nameY = barY - 3 * ui;

    // 全班最高分的金色光環畫在像素層、貓的身後（catfx.js），這裡只把名字變金色。

    // --- 座號與姓名 + 等級，排成一行並整體置中 ---
    // 有姓名時顯示「座號. 姓名」，沒有姓名時顯示座號（拿到真實名單之前的正常狀態）。
    const nameText = s.name && s.name.trim() ? `${s.seat}. ${s.name}` : String(s.seat);
    const lvText = lv >= CONFIG.MAX_LEVEL ? 'MAX' : `Lv.${lv}`;

    const nameFont = `600 ${nameSize}px "Noto Sans TC", "Microsoft JhengHei", "PingFang TC", system-ui, sans-serif`;
    const lvFont = `600 ${lvSize}px system-ui, sans-serif`;
    const gap = 5 * ui;

    lctx.font = nameFont;
    const nameW = lctx.measureText(nameText).width;
    const helperW = s.isHelper ? lctx.measureText('★').width + gap : 0;
    lctx.font = lvFont;
    const lvW = lctx.measureText(lvText).width;

    const totalW = helperW + nameW + gap + lvW;
    let penX = cx - totalW / 2;

    lctx.textAlign = 'left';

    lctx.font = nameFont;
    lctx.strokeStyle = 'rgba(24, 20, 28, 0.92)';
    lctx.lineWidth = Math.max(3, nameSize * 0.34);
    if (s.isHelper) {
      lctx.strokeText('★', penX, nameY);
      lctx.fillStyle = '#ffd666';
      lctx.fillText('★', penX, nameY);
      penX += helperW;
    }
    lctx.strokeText(nameText, penX, nameY);
    lctx.fillStyle = cat.isTop ? '#ffd666' : '#ffffff';
    lctx.fillText(nameText, penX, nameY);
    penX += nameW + gap;

    lctx.font = lvFont;
    lctx.lineWidth = Math.max(2, lvSize * 0.34);
    lctx.strokeText(lvText, penX, nameY);
    lctx.fillStyle = lv >= CONFIG.MAX_LEVEL ? '#ffd666' : 'rgba(255, 255, 255, 0.78)';
    lctx.fillText(lvText, penX, nameY);

    // --- 進度條 ---
    const bx = cx - barW / 2;

    lctx.fillStyle = 'rgba(24, 20, 28, 0.78)';
    lctx.fillRect(bx - ui, barY - ui, barW + ui * 2, barH + ui * 2);

    // 一分一格：每加一分就亮一格，比一條連續的長條更看得出來。
    // 條的顏色固定，不隨分數變化：避免在姿勢之外再加一條互相比較的視覺通道。
    // 也絕不使用紅色（見實作計畫第 8 節）。
    const segs = barSegments();
    const segGap = ui;
    const segW = (barW - segGap * (segs - 1)) / segs;
    const filled = Math.max(0, Math.min(1, cat.barShown)) * segs;
    for (let i = 0; i < segs; i++) {
      const sx = bx + i * (segW + segGap);
      lctx.fillStyle = 'rgba(255, 255, 255, 0.20)';
      lctx.fillRect(sx, barY, segW, barH);
      const part = Math.max(0, Math.min(1, filled - i));
      if (part <= 0) continue;
      lctx.fillStyle = lv >= CONFIG.MAX_LEVEL ? '#ffd666' : '#7bd88f';
      lctx.fillRect(sx, barY, segW * part, barH);
    }

    // --- 加分飄字 ---
    lctx.textAlign = 'center';
    for (const f of cat.floats) {
      const p = f.t / 1.2;
      const fy = nameY - 6 * ui - p * 16 * ui;
      lctx.globalAlpha = 1 - p;
      lctx.font = `700 ${Math.round(11 * ui)}px system-ui, sans-serif`;
      lctx.strokeStyle = 'rgba(24, 20, 28, 0.9)';
      lctx.lineWidth = 4;
      lctx.strokeText(f.text, cx, fy);
      lctx.fillStyle = '#ffe98a';
      lctx.fillText(f.text, cx, fy);
      lctx.globalAlpha = 1;
    }
  }
}

/* ---------------------------------------------------------------------
 * 命中測試
 *
 * 貓的圖形只有 16px 左右，直接用圖形範圍當點擊目標太難點。
 * 這裡用整格 32x32 當命中框，並在重疊時取最靠下（視覺上最前面）的那隻。
 * ------------------------------------------------------------------- */
function catAt(cats, mapX, mapY) {
  let best = null;
  for (const cat of cats) {
    if (mapX >= cat.x && mapX < cat.x + TILE_SIZE &&
        mapY >= cat.y && mapY < cat.y + TILE_SIZE) {
      if (!best || cat.y > best.y) best = cat;
    }
  }
  return best;
}
