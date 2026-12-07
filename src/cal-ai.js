// Разбор календаря локальной моделью: памятка к встрече (events.prep), разбор дня и недели (коллекция calReviews,
// key 'day:YYYY-MM-DD' | 'week:YYYY-MM-DD'), напоминание записать встречу (полоска внизу экрана за 2 минуты до начала)
// и привязка итогов записи к событию (notes.eventId, events.recordingNoteId). Модель работает там, где она есть (Mac);
// напоминание и привязка — на любом устройстве.
import { db } from './db.js';
import { askPlain, aiReady } from './ai.js';
import { esc, today, addDays, fmtDate, startOfWeek, weekDays } from './ui.js';
import { eventsOn, nowHM } from './model.js';

const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const emit = () => window.dispatchEvent(new Event('ultimate:calai'));
const hmToMin = (hm) => { const m = String(hm || '').match(/^(\d{1,2}):(\d{2})/); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
export const isMeeting = (ev) => !!ev && (ev.kind === 'meeting' || (ev.gcal?.attendees || []).length > 0 || !!ev.gcal?.meetUrl);
export const attendeeNames = (ev) => (ev?.gcal?.attendees || []).map(a => a.name || a.email).filter(Boolean);
export const durationMin = (ev) => { const a = hmToMin(ev.time), b = hmToMin(ev.endTime); return a != null && b != null && b > a ? b - a : (ev.time ? 60 : 0); };
// Текст модели → html: строки, «Подпись:» в начале строки жирным.
export const reviewHtml = (text) => esc(String(text || '').trim()).split('\n').map(l => l.trim()).filter(Boolean).map(l => l.replace(/^\*\*(.+?)\*\*:?\s*/, '<b>$1:</b> ').replace(/^([^:<]{2,40}):\s/, '<b>$1:</b> ').replace(/^[-•*]\s+/, '• ')).join('<br>');

// Встречи от текущего момента на N часов вперёд (только с временем), по порядку.
export function meetingsAhead(hours = 36) {
  const t = today(), hm = nowHM(); const out = [];
  for (let i = 0; i <= Math.ceil(hours / 24); i++) { const d = addDays(t, i); for (const ev of eventsOn(d)) if (ev.time && (i > 0 || ev.time >= hm)) out.push({ ...ev, on: d }); }
  return out.filter(ev => { const ms = new Date(`${ev.on}T${ev.time}:00`).getTime() - Date.now(); return ms >= 0 && ms <= hours * 3600000; });
}
// Заметка с итогом записи этой встречи (пишет воркер; привязывается в linkRecordings).
export function recordingNote(ev) {
  if (!ev) return null;
  return (ev.recordingNoteId && db.get('notes', ev.recordingNoteId)) || db.all('notes').find(n => n.eventId === ev.id) || null;
}

// Контекст для памятки: люди из базы, похожие на участников, их заметки и открытые задачи; прошлые встречи с таким же
// названием и их итоги; заметки со словами из названия.
function contextFor(ev) {
  const people = db.all('people');
  const matched = new Map();
  if (ev.personId) { const p = db.get('people', ev.personId); if (p) matched.set(p.id, p); }
  for (const a of (ev.gcal?.attendees || [])) {
    const first = String(a.name || '').split(/\s+/)[0]?.toLowerCase(); const mail = String(a.email || '').toLowerCase();
    for (const p of people) {
      const pn = String(p.name || '').toLowerCase();
      if ((mail && String(p.email || '').toLowerCase() === mail) || (first && first.length > 2 && pn.split(/\s+/).includes(first))) matched.set(p.id, p);
    }
  }
  const lines = [];
  for (const p of [...matched.values()].slice(0, 4)) {
    const notes = db.all('notes').filter(n => n.personId === p.id).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 3);
    const tasks = db.all('tasks').filter(t => t.personId === p.id && !t.done).slice(0, 5);
    lines.push(`• ${p.name}${p.role ? ` (${p.role})` : ''}${p.notes ? `: ${cut(p.notes, 160)}` : ''}`);
    for (const t of tasks) lines.push(`  задача: ${cut(t.title, 90)}${t.direction === 'theirs' ? ' (жду от этого человека)' : ''}`);
    for (const n of notes) lines.push(`  заметка ${String(n.createdAt).slice(0, 10)}: ${cut(n.title, 60)} — ${cut(n.body, 160)}`);
  }
  const prev = db.all('events').filter(x => x.id !== ev.id && x.title === ev.title && x.date < ev.date).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 2);
  for (const x of prev) {
    const note = recordingNote(x);
    lines.push(`• прошлая «${cut(x.title, 50)}» ${x.date}${note ? `: итог — ${cut(String(note.body).replace(/\*\*/g, ''), 450)}` : ' (итога записи нет)'}`);
  }
  const words = String(ev.title || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 3);
  if (words.length) {
    const hits = db.all('notes').filter(n => !n.tgPost && n.eventId !== ev.id && words.some(w => `${n.title} ${n.body}`.toLowerCase().includes(w))).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 3);
    for (const n of hits) lines.push(`• заметка ${String(n.createdAt).slice(0, 10)}: ${cut(n.title, 60)} — ${cut(n.body, 160)}`);
  }
  return lines.join('\n');
}

