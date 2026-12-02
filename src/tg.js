// Чаты Telegram: данные приходят с локального сервера ULTIMATE (serve.py → tg/collect.py) и живут только
// в памяти страницы и на диске Mac (tg/data/messages.json). В базу приложения и в облачную синхронизацию
// переписка не попадает. Здесь: загрузка, «кто ждёт ответа» без модели, приоритеты людей, «прочитано / не важно»,
// затишье с важными людьми, тексты для разбора моделью (переписка за день, одна группа, черновик ответа), поиск.
import { db } from './db.js';
import { bridgeStatus, probeLocal } from './signals.js';
import { today } from './ui.js';

const PREFS_KEY = 'ultimate_tg_prefs';
const SUMMARY_KEY = 'ultimate_tg_summary';
const GROUPS_KEY = 'ultimate_tg_groups';
let cache = null;            // { chats: {id: {...}}, messages: [...], syncedAt, me }
let status = null;           // ответ /__tg/status
let syncing = false;

export const isSyncing = () => syncing;
export const tgData = () => cache;
export const tgStatus = () => status;

// Настройки раздела (только на этом Mac): exclude — чаты вне разбора; priority — { chatId: 1 важный | -1 не важный };
// dismissed — { chatId: id последнего сообщения, которое отмечено «прочитано» }; quietDays — через сколько дней молчания напоминать.
const DEF = { exclude: [], hours: 24, allowCloud: false, priority: {}, dismissed: {}, quietDays: 7 };   // exclude/priority — устаревшие, см. chatMarks
export function prefs() { try { return { ...DEF, ...(JSON.parse(localStorage.getItem(PREFS_KEY) || 'null') || {}) }; } catch { return { ...DEF }; } }
export function setPrefs(patch) { try { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...prefs(), ...patch })); } catch {} window.dispatchEvent(new Event('ultimate:tg')); }
// Итоги разбора (JSON без переписки). При chatsSyncSummary — в базе (коллекция chatDigests, синхронизируется на
// телефон), иначе только в localStorage этого Mac. Читаем из обоих мест, новее — главнее.
const syncOn = () => db.settings().chatsSyncSummary !== false;
const newer = (a, b) => !a ? b : !b ? a : String(b.at || '') > String(a.at || '') ? b : a;
export function lastSummary() {
  let ls = null; try { ls = JSON.parse(localStorage.getItem(SUMMARY_KEY) || 'null'); } catch {}
  const d = db.get('chatDigests', 'chat_day');
  return newer(ls, d ? { date: d.date, result: d.result, chats: d.chats, messages: d.messages, at: d.at, chatIndex: d.chatIndex || [], from: 'db' } : null);
}
export function saveSummary(obj) {
  // chatIndex — имена личных чатов (id, name, username, lastAt), чтобы на телефоне работали «кто это?» и связка с карточками
  const chatIndex = cache ? chatList().slice(0, 300).map(c => ({ id: c.id, name: c.name, kind: c.kind, username: c.username || null, lastAt: c.lastAt || null })) : (lastSummary()?.chatIndex || []);
  const rec = { ...obj, at: new Date().toISOString(), chatIndex };
  try { localStorage.setItem(SUMMARY_KEY, JSON.stringify(rec)); } catch {}
  if (syncOn()) db.upsert('chatDigests', { id: 'chat_day', kind: 'day', date: rec.date, result: rec.result, chats: rec.chats, messages: rec.messages, at: rec.at, chatIndex });
}
// Люди из чатов без переписки на этом устройстве (телефон): из индекса последнего разбора
export const chatIndex = () => (cache ? chatList() : (lastSummary()?.chatIndex || [])).filter(c => (c.kind || 'user') === 'user');
export const chatIndexAll = () => (cache ? chatList() : (lastSummary()?.chatIndex || [])).map(c => ({ ...c, kind: c.kind || 'user' }));
export function groupSummaries() {
  let all = {}; try { all = JSON.parse(localStorage.getItem(GROUPS_KEY) || 'null') || {}; } catch {}
  for (const d of db.where('chatDigests', x => x.kind === 'group')) all[d.chatId] = newer(all[d.chatId], { result: d.result, messages: d.messages, at: d.at, name: d.chatName });
  return all;
}
export function saveGroupSummary(chatId, obj) {
  const rec = { ...obj, at: new Date().toISOString(), name: cache?.chats?.[chatId]?.name || obj.name || '' };
  try { const all = JSON.parse(localStorage.getItem(GROUPS_KEY) || 'null') || {}; all[chatId] = rec; localStorage.setItem(GROUPS_KEY, JSON.stringify(all)); } catch {}
  if (syncOn()) db.upsert('chatDigests', { id: 'chat_group_' + chatId, kind: 'group', chatId, chatName: rec.name, result: rec.result, messages: rec.messages, at: rec.at });
}
// На телефоне (без Mac) имена чатов берём из сохранённых итогов
export const digestGroups = () => db.where('chatDigests', x => x.kind === 'group').sort((a, b) => String(b.at).localeCompare(String(a.at)));

