// Запись разговора с телефона → распознавание на компьютере → задачи и итог обратно.
// Телефон и компьютер напрямую не общаются: оба ходят в то же облако Supabase, что и синхронизация, и всё
// зашифровано тем же ключом (пароль синхронизации). Таблицы: voice_chunks (куски звука ~8 с, зашифрованы) и
// voice_sessions (статус от воркера: расшифровка, найденные пункты, итог — зашифрованный JSON).
//
// Safari отдаёт MediaRecorder audio/mp4, и куски по timeslice не самостоятельны (заголовок только в первом),
// поэтому каждые CHUNK_SEC секунд рекордер останавливается и создаётся новый на том же потоке —
// тогда каждый кусок целый файл. Неотправленные куски хранятся в очереди и досылаются с тем же seq.
import { uid } from './db.js';
import { vaultId, encryptBytes, decryptJSON, supa, syncNow, status as syncStatus } from './sync.js';

const CHUNK_SEC = 8;
const POLL_MS = 3000;
const SILENT_MS = 20000;
const LAST_KEY = 'ultimate_voice_last';
const LOG_KEY = 'ultimate_voice_log';     // журнал записей этого устройства: [{ sessionId, startedAt, stoppedAt, seconds }]
export function sessionLog() { try { return JSON.parse(localStorage.getItem(LOG_KEY) || '[]') || []; } catch { return []; } }
function logUpsert(patch) { try { const all = sessionLog(); const i = all.findIndex(x => x.sessionId === patch.sessionId); if (i >= 0) all[i] = { ...all[i], ...patch }; else all.unshift(patch); localStorage.setItem(LOG_KEY, JSON.stringify(all.slice(0, 60))); } catch {} }
export function logRemove(sessionId) { try { localStorage.setItem(LOG_KEY, JSON.stringify(sessionLog().filter(x => x.sessionId !== sessionId))); } catch {} }
// Статус любой прошлой сессии (для истории): { status, transcript, items, summary, noteId } или null
export async function sessionStatus(sessionId) { const rows = await supa(`voice_sessions?id=eq.${encodeURIComponent(sessionId)}&select=blob,updated_at`); return rows?.[0]?.blob ? decryptJSON(rows[0].blob) : null; }

let st = fresh();
function fresh() { return { active: false, stopping: false, sessionId: null, seq: 0, startedAt: null, seconds: 0, sent: 0, queued: 0, error: '', status: null, statusAt: null, workerSilent: false, itemsSeen: 0, done: false, mime: '', eventId: null }; }
export const state = () => st;
const emit = () => window.dispatchEvent(new Event('ultimate:voice'));

let stream = null, rec = null, segTimer = null, pollTimer = null, tickTimer = null, wakeLock = null;
const queue = [];        // { id, body } — ждут отправки по порядку
let flushing = false;

export const supported = () => !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
export const canRecord = () => supported() && !!vaultId();