const busyPrep = new Set();
export const isPreparing = (id) => busyPrep.has(id);
// Памятка к встрече от модели → events.prep. Возвращает текст или null.
export async function prepEvent(ev, { signal } = {}) {
  if (!ev || busyPrep.has(ev.id) || !aiReady()) return null;
  busyPrep.add(ev.id); emit();
  try {
    const ctx = contextFor(ev);
    const who = attendeeNames(ev);
    const raw = await askPlain(`Ты помогаешь подготовиться к встрече. Сегодня ${today()}.
Встреча: «${ev.title}», ${fmtDate(ev.date, { relative: false })}${ev.time ? ` в ${ev.time}${ev.endTime ? `–${ev.endTime}` : ''}` : ''}${ev.place && !/^https?:/.test(ev.place) ? `, где: ${cut(ev.place, 80)}` : ''}.
${who.length ? `Участники: ${who.slice(0, 12).join(', ')}.` : ''}
${ev.gcal?.description ? `Описание из календаря: ${cut(ev.gcal.description, 700)}` : ''}
${ctx ? `Что известно из заметок и задач:\n${ctx}` : 'Из заметок про эту встречу ничего не известно.'}

Напиши памятку по-русски, коротко (до 120 слов), без вступлений, строками:
Цель: одна фраза, зачем эта встреча.
Подготовить: 2–4 пункта, что посмотреть или взять с собой (опирайся на известное; если данных нет — разумные пункты по теме).
Спросить и зафиксировать: 2–3 вопроса или договорённости, которые стоит закрыть.${ctx ? '\nЕсли с прошлой встречи остались открытые пункты — назови их.' : ''}`, { maxTokens: 420, signal });
    const text = String(raw || '').trim();
    if (!text) return null;
    db.update('events', ev.id, { prep: text, prepAt: new Date().toISOString() });
    return text;
  } finally { busyPrep.delete(ev.id); emit(); }
}

// ---------- разбор дня и недели ----------
export const reviewFor = (key) => db.all('calReviews').find(r => r.key === key) || null;
const sigOf = (list) => list.map(e => `${e.date}${e.time}${e.endTime}${cut(e.title, 30)}`).join('|');
export function dayStats(d) {
  const evs = eventsOn(d);
  const meetings = evs.filter(isMeeting);
  const minutes = meetings.reduce((s, e) => s + durationMin(e), 0);
  const timed = evs.filter(e => e.time).map(e => ({ e, a: hmToMin(e.time), b: hmToMin(e.endTime) ?? hmToMin(e.time) + 60 })).sort((x, y) => x.a - y.a);
  const overlaps = [], tight = [];
  for (let i = 1; i < timed.length; i++) { const p = timed[i - 1], c = timed[i]; if (c.a < p.b) overlaps.push([p.e.title, c.e.title]); else if (c.a - p.b <= 5) tight.push([p.e.title, c.e.title]); }
  return { events: evs, meetings, minutes, overlaps, tight };
}
export function weekStats(ws) {
  const days = weekDays(ws).map(d => ({ d, ...dayStats(d) }));
  const meetings = days.reduce((s, x) => s + x.meetings.length, 0);
  const minutes = days.reduce((s, x) => s + x.minutes, 0);
  const busiest = [...days].sort((a, b) => b.minutes - a.minutes || b.events.length - a.events.length)[0];
  const free = days.filter(x => !x.events.length).map(x => x.d);
  const overlaps = days.flatMap(x => x.overlaps.map(pair => ({ d: x.d, pair })));
  return { days, meetings, minutes, busiest: busiest && busiest.events.length ? busiest.d : null, free, overlaps };
}
const busyReview = new Set();
export const isReviewing = (key) => busyReview.has(key);
const WD = ['понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье'];
export const wdName = (d) => WD[(new Date(d + 'T00:00').getDay() + 6) % 7];
const listDay = (evs) => evs.map(e => `  ${e.time || 'весь день'}${e.endTime ? `–${e.endTime}` : ''} ${cut(e.title, 70)}${attendeeNames(e).length ? ` (${attendeeNames(e).slice(0, 5).join(', ')}${attendeeNames(e).length > 5 ? '…' : ''})` : ''}${e.place && !/^https?:/.test(e.place) ? ` — ${cut(e.place, 40)}` : ''}`).join('\n');
function saveReview(key, date, text, sig, stats) {
  const have = reviewFor(key);
  const rec = { key, date, text, sig, stats };
  if (have) db.update('calReviews', have.id, rec); else db.add('calReviews', rec);
  return reviewFor(key);
}