// Пометки чатов (settings.chatMarks — синхронизируются, можно ставить и с телефона):
//   'vip'  — важный: выше в списках и на главной, всегда входит в сводку, разбирается сам по одному;
//   'skip' — не разбирать: не попадает в сводку, «ждут ответа», группы и затишье;
//   ''     — обычный: входит в общий разбор.
// Старые локальные настройки (priority 1/-1, exclude) один раз переносятся в пометки.
export function chatMarks() {
  const s = db.settings();
  if (s.chatMarks && typeof s.chatMarks === 'object') return s.chatMarks;
  const pr = prefs(); const m = {};
  for (const [id, v] of Object.entries(pr.priority || {})) { if (Number(v) > 0) m[id] = 'vip'; else if (Number(v) < 0) m[id] = 'skip'; }
  for (const id of pr.exclude || []) if (!m[id]) m[id] = 'skip';
  if (Object.keys(m).length) db.setSettings({ chatMarks: m });
  return m;
}
export const markOf = (id) => chatMarks()[id] || '';
export function setMark(id, mark) { const m = { ...chatMarks() }; if (mark) m[id] = mark; else delete m[id]; db.setSettings({ chatMarks: m }); window.dispatchEvent(new Event('ultimate:tg')); }
export const vipIds = () => Object.entries(chatMarks()).filter(([, v]) => v === 'vip').map(([id]) => id);
export const skipIds = () => Object.entries(chatMarks()).filter(([, v]) => v === 'skip').map(([id]) => id);
export const priorityOf = (id) => { const m = markOf(id); return m === 'vip' ? 1 : m === 'skip' ? -1 : 0; };
export function setPriority(id, v) { setMark(id, v > 0 ? 'vip' : v < 0 ? 'skip' : ''); }
// «Прочитано»: убрать чат из «ждут ответа», пока не придёт новое сообщение
export function dismiss(chatId, msgId) { setPrefs({ dismissed: { ...prefs().dismissed, [chatId]: Number(msgId) || 0 } }); }
export const isDismissed = (chatId, msgId) => (prefs().dismissed?.[chatId] || 0) >= Number(msgId);

async function base() {
  const b = bridgeStatus();
  if (b.local === null) await probeLocal();
  return bridgeStatus().local ? bridgeStatus().base : null;
}
async function call(action, { timeout = 10000 } = {}) {
  const b = await base();
  if (b === null) throw new Error('Нет связи с сервером ULTIMATE на Mac: откройте приложение через start.command.');
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(`${b}/__tg/${action}?t=${Date.now().toString(36)}`, { cache: 'no-store', signal: ctl.signal });
    if (!r.ok) throw new Error(`сервер ответил ${r.status}`);
    return await r.json();
  } finally { clearTimeout(tm); }
}

export async function refreshStatus() { status = await call('status'); return status; }
export async function load() {
  const d = await call('data', { timeout: 20000 });
  cache = { chats: d.chats || {}, messages: (d.messages || []).slice().sort((a, b) => a.date.localeCompare(b.date)), syncedAt: d.syncedAt || null, me: d.me || null };
  window.dispatchEvent(new Event('ultimate:tg'));
  return cache;
}
// Посты из чатов-заметок (tg/channel.py) и сводки ассистента — см. tg-notes.js
export async function loadChannel() { try { return await call('channel', { timeout: 30000 }); } catch { return null; } }
export async function sync() {
  if (syncing) return null;
  syncing = true; window.dispatchEvent(new Event('ultimate:tg'));
  try {
    const r = await call('sync', { timeout: 310000 });
    if (!r.ok) throw new Error(r.error || 'сбор не удался');
    await load(); await refreshStatus();
    return r;
  } finally { syncing = false; window.dispatchEvent(new Event('ultimate:tg')); }
}
export function stale(ms = 15 * 60 * 1000) { const t = cache?.syncedAt || status?.syncedAt; return !t || Date.now() - new Date(t).getTime() > ms; }
// Тихая загрузка на Mac (для главной): без сбора, только то, что уже лежит на диске
export async function autoLoad() { try { if (cache) return cache; if (await base() === null) return null; await refreshStatus(); if (status?.session) await load(); return cache; } catch { return null; } }