function pickMime() { for (const m of ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg']) { try { if (MediaRecorder.isTypeSupported(m)) return m; } catch {} } return ''; }

// eventId — встреча из календаря, к которой относится запись: итог привяжется к ней (cal-ai.js, linkRecordings).
export async function start({ eventId = null } = {}) {
  if (st.active) return st;
  if (!supported()) throw new Error('Этот браузер не умеет записывать звук');
  if (!vaultId()) throw new Error('Включите синхронизацию в Настройках: запись уходит в то же облако, под тем же паролем');
  stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  st = { ...fresh(), active: true, sessionId: uid(), startedAt: new Date().toISOString(), mime: pickMime(), eventId: eventId || null };
  try { localStorage.setItem(LAST_KEY, JSON.stringify({ sessionId: st.sessionId, startedAt: st.startedAt, eventId: st.eventId })); } catch {}
  logUpsert({ sessionId: st.sessionId, startedAt: st.startedAt, stoppedAt: null, seconds: 0, eventId: st.eventId });
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {}
  document.addEventListener('visibilitychange', onVisible);
  startSegment();
  tickTimer = setInterval(() => { st.seconds = Math.round((Date.now() - new Date(st.startedAt).getTime()) / 1000); emit(); }, 1000);
  startPolling(st.sessionId);
  emit();
  return st;
}
async function onVisible() { if (document.visibilityState === 'visible' && st.active && !wakeLock) { try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {} } }

function startSegment() {
  if (!stream || st.stopping) return;
  try { rec = new MediaRecorder(stream, st.mime ? { mimeType: st.mime, audioBitsPerSecond: 32000 } : undefined); }
  catch { rec = new MediaRecorder(stream); }
  const mySeq = st.seq++;
  const t0 = Date.now();
  rec.ondataavailable = (e) => { if (e.data && e.data.size > 0) upload(mySeq, e.data, rec.mimeType || st.mime, (Date.now() - t0) / 1000); };
  rec.onstop = () => { if (!st.stopping) startSegment(); };
  rec.onerror = () => { st.error = 'Ошибка записи'; emit(); };
  rec.start();
  segTimer = setTimeout(() => { try { if (rec.state !== 'inactive') rec.stop(); } catch {} }, CHUNK_SEC * 1000);
}

async function upload(mySeq, blob, mime, seconds) {
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const enc = await encryptBytes(bytes);
    queue.push({ id: `${st.sessionId}-${mySeq}`, body: { id: `${st.sessionId}-${mySeq}`, vault_id: vaultId(), session_id: st.sessionId, seq: mySeq, kind: 'audio', mime, seconds: Math.round(seconds * 10) / 10, blob: enc } });
    st.queued = queue.length; emit();
    flush();
  } catch (e) { st.error = 'Не удалось подготовить кусок: ' + (e.message || e); emit(); }
}
async function flush() {
  if (flushing) return; flushing = true;
  try {
    while (queue.length) {
      const item = queue[0];
      try { await supa('voice_chunks', { method: 'POST', body: item.body, prefer: 'return=minimal' }); queue.shift(); st.sent++; st.queued = queue.length; st.error = ''; emit(); }
      catch (e) {
        if (/409/.test(e.message)) { queue.shift(); continue; }          // уже есть — считаем отправленным
        st.error = 'Облако недоступно, кусок подождёт: ' + (e.message || e); emit();
        await new Promise(r => setTimeout(r, 3000));
        if (!st.active && !st.stopping && !queue.length) break;
      }
    }
  } finally { flushing = false; }
}

export async function stop() {
  if (!st.active) return;
  st.stopping = true; st.active = false; emit();
  logUpsert({ sessionId: st.sessionId, stoppedAt: new Date().toISOString(), seconds: st.seconds });
  clearTimeout(segTimer); clearInterval(tickTimer);
  document.removeEventListener('visibilitychange', onVisible);
  try { if (rec && rec.state !== 'inactive') rec.stop(); } catch {}
  await new Promise(r => setTimeout(r, 400));   // дождаться последнего ondataavailable
  try { stream?.getTracks().forEach(t => t.stop()); } catch {}
  try { await wakeLock?.release(); } catch {} wakeLock = null;
  queue.push({ id: `${st.sessionId}-${st.seq}`, body: { id: `${st.sessionId}-${st.seq}`, vault_id: vaultId(), session_id: st.sessionId, seq: st.seq++, kind: 'stop' } });
  st.queued = queue.length; emit();
  await flush();
  st.stopping = false; emit();
}
export function discard() { stopPolling(); st = fresh(); emit(); }

// ---------- готовая запись файлом (Диктофон iOS работает и с выключенным экраном) ----------
const MAX_FILE = 25 * 1024 * 1024;   // ≈ 40 минут m4a; длиннее — просить разделить в Диктофоне
function audioSeconds(file) {
  return new Promise((resolve) => {
    try {
      const a = document.createElement('audio'); const url = URL.createObjectURL(file);
      const done = (v) => { URL.revokeObjectURL(url); resolve(v); };
      a.preload = 'metadata'; a.onloadedmetadata = () => done(isFinite(a.duration) ? Math.round(a.duration) : null); a.onerror = () => done(null); a.src = url;
      setTimeout(() => done(null), 4000);
    } catch { resolve(null); }
  });
}
// Читает файл целиком и проверяет, что прочитано столько байт, сколько заявлено. На iPhone файл из Диктофона
// иногда приходит обрезанным (ровно 64 КБ: не скачанная из iCloud запись или сбой чтения) — такой m4a без
// атома moov не распознать, поэтому лучше сразу сказать об этом, чем отправлять обрезок на компьютер.
async function readWhole(file) {
  const tries = [
    () => file.arrayBuffer(),
    () => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error || new Error('FileReader')); r.readAsArrayBuffer(file); }),
    () => new Response(file).arrayBuffer(),
  ];
  let bytes = null;
  for (const t of tries) {
    try { bytes = new Uint8Array(await t()); } catch { continue; }
    if (bytes.length === file.size) break;
  }
  if (!bytes || bytes.length !== file.size) throw new Error(`Файл прочитан не полностью (${bytes ? bytes.length : 0} из ${file.size} байт). Откройте запись в Диктофоне, чтобы она скачалась из iCloud, и попробуйте снова`);
  return bytes;
}
// m4a/mp4 без атома moov (у Диктофона он в конце файла) — неполный файл; ищем «moov» в последних и первых 2 МБ
function looksComplete(bytes, mime, name) {
  const mp4 = /mp4|m4a|aac|quicktime/i.test(mime) || /\.(m4a|mp4|aac|mov)$/i.test(name || '');
  if (!mp4 || bytes.length < 16) return true;
  const has = (u8) => { for (let i = 0; i + 4 <= u8.length; i++) if (u8[i] === 0x6d && u8[i + 1] === 0x6f && u8[i + 2] === 0x6f && u8[i + 3] === 0x76) return true; return false; };
  const span = 2 * 1024 * 1024;
  return has(bytes.subarray(Math.max(0, bytes.length - span))) || has(bytes.subarray(0, Math.min(bytes.length, span)));
}
const mimeByName = (name) => ({ m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg', webm: 'audio/webm', caf: 'audio/x-caf' })[String(name || '').split('.').pop().toLowerCase()] || 'audio/mp4';
export async function uploadFile(file, { onProgress, eventId = null } = {}) {
  if (st.active || st.stopping) throw new Error('Сначала остановите текущую запись');
  if (!vaultId()) throw new Error('Включите синхронизацию в Настройках: запись уходит в то же облако, под тем же паролем');
  if (!file || !file.size) throw new Error('Файл пустой');
  if (file.size > MAX_FILE) throw new Error('Файл больше 25 МБ (примерно 40 минут). Разделите запись в Диктофоне на части и загрузите по очереди');
  stopPolling();
  const mime = file.type || mimeByName(file.name);
  onProgress?.('Читаю файл…');
  const bytes = await readWhole(file);
  if (!looksComplete(bytes, mime, file.name)) throw new Error(`Файл неполный (${Math.round(file.size / 1024)} КБ, нет заголовка записи). Откройте запись в Диктофоне, дождитесь загрузки из iCloud и попробуйте снова`);
  const seconds = await audioSeconds(file);
  st = { ...fresh(), sessionId: uid(), startedAt: new Date().toISOString(), seconds: seconds || 0, mime, uploading: true, eventId: eventId || null };
  logUpsert({ sessionId: st.sessionId, startedAt: st.startedAt, stoppedAt: st.startedAt, seconds: seconds || 0, file: file.name, eventId: eventId || null });
  try { localStorage.setItem(LAST_KEY, JSON.stringify({ sessionId: st.sessionId, startedAt: st.startedAt })); } catch {}
  emit();
  try {
    onProgress?.('Шифрую файл…');
    const enc = await encryptBytes(bytes);
    onProgress?.('Отправляю на компьютер…');
    await supa('voice_chunks', { method: 'POST', body: { id: `${st.sessionId}-0`, vault_id: vaultId(), session_id: st.sessionId, seq: 0, kind: 'audio', mime: st.mime, seconds: seconds || null, blob: enc }, prefer: 'return=minimal' });
    await supa('voice_chunks', { method: 'POST', body: { id: `${st.sessionId}-1`, vault_id: vaultId(), session_id: st.sessionId, seq: 1, kind: 'stop' }, prefer: 'return=minimal' });
    st.sent = 1; st.uploading = false; emit();
    startPolling(st.sessionId);
    return st;
  } catch (e) { st.uploading = false; st.error = 'Не удалось отправить файл: ' + (e.message || e); emit(); throw e; }
}

// ---------- статус от воркера ----------
function startPolling(sessionId) {
  stopPolling();
  const since = Date.now();
  const tick = async () => {
    try {
      const rows = await supa(`voice_sessions?id=eq.${encodeURIComponent(sessionId)}&select=blob,updated_at`);
      if (rows?.[0]?.blob) {
        const s = await decryptJSON(rows[0].blob);
        const n = Array.isArray(s.items) ? s.items.length : 0;
        const grew = n > st.itemsSeen, done = s.status === 'done';
        st.status = s; st.statusAt = Date.now(); st.workerSilent = false; st.itemsSeen = n;
        if ((grew || (done && !st.done)) && syncStatus().enabled) syncNow().catch(() => {});
        if (done) { st.done = true; if (!st.active && !st.stopping) { emit(); setTimeout(stopPolling, 12000); return; } }
      } else if (Date.now() - since > SILENT_MS && !st.status) st.workerSilent = true;
      if (st.statusAt && Date.now() - st.statusAt > 90000 && st.active) st.workerSilent = true;
    } catch (e) { console.warn('voice status', e); }
    emit();
  };
  pollTimer = setInterval(tick, POLL_MS); tick();
}
function stopPolling() { clearInterval(pollTimer); pollTimer = null; }
// После перезагрузки страницы: показать итог последней записи
export function resumeLast() {
  if (st.active || st.sessionId) return st;
  try { const last = JSON.parse(localStorage.getItem(LAST_KEY) || 'null'); if (last?.sessionId && Date.now() - new Date(last.startedAt).getTime() < 6 * 3600 * 1000) { st = { ...fresh(), sessionId: last.sessionId, startedAt: last.startedAt, eventId: last.eventId || null }; startPolling(last.sessionId); } } catch {}
  return st;
}

// ---------- диктовка в поле через компьютер ----------
// Когда браузер не умеет распознавать речь (PWA на iPhone), микрофон у поля пишет звук теми же кусками в
// voice_chunks с session_id "dict_…": воркер для таких сессий возвращает только транскрипт (без задач и заметок).
let dct = null;   // { sessionId, stream, rec, seq, timer, queue, flushing, poll, stopping, onText, onState, lastText, startedAt }
export const dictationSupported = () => supported() && !!vaultId();
export const dictationActive = () => !!dct;
export async function dictationStart({ onText, onState } = {}) {
  if (dct) return dct;
  if (!dictationSupported()) throw new Error(vaultId() ? 'Этот браузер не умеет записывать звук' : 'Для диктовки включите синхронизацию в Настройках');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  dct = { sessionId: 'dict_' + uid(), stream, rec: null, seq: 0, timer: null, queue: [], flushing: false, poll: null, stopping: false, onText, onState, lastText: '', startedAt: Date.now(), mime: pickMime(), status: null };
  onState?.('rec');
  dSegment();
  dct.poll = setInterval(dPoll, 2500);
  return dct;
}
function dSegment() {
  const d = dct; if (!d || d.stopping) return;
  try { d.rec = new MediaRecorder(d.stream, d.mime ? { mimeType: d.mime, audioBitsPerSecond: 32000 } : undefined); } catch { d.rec = new MediaRecorder(d.stream); }
  const mySeq = d.seq++, t0 = Date.now(), rec = d.rec;
  rec.ondataavailable = (e) => { if (e.data && e.data.size > 0) dUpload(d, mySeq, e.data, rec.mimeType || d.mime, (Date.now() - t0) / 1000); };
  rec.onstop = () => { if (dct === d && !d.stopping) dSegment(); };
  rec.start();
  d.timer = setTimeout(() => { try { if (rec.state !== 'inactive') rec.stop(); } catch {} }, CHUNK_SEC * 1000);
}
async function dUpload(d, mySeq, blob, mime, seconds) {
  try { const enc = await encryptBytes(new Uint8Array(await blob.arrayBuffer())); d.queue.push({ id: `${d.sessionId}-${mySeq}`, vault_id: vaultId(), session_id: d.sessionId, seq: mySeq, kind: 'audio', mime, seconds: Math.round(seconds * 10) / 10, blob: enc }); dFlush(d); }
  catch (e) { console.warn('dictation chunk', e); }
}
async function dFlush(d) {
  if (d.flushing) return; d.flushing = true;
  try { while (d.queue.length) { const body = d.queue[0]; try { await supa('voice_chunks', { method: 'POST', body, prefer: 'return=minimal' }); d.queue.shift(); } catch (e) { if (/409/.test(e.message)) { d.queue.shift(); continue; } d.onState?.('error', e.message || String(e)); await new Promise(r => setTimeout(r, 3000)); if (dct !== d && !d.queue.length) break; } } }
  finally { d.flushing = false; }
}
async function dPoll() {
  const d = dct; if (!d) return;
  try {
    const rows = await supa(`voice_sessions?id=eq.${encodeURIComponent(d.sessionId)}&select=blob,updated_at`);
    if (rows?.[0]?.blob) {
      const s = await decryptJSON(rows[0].blob); d.status = s;
      const text = String(s.transcript || '').trim();
      if (text && text !== d.lastText) { d.lastText = text; d.onText?.(text, s.status === 'done'); }
      if (s.status === 'done' && d.stopping) dFinish(d, true);
    } else if (!d.stopping && Date.now() - d.startedAt > SILENT_MS && !d.status) d.onState?.('silent');
  } catch (e) { console.warn('dictation status', e); }
  if (d.stopping && Date.now() - d.stoppedAt > 90000) dFinish(d, false);   // компьютер так и не ответил
}
function dFinish(d, ok) {
  if (dct !== d) return;
  clearInterval(d.poll); dct = null;
  d.onState?.(ok ? 'done' : 'timeout');
}
export async function dictationStop() {
  const d = dct; if (!d || d.stopping) return;
  d.stopping = true; d.stoppedAt = Date.now(); d.onState?.('wait');
  clearTimeout(d.timer);
  try { if (d.rec && d.rec.state !== 'inactive') d.rec.stop(); } catch {}
  await new Promise(r => setTimeout(r, 400));
  try { d.stream.getTracks().forEach(t => t.stop()); } catch {}
  d.queue.push({ id: `${d.sessionId}-${d.seq}`, vault_id: vaultId(), session_id: d.sessionId, seq: d.seq++, kind: 'stop' });
  await dFlush(d);
  if (d.status?.status === 'done') dFinish(d, true);
}
export function dictationCancel() { const d = dct; if (!d) return; clearTimeout(d.timer); clearInterval(d.poll); try { d.rec?.stop(); } catch {} try { d.stream.getTracks().forEach(t => t.stop()); } catch {} dct = null; }