export async function reviewDay(d = today(), { force = false, signal } = {}) {
  const key = `day:${d}`;
  const st = dayStats(d);
  const have = reviewFor(key);
  if (!st.events.length || busyReview.has(key) || !aiReady()) return have;
  if (have && !force && have.sig === sigOf(st.events)) return have;
  busyReview.add(key); emit();
  try {
    const tasks = db.all('tasks').filter(t => t.date === d && !t.done && t.direction !== 'theirs').slice(0, 8).map(t => `  ${cut(t.title, 70)}`).join('\n');
    const raw = await askPlain(`Ты — личный ассистент. Разбери день ${fmtDate(d, { relative: false })} (${wdName(d)}) по календарю.
События:
${listDay(st.events)}
${tasks ? `Задачи на день:\n${tasks}` : ''}
${st.overlaps.length ? `Накладки по времени: ${st.overlaps.map(o => `«${o[0]}» и «${o[1]}»`).join('; ')}.` : ''}
${st.tight.length ? `Впритык без перерыва: ${st.tight.map(o => `«${o[0]}» → «${o[1]}»`).join('; ')}.` : ''}
Напиши по-русски 3–5 коротких фраз без вступления: что главное в этом дне, к чему подготовиться заранее, где перегруз или накладка и что с этим сделать, где окно для сосредоточенной работы. Не повторяй список событий.`, { maxTokens: 350, signal });
    const text = String(raw || '').trim(); if (!text) return have;
    return saveReview(key, d, text, sigOf(st.events), { meetings: st.meetings.length, minutes: st.minutes, overlaps: st.overlaps.length });
  } finally { busyReview.delete(key); emit(); }
}
export async function reviewWeek(ws = startOfWeek(today()), { force = false, signal } = {}) {
  const key = `week:${ws}`;
  const st = weekStats(ws);
  const all = st.days.flatMap(x => x.events);
  const have = reviewFor(key);
  if (!all.length || busyReview.has(key) || !aiReady()) return have;
  if (have && !force && have.sig === sigOf(all)) return have;
  busyReview.add(key); emit();
  try {
    const body = st.days.filter(x => x.events.length).map(x => `${fmtDate(x.d, { relative: false })}, ${wdName(x.d)}${x.minutes ? ` (встреч ~${Math.round(x.minutes / 6) / 10} ч)` : ''}:\n${listDay(x.events)}`).join('\n');
    const raw = await askPlain(`Ты — личный ассистент. Разбери неделю с ${fmtDate(ws, { relative: false })} по календарю. Сегодня ${today()}.
${body}
${st.free.length ? `Дней без событий: ${st.free.map(wdName).join(', ')}.` : ''}
${st.overlaps.length ? `Накладки: ${st.overlaps.map(o => `${wdName(o.d)} «${o.pair[0]}» и «${o.pair[1]}»`).join('; ')}.` : ''}
Напиши по-русски без вступления, до 150 слов, строками:
Главное на неделе: 2–3 встречи или события, которые важнее остальных, и почему.
Подготовиться заранее: к чему и что именно.
Нагрузка: самый плотный день, где нет перерывов, что стоит перенести или сократить.
Окна для работы: когда есть время на сосредоточенные задачи.
Не пересказывай весь список событий.`, { maxTokens: 520, signal });
    const text = String(raw || '').trim(); if (!text) return have;
    return saveReview(key, ws, text, sigOf(all), { meetings: st.meetings, minutes: st.minutes, busiest: st.busiest, free: st.free.length, overlaps: st.overlaps.length });
  } finally { busyReview.delete(key); emit(); }
}