// ---------- люди из чатов ↔ карточки «Люди» ----------
// settings.chatPeople: { chatId: personId } (синхронизируется). Догадка по имени: основа имени карточки или её
// псевдонимы (people.aliases) совпадают с названием чата; подтверждение — один раз, в разделе Чаты.
const stem = (name) => { const w = String(name || '').trim().split(/\s+/)[0].toLowerCase().replace(/ё/g, 'е'); return w.length >= 4 ? w.slice(0, w.length >= 6 ? w.length - 2 : w.length - 1) : w; };
export const chatPeople = () => (db.settings().chatPeople && typeof db.settings().chatPeople === 'object') ? db.settings().chatPeople : {};
export const personForChat = (chatId) => { const id = chatPeople()[chatId]; return id ? db.get('people', id) || null : null; };
export function linkChatToPerson(chatId, personId) {
  const map = { ...chatPeople() };
  if (personId) map[chatId] = personId; else delete map[chatId];
  db.setSettings({ chatPeople: map });
  const chat = chatOf(chatId); const p = personId ? db.get('people', personId) : null;
  if (p && chat?.name && stem(chat.name) !== stem(p.name)) db.update('people', p.id, { aliases: [...new Set([...(p.aliases || []), chat.name])] });
  window.dispatchEvent(new Event('ultimate:tg'));
}
export function guessPerson(name) {
  const n = String(name || '').toLowerCase().replace(/ё/g, 'е'); if (!n) return null;
  const st = stem(n);
  return db.all('people').find(p => (p.aliases || []).some(a => String(a).toLowerCase().replace(/ё/g, 'е') === n))
    || db.all('people').find(p => stem(p.name) && (n.startsWith(stem(p.name)) || (st.length >= 3 && String(p.name).toLowerCase().replace(/ё/g, 'е').startsWith(st)))) || null;
}
// Чат по названию из ответа модели (модель видит названия чатов из транскрипта)
export function chatIdByName(name) { const n = String(name || '').toLowerCase().trim(); if (!n) return null; const list = cache ? chatList() : (lastSummary()?.chatIndex || []); return (list.find(c => c.name.toLowerCase() === n) || list.find(c => c.name.toLowerCase().includes(n) || n.includes(c.name.toLowerCase())))?.id || null; }
// Человек для строки разбора: по связке чата, иначе догадка по имени чата или собеседника
export function personForRow(x) { const cid = chatIdByName(x?.chat); const p = cid ? personForChat(cid) : null; return p || guessPerson(x?.who) || guessPerson(x?.chat) || null; }

// ---------- выборки ----------
const p = prefs;
export const chatList = () => Object.values(cache?.chats || {}).sort((a, b) => String(b.lastAt || '').localeCompare(String(a.lastAt || '')));
export const activeChats = () => { const ex = new Set(skipIds()); return chatList().filter(c => !ex.has(c.id)); };
export const chatName = (id) => cache?.chats?.[id]?.name || '?';
export const chatOf = (id) => cache?.chats?.[id] || (lastSummary()?.chatIndex || []).map(c => ({ ...c, kind: c.kind || 'user' })).find(c => c.id === id) || null;
// Ссылка в Telegram: личный чат — по id или @username; группа — на последнее сообщение (для супергрупп)
export function chatLink(chat, msgId = null) {
  if (!chat) return '';
  if (chat.kind === 'user') return chat.username ? `https://t.me/${chat.username}` : `tg://user?id=${String(chat.id).replace(/^-/, '')}`;
  const id = String(chat.id);
  if (id.startsWith('-100')) return `https://t.me/c/${id.slice(4)}${msgId ? `/${msgId}` : ''}`;
  return '';
}
const sinceIso = (hours) => new Date(Date.now() - hours * 3600 * 1000).toISOString();
export function messagesSince(hours, { includeExcluded = false } = {}) {
  const ex = new Set(includeExcluded ? [] : skipIds());
  const since = sinceIso(hours);
  return (cache?.messages || []).filter(m => m.date >= since && !ex.has(m.chat));
}
export const lastMessageAt = (chatId) => { const l = (cache?.messages || []).filter(m => m.chat === chatId); return l.length ? l[l.length - 1].date : null; };
export const messagesOf = (chatId, n = 60) => (cache?.messages || []).filter(m => m.chat === chatId).slice(-n);

