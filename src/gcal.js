// Google Календарь (и любой другой по секретной iCal-ссылке). Ссылку хранит serve.py на Mac (cal/config.json),
// он же скачивает .ics и разворачивает повторы (/__cal/sync → cal/data.json). Приложение на Mac забирает готовые
// события и кладёт их в коллекцию events с source 'google' (id 'gcal_<key>'), откуда они через синхронизацию
// попадают на телефон. Поля от календаря перезаписываются при каждом обновлении, свои (kind, personId, notes, prep,
// recordingNoteId) остаются. Ссылка наружу с сервера не отдаётся — только имя календаря и число событий.
import { db } from './db.js';
import { bridgeStatus, probeLocal } from './signals.js';

let status = null, syncing = false;
export const gcalStatus = () => status;
export const isSyncing = () => syncing;
const emit = () => window.dispatchEvent(new Event('ultimate:gcal'));

async function base() { if (bridgeStatus().local === null) await probeLocal(); return bridgeStatus().local ? bridgeStatus().base : null; }
const NO_BRIDGE = 'Нет связи с сервером ULTIMATE на Mac: откройте приложение через start.command.';
async function call(action, { method = 'GET', body = null, timeout = 20000 } = {}) {
  const b = await base(); if (b === null) throw new Error(NO_BRIDGE);
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(`${b}/__cal/${action}${method === 'GET' ? `?t=${Date.now().toString(36)}` : ''}`, { method, cache: 'no-store', signal: ctl.signal, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok && !j.error) throw new Error(`сервер ответил ${r.status}`);
    return j;
  } finally { clearTimeout(tm); }
}
export async function refreshStatus() { status = await call('status'); emit(); return status; }
export async function addCalendar(url, name = '') {
  const r = await call('config', { method: 'POST', body: { url, name }, timeout: 90000 });
  if (!r.ok) throw new Error(r.error || 'не удалось подключить календарь');
  const n = await importFromServer();
  try { localStorage.setItem('ultimate_gcal_synced', new Date().toISOString()); } catch {}
  await refreshStatus();
  return { ...r, imported: n };
}
export async function removeCalendar(id) {
  const r = await call('remove', { method: 'POST', body: { id } });
  for (const e of db.all('events')) if (e.source === 'google' && e.gcal?.calendarId === id) db.remove('events', e.id);
  status = r; emit(); return r;
}
export const googleEvents = () => db.all('events').filter(e => e.source === 'google');
export const googleUsed = () => googleEvents().length > 0;

export async function sync() {
  if (syncing) return null;
  syncing = true; emit();
  try {
    const r = await call('sync', { timeout: 90000 });
    if (!r.ok) throw new Error(r.error || 'обновление не удалось');
    const n = await importFromServer();
    try { localStorage.setItem('ultimate_gcal_synced', new Date().toISOString()); } catch {}
    await refreshStatus();
    return { ...r, imported: n };
  } finally { syncing = false; emit(); }
}
async function importFromServer() { const data = await call('data', { timeout: 30000 }); return importData(data); }
export function lastSyncAt() { try { return localStorage.getItem('ultimate_gcal_synced'); } catch { return null; } }
export function stale(ms = 15 * 60 * 1000) { const t = lastSyncAt(); return !t || Date.now() - new Date(t).getTime() > ms; }

// Тип события: с участниками или ссылкой на созвон — встреча, иначе рабочее. Ставится только при первом появлении.
const guessKind = (e) => ((e.attendees || []).length || e.meetUrl) ? 'meeting' : 'work';
// Подпись полей, которые приходят из календаря: если не изменилась — запись не трогаем (меньше шума в синхронизации).
const sigOf = (x) => JSON.stringify([x.title, x.date, x.time, x.endTime, x.place, x.gcal?.description, x.gcal?.meetUrl, x.gcal?.attendees, x.gcal?.status, x.gcal?.calendar]);

// Записать события с сервера в базу. Возвращает число добавленных/обновлённых.
export function importData(data) {
  const list = Array.isArray(data?.events) ? data.events : [];
  const win = data?.window || null;
  const okCals = new Set((data?.calendars || []).filter(c => !c.error).map(c => c.id));
  const fresh = new Set();
  let n = 0;
  for (const e of list) {
    if (!e.key || !e.date) continue;
    const id = 'gcal_' + e.key; fresh.add(id);
    const gcal = { uid: e.uid || '', calendarId: e.calendarId || '', calendar: e.calendar || '', description: e.description || '', meetUrl: e.meetUrl || '', attendees: e.attendees || [], organizer: e.organizer || null, allDay: !!e.allDay, recurring: !!e.recurring, status: e.status || '' };
    const patch = { title: e.title || 'Без названия', date: e.date, time: e.time || '', endTime: e.endTime || '', place: e.place || '', repeat: 'none', until: '', source: 'google', gcal };
    const cur = db.get('events', id);
    if (!cur) { db.add('events', { id, ...patch, kind: guessKind(e), notes: '', personId: null }); n++; }
    else if (sigOf(patch) !== sigOf(cur)) { db.update('events', id, patch); n++; }
  }
  // что пропало из календаря в окне выгрузки (удалено или перенесено) — убираем и у нас; календари с ошибкой загрузки не трогаем
  if (win) for (const ev of googleEvents()) if (!fresh.has(ev.id) && ev.date >= win.from && ev.date <= win.to && okCals.has(ev.gcal?.calendarId)) db.remove('events', ev.id);
  return n;
}

// Наблюдатель на Mac: события подтягиваются при запуске и каждые 15 минут. Телефон получает их через синхронизацию.
let watch = false;
export function startCalendarWatch() {
  if (watch) return; watch = true;
  let probed = false;
  const tick = async () => {
    try {
      if (await base() === null) return;
      if (!probed) { probed = true; await refreshStatus(); }
      if (status?.configured && !syncing) await sync();
    } catch (e) { console.warn('gcal', e); }
  };
  setTimeout(tick, 12000);
  setInterval(tick, 15 * 60 * 1000);
}