// ---------- привязка итогов записи к встрече ----------
// Журнал записей устройства (voice-rec.js, localStorage ultimate_voice_log) хранит eventId сессии; заметку с итогом
// пишет воркер (link.sessionId, теги «голос»). Когда она доехала через синхронизацию — связываем в обе стороны.
export function linkRecordings() {
  let log = [];
  try { log = JSON.parse(localStorage.getItem('ultimate_voice_log') || '[]') || []; } catch { return 0; }
  let n = 0, changed = false;
  const isVoice = (x) => (x.tags || []).includes('голос') || /^🎙/.test(x.title || '') || x.link?.kind === 'voice';
  for (const l of log) {
    if (!l.eventId || l.linked) continue;
    const ev = db.get('events', l.eventId);
    if (!ev) { l.linked = true; changed = true; continue; }
    const t0 = new Date(l.startedAt).getTime();
    const note = db.all('notes').find(x => x.link?.sessionId === l.sessionId) || db.all('notes').find(x => isVoice(x) && !x.eventId && Math.abs(new Date(x.createdAt).getTime() - t0) < 4 * 60000);
    if (!note) { if (Date.now() - t0 > 3 * 86400000) { l.linked = true; changed = true; } continue; }
    db.update('notes', note.id, { eventId: ev.id, personId: note.personId || ev.personId || null, type: note.type || 'meeting' });
    db.update('events', ev.id, { recordingNoteId: note.id });
    l.linked = true; changed = true; n++;
  }
  if (changed) try { localStorage.setItem('ultimate_voice_log', JSON.stringify(log)); } catch {}
  if (n) emit();
  return n;
}

// ---------- напоминание записать встречу ----------
const REM_KEY = 'ultimate_meet_reminded';
const reminded = () => { try { const j = JSON.parse(localStorage.getItem(REM_KEY) || '{}'); return j.d === today() ? new Set(j.ids) : new Set(); } catch { return new Set(); } };
const markReminded = (id) => { try { const s = reminded(); s.add(id); localStorage.setItem(REM_KEY, JSON.stringify({ d: today(), ids: [...s] })); } catch {} };
// Встреча, которая вот-вот начнётся или идёт сейчас (для кнопки «Записать» на главной).
export function currentMeeting({ before = 10, after = 90 } = {}) {
  const now = hmToMin(nowHM());
  return eventsOn(today()).find(e => e.time && isMeeting(e) && now >= hmToMin(e.time) - before && now <= (hmToMin(e.endTime) ?? hmToMin(e.time) + after)) || null;
}
let bannerEl = null;
export function showMeetingBanner(ev) {
  hideMeetingBanner();
  bannerEl = document.createElement('div');
  bannerEl.className = 'meet-banner';
  bannerEl.innerHTML = `<div class="mb-main"><div class="tiny muted">Встреча ${ev.time ? `в ${esc(ev.time)}` : 'сейчас'}</div><div class="mb-title">${esc(ev.title)}</div></div>
    <a class="btn sm" href="#/record?start=1&event=${esc(ev.id)}"><span class="rec-dot-mini"></span> Записать</a>
    <button type="button" class="icon-btn sm" data-mb-close aria-label="Закрыть">✕</button>`;
  bannerEl.addEventListener('click', (e) => { if (e.target.closest('[data-mb-close]') || e.target.closest('a')) hideMeetingBanner(); });
  document.body.appendChild(bannerEl);
  setTimeout(hideMeetingBanner, 10 * 60 * 1000);
}
export function hideMeetingBanner() { if (bannerEl) { bannerEl.remove(); bannerEl = null; } }

let watch = false;
export function startCalendarAiWatch() {
  if (watch) return; watch = true;
  // напоминание и привязка — на любом устройстве
  const remind = () => {
    if (db.settings().calRemind === false || location.hash.startsWith('#/record')) return;
    const now = hmToMin(nowHM()); const seen = reminded();
    for (const e of eventsOn(today())) {
      if (!e.time || !isMeeting(e) || seen.has(e.id)) continue;
      const diff = hmToMin(e.time) - now;
      if (diff <= 2 && diff >= -3) { markReminded(e.id); showMeetingBanner(e); break; }
    }
  };
  setTimeout(remind, 5000); setInterval(remind, 30000);
  setTimeout(linkRecordings, 8000); setInterval(linkRecordings, 60000);
  // разбор моделью — там, где она есть (Mac)
  const auto = async () => {
    if (!aiReady()) return;
    try {
      if (db.settings().calPrepAuto !== false) {
        let n = 0;
        for (const ev of meetingsAhead(36)) { if (n >= 2) break; if (isMeeting(ev) && !ev.prep) { await prepEvent(ev); n++; } }
      }
      await reviewDay(today());
      const ws = startOfWeek(today());
      const wr = reviewFor(`week:${ws}`);
      if (!wr || String(wr.updatedAt).slice(0, 10) !== today()) await reviewWeek(ws);
    } catch (e) { console.warn('calendar ai', e); }
  };
  setTimeout(auto, 40000);
  setInterval(auto, 10 * 60 * 1000);
  window.addEventListener('ultimate:gcal', () => setTimeout(auto, 3000));
  window.addEventListener('ultimate:ai', () => { if (aiReady()) setTimeout(auto, 6000); });
}