// Кто ждёт ответа: личные чаты, где последнее сообщение не моё и ему больше minHours часов.
// Отмеченные «прочитано» (до нового сообщения) и «не важные» чаты не показываются; важные люди — первыми.
export function waitingForMe({ minHours = 2, maxDays = 7, includeDismissed = false } = {}) {
  if (!cache) return [];
  const pr = p();
  const ex = new Set(skipIds());
  const since = sinceIso(maxDays * 24);
  const lastByChat = new Map();
  for (const m of cache.messages) if (m.date >= since) lastByChat.set(m.chat, m);   // отсортированы по дате
  const out = [];
  for (const [chatId, m] of lastByChat) {
    const chat = cache.chats[chatId];
    if (!chat || chat.kind !== 'user' || ex.has(chatId) || m.me) continue;
    const priority = Number(pr.priority?.[chatId]) || 0;
    if (priority < 0) continue;
    if (!includeDismissed && (pr.dismissed?.[chatId] || 0) >= m.id) continue;
    const hours = (Date.now() - new Date(m.date).getTime()) / 3600000;
    if (hours < minHours) continue;
    const thread = cache.messages.filter(x => x.chat === chatId && x.date >= since).slice(-4);
    out.push({ chat, msg: m, hours, thread, priority });
  }
  return out.sort((a, b) => b.priority - a.priority || a.msg.date.localeCompare(b.msg.date));
}
export const importantWaiting = () => waitingForMe().filter(w => w.priority > 0);

// Затишье: важные люди, с которыми давно не было переписки (по дате последнего сообщения в диалоге).
export function quietContacts({ days = p().quietDays || 7 } = {}) {
  if (!cache) return [];
  const pr = p();
  const out = [];
  for (const id of vipIds()) {
    const chat = cache.chats[id]; if (!chat || chat.kind !== 'user') continue;
    const last = chat.lastAt ? new Date(chat.lastAt).getTime() : 0;
    const d = last ? (Date.now() - last) / 86400000 : 999;
    if (d >= days) out.push({ chat, days: Math.floor(d), lastAt: chat.lastAt || null });
  }
  return out.sort((a, b) => b.days - a.days);
}

