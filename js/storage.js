/* =====================================================================
 * storage.js — 檔案讀寫、目錄授權、備份
 * =====================================================================
 *
 * 鐵則（見實作計畫第 3、10 節）：
 *
 *   1. 檔案是唯一真相。記憶體只是當次的快取。任何情況下都不要拿瀏覽器裡
 *      的資料去覆蓋檔案裡比較新的資料。
 *
 *   2. 成績絕對不存在瀏覽器儲存中。IndexedDB 在本專案只有一個合法用途：
 *      記住老師選的資料夾，讓下次開啟不用重選。除此之外一律不准寫入。
 *
 *   3. 解析失敗時絕對不寫檔。壞掉的 JSON 代表老師手改出錯，這時候寫入
 *      等於把他原本的資料銷毀。正確做法是停在唯讀狀態、顯示錯誤、讓他
 *      自己去修檔案。
 * ===================================================================== */

const IDB_NAME = 'pixel-town';
const IDB_STORE = 'handles';
const IDB_KEY = 'data-dir';

/* ---------------------------------------------------------------------
 * IndexedDB —— 只用來存目錄 handle，不存任何成績資料
 * ------------------------------------------------------------------- */
function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(IDB_STORE)) {
        req.result.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key) {
  try {
    const db = await idbOpen();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch (e) {
    return null;
  }
}

async function idbSet(key, value) {
  try {
    const db = await idbOpen();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (e) {
    console.warn('無法記住資料夾授權，下次開啟需要重新選擇。', e);
  }
}

async function idbDelete(key) {
  try {
    const db = await idbOpen();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (e) {
    console.warn('無法清除資料夾記錄。', e);
  }
}

/* ---------------------------------------------------------------------
 * 目錄授權
 * ------------------------------------------------------------------- */

function fsaSupported() {
  return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
}

/* 老師手動選資料夾。必須由使用者的點擊觸發，不能自動呼叫。
 *
 * 參數刻意維持最精簡。startIn 曾經指定為 'documents'，但那個目錄在某些
 * 環境（例如被 OneDrive 接管）會讓選擇器開不起來，而且它只是個方便性選項。
 * id 用來讓 Chrome 記住上次選過的位置。 */
async function pickDataDir() {
  const handle = await window.showDirectoryPicker({
    id: 'pixel-town-data',
    mode: 'readwrite',
  });
  await idbSet(IDB_KEY, handle);
  return handle;
}

/* 嘗試沿用上次的資料夾。
 * 回傳 { handle, needsGesture }：
 *   needsGesture 為 true 代表授權還在但要老師點一下確認，
 *   這是瀏覽器的規定，不是程式的問題。 */
async function restoreDataDir() {
  const handle = await idbGet(IDB_KEY);
  if (!handle) return { handle: null, needsGesture: false };

  try {
    const state = await handle.queryPermission({ mode: 'readwrite' });
    if (state === 'granted') return { handle, needsGesture: false };
    return { handle, needsGesture: true };
  } catch (e) {
    return { handle: null, needsGesture: false };
  }
}

/* 記住的資料夾可能已經被搬走、改名或刪除。handle 還在、授權也還在，
 * 但對它做任何操作都會丟 NotFoundError。先探一下，免得之後的寫入整個炸掉。 */
async function dirStillExists(handle) {
  try {
    await handle.entries().next();
    return true;
  } catch (e) {
    if (e && e.name === 'NotFoundError') return false;
    throw e;
  }
}

/* 由點擊觸發，向瀏覽器重新請求授權。 */
async function confirmDataDir(handle) {
  const state = await handle.requestPermission({ mode: 'readwrite' });
  return state === 'granted';
}

/* ---------------------------------------------------------------------
 * 列出資料夾裡有哪些班級
 *
 * 一個班級就是一個 <班級代碼>.json。範例檔與匯出的 CSV 不算。
 * 老師帶多個班時，工具列的下拉選單就是從這裡來的。
 * ------------------------------------------------------------------- */
async function listClasses(dirHandle) {
  const ids = [];
  for await (const [name, handle] of dirHandle.entries()) {
    if (handle.kind !== 'file') continue;
    if (!name.endsWith('.json')) continue;
    if (name.endsWith('.example.json')) continue;
    if (name.startsWith('map-')) continue;   // 地圖檔不是班級
    ids.push(name.slice(0, -'.json'.length));
  }
  ids.sort();
  return ids;
}

/* ---------------------------------------------------------------------
 * 讀取
 *
 * 回傳形狀固定，呼叫端一律看 status：
 *   'ok'        正常讀到並解析成功
 *   'missing'   檔案不存在（第一次使用，可以建立新檔）
 *   'corrupt'   檔案在但 JSON 壞掉 —— 進唯讀狀態，絕對不要寫
 *   'error'     其他讀取錯誤
 * ------------------------------------------------------------------- */
async function readClassFile(dirHandle, classId) {
  const name = `${classId}.json`;
  let fileHandle;

  try {
    fileHandle = await dirHandle.getFileHandle(name, { create: false });
  } catch (e) {
    if (e && e.name === 'NotFoundError') {
      return { status: 'missing', name };
    }
    return { status: 'error', name, error: e };
  }

  let text;
  try {
    const file = await fileHandle.getFile();
    text = await file.text();
  } catch (e) {
    return { status: 'error', name, error: e };
  }

  if (!text.trim()) {
    return { status: 'corrupt', name, raw: text, error: new Error('檔案是空的') };
  }

  try {
    const parsed = JSON.parse(text);
    return { status: 'ok', name, raw: text, parsed };
  } catch (e) {
    return { status: 'corrupt', name, raw: text, error: e };
  }
}

/* ---------------------------------------------------------------------
 * 寫入
 *
 * createWritable() 依規格是寫進暫存檔、close() 時才原子性地取代原檔，
 * 所以寫到一半被中斷不會留下半截的壞檔案。
 * ------------------------------------------------------------------- */
/* 收的是「已經序列化好的字串」而不是物件。
 * 這一點很重要：序列化必須由呼叫端在同步的那一瞬間完成並記下版本，
 * 才能判斷寫入期間有沒有新的變更被漏掉。 */
async function writeClassText(dirHandle, classId, text) {
  const name = `${classId}.json`;
  const fileHandle = await dirHandle.getFileHandle(name, { create: true });
  await writeFileText(fileHandle, text);
}

/* 同一個網址開的分頁輪流「比對、備份、寫入」，不會兩邊都比對通過才先後寫入。
 * 等待授權時不可以拿著這把鎖，其他分頁會一直等。
 * 連接埠不同的視窗與其他程式不受這把鎖管，靠寫入前的比對擋下。 */
async function withSaveLock(classId, fn) {
  const locks = typeof navigator === 'undefined' ? null : navigator.locks;
  return locks ? locks.request('pixel-town-save-' + classId, fn) : fn();
}

// 只有 write 成功才 close。失敗時嘗試中止串流，保留原始錯誤。
async function writeFileText(fileHandle, text) {
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(text);
  } catch (e) {
    try { await writable.abort(); } catch { /* 串流可能已失效 */ }
    throw e;
  }
  await writable.close();
}

/* ---------------------------------------------------------------------
 * 備份
 *
 * 每天第一次寫入時，把「當時檔案裡的內容」複製一份到 backups/。
 * 備份的是寫入前的舊內容，不是新內容 —— 這樣誤操作才救得回來。
 * ------------------------------------------------------------------- */
function todayStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// 刪除舊檔失敗時，同資料夾、同班下次存檔再試，不重寫當日備份。
const pendingPrunes = new WeakMap();

async function makeDailyBackup(dirHandle, classId, rawTextBeforeWrite) {
  if (!rawTextBeforeWrite) return false;

  const backupsDir = await dirHandle.getDirectoryHandle('backups', { create: true });
  const name = `${classId}-${todayStamp()}.json`;

  // create: true 會先留下空檔。若之前沒有成功 close，重試時仍須備份。
  let fh;
  try {
    fh = await backupsDir.getFileHandle(name, { create: false });
  } catch (e) {
    if (!e || e.name !== 'NotFoundError') throw e;
  }
  const needsWrite = !fh || (await fh.getFile()).size === 0;
  if (needsWrite) {
    if (!fh) fh = await backupsDir.getFileHandle(name, { create: true });
    await writeFileText(fh, rawTextBeforeWrite);
  }

  const pending = pendingPrunes.get(dirHandle) || new Set();
  if (!needsWrite && !pending.has(classId)) return false;
  try {
    if (await pruneBackups(backupsDir, classId, CONFIG.BACKUP_KEEP_DAYS)) {
      pending.delete(classId);
      return needsWrite;
    }
  } catch (e) {
    console.warn('清理舊備份失敗', e);
  }
  pending.add(classId);
  pendingPrunes.set(dirHandle, pending);
  return needsWrite;
}

/* 老師選了用畫面上的地圖取代別處存的那一份。當天可能已經備份過，每日備份就不會再寫，
 * 所以另存一份。檔名跟匯入備份一樣帶時間，不會被自動清掉。 */
async function backupReplaced(dirHandle, classId, rawText) {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const stamp = todayStamp().replaceAll('-', '') + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  const backupsDir = await dirHandle.getDirectoryHandle('backups', { create: true });
  const fh = await backupsDir.getFileHandle(`${classId}-replaced-${stamp}.json`, { create: true });
  await writeFileText(fh, rawText);
}

async function pruneBackups(backupsDir, classId, keep) {
  const prefix = `${classId}-`;
  const names = [];
  for await (const [name, handle] of backupsDir.entries()) {
    if (handle.kind !== 'file' || !name.startsWith(prefix)) continue;
    // 班級 ID 可含連字號，僅刪除本班每日備份，保留其他班級與匯入備份。
    const match = /^(\d{4}-\d{2}-\d{2})\.json$/.exec(name.slice(prefix.length));
    if (!match) continue;
    const date = new Date(match[1]);
    if (!Number.isNaN(date.getTime()) && date.toISOString().startsWith(match[1])) {
      names.push(name);
    }
  }
  // 檔名含 YYYY-MM-DD，字串排序就等於日期排序
  names.sort();
  const excess = names.length - keep;
  let complete = true;
  for (let i = 0; i < excess; i++) {
    try {
      await backupsDir.removeEntry(names[i]);
    } catch (e) {
      complete = false;
      console.warn('刪除舊備份失敗：' + names[i], e);
    }
  }
  return complete;
}