// ---------- текст для модели ----------
const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const hm = (iso) => { const d = new Date(iso); return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const WD = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
const todayLine = () => { const d = new Date(); return `Сегодня ${today()} (${WD[d.getDay()]}).`; };
export function transcript({ hours = 24, maxChars = 12000, perChat = 40 } = {}) {
  const msgs = messagesSince(hours);
  const byChat = new Map();
  for (const m of msgs) (byChat.get(m.chat) || byChat.set(m.chat, []).get(m.chat)).push(m);
  const chats = [...byChat.entries()].sort((a, b) => priorityOf(b[0]) - priorityOf(a[0]) || b[1][b[1].length - 1].date.localeCompare(a[1][a[1].length - 1].date));
  let text = '', used = 0;
  for (const [id, list] of chats) {
    const chat = cache.chats[id];
    const vip = priorityOf(id) > 0;    // важные чаты — первыми, с бо́льшим хвостом, и в сводку попадают всегда
    const block = `## ${chat?.name || '?'} (${chat?.kind === 'group' ? 'группа' : 'личный чат'}${vip ? ', важный' : ''})\n` +
      list.slice(-(vip ? perChat * 2 : perChat)).map(m => `[${hm(m.date)}] ${m.me ? 'Я' : cut(m.from || 'Собеседник', 30)}: ${cut(m.text, 300)}`).join('\n') + '\n\n';
    if (text.length + block.length > maxChars) { if (!text || vip) { text += block.slice(0, Math.max(0, maxChars * (vip ? 1.3 : 1) - text.length)); used++; } if (!vip) break; else continue; }
    text += block; used++;
  }
  return { text, chats: used, messages: msgs.length };
}

export function analysisPrompt(text, { name = '' } = {}) {
  return `Ты — ассистент${name ? ` пользователя по имени ${name}` : ''}. ${todayLine()} Ниже — переписка пользователя в Telegram за последнее время (строки «Я:» — сообщения самого пользователя). Разбери её и верни СТРОГО JSON без пояснений, по схеме:
{
  "waiting": [{"chat": "название чата", "who": "кто ждёт", "ask": "что именно спрашивают или ждут, одной фразой"}],
  "my_promises": [{"chat": "чат", "text": "что я обещала сделать", "due": "срок словами или пусто", "due_date": "YYYY-MM-DD, если срок можно вычислить по дате сообщения и сегодняшней дате, иначе пусто"}],
  "their_promises": [{"chat": "чат", "who": "кто", "text": "что обещали мне", "due": "срок или пусто", "due_date": "YYYY-MM-DD или пусто"}],
  "requests": [{"chat": "чат", "who": "кто", "text": "просьба или задача для меня, которая ещё не сделана", "due_date": "YYYY-MM-DD или пусто"}],
  "feedback": [{"chat": "чат", "who": "кто", "kind": "рекомендация | замечание | похвала", "text": "что человек посоветовал, покритиковал или отметил во мне, моей работе или идее — близко к его словам, 1 фраза"}],
  "personal": [{"chat": "чат", "who": "кто", "fact": "личное обстоятельство человека: болеет, день рождения, переезд, усталость, важное событие", "suggest": "что сделать мне: например, «спросить, как здоровье», одной фразой"}],
  "summary": ["3–6 коротких пунктов: что важного произошло в чатах"]
}
Как различать:
- waiting — вопрос или сообщение КО МНЕ, на которое я ещё не ответила (после него нет моей реплики «Я:»).
- my_promises — то, что Я сама написала, что сделаю («пришлю», «сделаю», «посмотрю»).
- their_promises — то, что СОБЕСЕДНИК написал, что сделает он («отправлю тебе», «подготовлю»). Это не просьба ко мне и не waiting.
- requests — то, что просят сделать МЕНЯ («подготовь», «пришли», «можешь…»). Одну и ту же просьбу не дублируй в waiting.
- feedback — суждения ДРУГИХ людей обо мне, моей работе, идеях, проекте или команде (советы, критика, похвала, пожелания вроде «было бы здорово, если…»), например: «всё, что ты говорила, было невпопад» → замечание; «было бы топ, чтобы девочки побеждали» → рекомендация. Не задачи. Если таких нет — пустой список.
- personal — то, что человек сказал о себе и что стоит помнить: болеет, устал, день рождения, переезд, отпуск, радость или беда; например «вторую неделю болею» → fact «болеет вторую неделю», suggest «спросить, как здоровье». Не выдумывай.
- due_date: «завтра», «в пятницу», «к понедельнику», «до 15-го» переводи в дату, считая от даты сообщения; если срока нет — пусто.
Правила: только то, что есть в переписке, ничего не выдумывай; пустые списки оставляй пустыми; пиши по-русски, коротко.

Переписка:
${text}`;
}

// Черновик ответа на последнее сообщение в личном чате: короткий, в тоне самого пользователя (по его репликам).
export function draftPrompt(chatId, { name = '' } = {}) {
  const chat = cache?.chats?.[chatId]; if (!chat) return '';
  const list = messagesOf(chatId, 14);
  const mine = (cache?.messages || []).filter(m => m.me).slice(-12).map(m => cut(m.text, 120)).filter(Boolean);
  return `Ты помогаешь${name ? ` ${name}` : ' пользователю'} ответить в Telegram. ${todayLine()}
Ниже — переписка с «${chat.name}» (строки «Я:» — сообщения пользователя). Напиши ЧЕРНОВИК ответа на последние сообщения собеседника от лица пользователя: 1–3 коротких предложения, по делу, в том же тоне и стиле, что и реплики «Я:» (обращение на ты/вы, степень формальности, эмодзи — как у пользователя). Если собеседник задал вопрос, на который нужна информация, которой нет в переписке, оставь в скобках место для неё: «[когда]», «[сумма]». Верни только текст ответа, без кавычек и пояснений.
${mine.length ? `\nПримеры реплик пользователя в других чатах (для тона):\n${mine.map(t => `- ${t}`).join('\n')}\n` : ''}
Переписка:
${list.map(m => `[${hm(m.date)}] ${m.me ? 'Я' : cut(m.from || chat.name, 30)}: ${cut(m.text, 400)}`).join('\n')}`;
}

// Разбор одного личного чата: та же схема, что у общего разбора (waiting, обещания, просьбы, feedback, personal, summary),
// но по одной переписке целиком. Итог — в chatDigests 'chat_person_<id>' (синхронизируется) и в localStorage.
const PERSONS_KEY = 'ultimate_tg_persons';
export function personSummaries() {
  let all = {}; try { all = JSON.parse(localStorage.getItem(PERSONS_KEY) || 'null') || {}; } catch {}
  for (const d of db.where('chatDigests', x => x.kind === 'person')) all[d.chatId] = newer(all[d.chatId], { result: d.result, messages: d.messages, at: d.at, name: d.chatName });
  return all;
}
export function savePersonSummary(chatId, obj) {
  const rec = { ...obj, at: new Date().toISOString(), name: cache?.chats?.[chatId]?.name || chatOf(chatId)?.name || obj.name || '' };
  try { const all = JSON.parse(localStorage.getItem(PERSONS_KEY) || 'null') || {}; all[chatId] = rec; localStorage.setItem(PERSONS_KEY, JSON.stringify(all)); } catch {}
  if (syncOn()) db.upsert('chatDigests', { id: 'chat_person_' + chatId, kind: 'person', chatId, chatName: rec.name, result: rec.result, messages: rec.messages, at: rec.at });
}
export const personDigests = () => db.where('chatDigests', x => x.kind === 'person').sort((a, b) => String(b.at).localeCompare(String(a.at)));
export function personChatPrompt(chatId, text, { name = '' } = {}) {
  const chat = chatOf(chatId);
  return analysisPrompt(text, { name }).replace('Ниже — переписка пользователя в Telegram за последнее время', `Ниже — вся недавняя переписка пользователя с «${chat?.name || 'собеседником'}» в Telegram (один чат)`) + `\nОсобое внимание: feedback (всё, что «${chat?.name || 'собеседник'}» говорил обо мне, моей работе и идеях) и personal (что он рассказал о себе). Поле chat везде = «${chat?.name || ''}», who = «${chat?.name || ''}».`;
}

// Разбор одной группы: что решили, кто что взял, открытые вопросы, что касается меня.
export function groupTranscript(chatId, { maxChars = 11000, limit = 120 } = {}) {
  const list = messagesOf(chatId, limit);
  let text = '';
  for (const m of list.slice().reverse()) { const line = `[${hm(m.date)}] ${m.me ? 'Я' : cut(m.from || '?', 30)}: ${cut(m.text, 350)}\n`; if (text.length + line.length > maxChars) break; text = line + text; }
  return { text, messages: list.length };
}
export function groupPrompt(chatId, text, { name = '' } = {}) {
  const chat = cache?.chats?.[chatId];
  return `Ты — ассистент${name ? ` пользователя по имени ${name}` : ''}. ${todayLine()} Ниже — переписка рабочей группы «${chat?.name || ''}» в Telegram (строки «Я:» — сообщения пользователя). Разбери её и верни СТРОГО JSON без пояснений:
{
  "decisions": ["что решили или о чём договорились — по одному пункту"],
  "owners": [{"who": "кто", "what": "что взял на себя или ему поручили", "due": "срок словами или пусто", "due_date": "YYYY-MM-DD или пусто"}],
  "open": ["открытые вопросы, на которые никто не ответил"],
  "for_me": ["что касается пользователя: просьбы, упоминания, ожидания от него"],
  "summary": ["2–4 пункта: о чём была переписка"]
}
Правила: только то, что есть в переписке; пустые списки оставляй пустыми; пиши по-русски, коротко; имена — как в переписке.

Переписка:
${text}`;
}

// Поиск для помощника: по тексту и/или по имени чата или собеседника.
export function searchMessages({ query = '', chat = '', limit = 20, hours = 24 * 14 } = {}) {
  if (!cache) return [];
  const q = String(query || '').toLowerCase().trim(), c = String(chat || '').toLowerCase().trim();
  const since = sinceIso(hours);
  return cache.messages.filter(m => m.date >= since && (!c || chatName(m.chat).toLowerCase().includes(c) || String(m.from || '').toLowerCase().includes(c)) && (!q || String(m.text).toLowerCase().includes(q)))
    .slice(-limit).map(m => ({ chat: chatName(m.chat), from: m.me ? 'Я' : m.from, date: m.date, text: cut(m.text, 400) }));
}
export const fmtMsg = (m) => `[${hm(m.date)}] ${m.chat} · ${m.from}: ${m.text}`;
