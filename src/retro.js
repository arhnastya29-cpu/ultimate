// Ретро дня: чем день был полезен и что ещё можно сделать, чтобы он стал полезнее.
// Факты собираются из всех разделов приложения (задачи, проекты, заметки, разбор чатов, обучение, привычки,
// самочувствие, рефлексия), локальная модель раскладывает их по двум корзинам:
//   работа  — что сделано, что стало лучше, что улучшить;
//   личное  — что узнала, что разобрала, что сделала;
// плюс «что ещё можно сделать сегодня» (каждый пункт можно превратить в задачу одним нажатием).
// Итог хранится в коллекции retros (id retro_<дата>) и синхронизируется: на телефоне видно ретро, сделанное на Mac.
// Без модели показываются сами факты (collectDay) — это тоже полезная сводка дня.
import { db } from './db.js';
import { askPlain, aiReady } from './ai.js';
import * as tg from './tg.js';
import { today, addDays, fmtMinutes } from './ui.js';
import { isMine, personName, habitStatus, habitScheduled, checkinOn, sleepOn } from './model.js';

const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const dayOf = (iso) => String(iso || '').slice(0, 10);
// Граница суток для ретро: день «заканчивается» в DAY_END (по умолчанию 7:00), чтобы итоги, заполненные ночью,
// относились к прошедшему дню. settings.dayEndHour переопределяет час.
export const dayEndHour = () => { const h = Number(db.settings().dayEndHour); return Number.isFinite(h) && h >= 0 && h < 12 ? h : 7; };
export const retroDay = (now = new Date()) => (now.getHours() < dayEndHour() ? addDays(today(), -1) : today());
// Логический день метки времени: всё, что случилось до DAY_END, считается прошедшим днём.
const logicalDay = (iso) => {
  if (!iso) return '';
  const t = new Date(iso);
  if (isNaN(t)) return dayOf(iso);
  if (t.getHours() < dayEndHour()) t.setDate(t.getDate() - 1);
  return new Date(t.getTime() - t.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
const sameDay = (iso, d) => !!iso && (String(iso).length <= 10 ? dayOf(iso) === d : logicalDay(iso) === d);
const parseJson = (raw) => { const m = String(raw || '').match(/\{[\s\S]*\}/); if (!m) return null; try { return JSON.parse(m[0]); } catch { return null; } };
const arr = (x) => (Array.isArray(x) ? x.map(v => (typeof v === 'string' ? v : v?.text || v?.title || JSON.stringify(v))).map(v => cut(v, 200)).filter(Boolean) : []);
const emit = () => window.dispatchEvent(new Event('ultimate:retro'));

export const retroId = (d) => `retro_${d}`;
export const retroOn = (d = retroDay()) => db.get('retros', retroId(d)) || null;

let busy = false;
export const isBuilding = () => busy;

// ---------- факты дня ----------
// Возвращает { work: [{t, src}], personal: [{t, src}], context: [строки], counts: {...} } — t: факт, src: раздел.
export function collectDay(d = retroDay()) {
  const work = [], personal = [], context = [];
  const W = (t, src) => { if (t) work.push({ t: cut(t, 220), src }); };
  const P = (t, src) => { if (t) personal.push({ t: cut(t, 220), src }); };
  const s = db.settings();
  const projName = (id) => (id && db.get('projects', id)?.name) || '';

  // Задачи: сделанные сегодня — работа (если проект/человек/источник рабочий) или личное
  const tasks = db.all('tasks');
  const mine = tasks.filter(isMine);
  const done = mine.filter(t => t.done && sameDay(t.doneAt, d));
  const workTags = new Set(['работа', 'чаты', 'telegram', 'проект', 'ceo']);
  const isWorkTask = (t) => !!(t.projectId || t.personId || ['ceo', 'promise', 'project', 'meeting'].includes(t.source) || t.link?.kind === 'tg' || (t.tags || []).some(x => workTags.has(String(x).toLowerCase())));
  for (const t of done) {
    const extra = [t.projectId && projName(t.projectId), t.personId && personName(t.personId), t.priority === 1 && 'важная'].filter(Boolean).join(', ');
    (isWorkTask(t) ? W : P)(`сделано: ${t.title}${extra ? ` (${extra})` : ''}${t.result ? ` — ${cut(t.result, 80)}` : ''}`, 'задачи');
  }
  const open = mine.filter(t => !t.done && t.date === d);
  const overdue = mine.filter(t => !t.done && t.date && t.date < d);
  if (open.length) context.push(`НЕ СДЕЛАНО из плана на сегодня (${open.length}): ${open.slice(0, 8).map(t => cut(t.title, 60)).join('; ')}`);
  if (overdue.length) context.push(`НЕ СДЕЛАНО, просрочено: ${overdue.length} ${overdue.slice(0, 5).map(t => cut(t.title, 50)).join('; ')}`);
  const waiting = tasks.filter(t => !t.done && t.direction === 'theirs' && t.date && t.date <= d);
  if (waiting.length) context.push(`Жду от других: ${waiting.slice(0, 5).map(t => `${cut(t.title, 50)}${t.personId ? ` (${personName(t.personId)})` : ''}`).join('; ')}`);

  // Проекты: записи журнала за сегодня, изменения прогресса
  for (const p of db.all('projects')) {
    for (const e of p.log || []) if (e.date === d && e.text) W(`${p.name}: ${e.text}`, 'проекты');
    if (p.status === 'done' && sameDay(p.finishedAt, d)) W(`проект «${p.name}» завершён`, 'проекты');
  }

  // Заметки за сегодня: встречи, инсайты, идеи, записи из Telegram («Задачи»), голосовые
  const notes = db.all('notes').filter(n => (n.createdAt ? sameDay(n.createdAt, d) : n.date === d) && !n.tgDigest);
  for (const n of notes.slice(0, 25)) {
    const body = cut(n.aiReviewedAt ? n.body : (n.rawText || n.body), 160);
    const t = `${cut(n.title, 90)}${body && body !== cut(n.title, 90) ? ` — ${body}` : ''}`;
    if (n.type === 'meeting') W(`встреча${n.personId ? ` с ${personName(n.personId)}` : ''}: ${t}${n.next ? `; дальше: ${cut(n.next, 80)}` : ''}`, 'заметки');
    else if (n.tgPost) P(`запись в «Задачи»: ${t}`, 'заметки');
    else if (n.type === 'idea') (n.projectId ? W : P)(`идея: ${t}`, 'идеи');
    else if (n.type === 'insight' || n.sourceType === 'book' || n.sourceType === 'article' || n.sourceType === 'podcast' || n.sourceType === 'video' || n.sourceType === 'course') P(`узнала (${n.sourceTitle ? cut(n.sourceTitle, 40) : 'заметка'}): ${t}`, 'заметки');
    else if (n.personId || n.projectId) W(`заметка${n.projectId ? ` по «${projName(n.projectId)}»` : ''}: ${t}`, 'заметки');
    else P(`заметка: ${t}`, 'заметки');
  }

  // Разбор чатов (итоги без переписки): что обещала и что сделала видно по summary и feedback
  const sum = tg.lastSummary();
  if (sum && sum.date === d && sum.result) {
    const r = sum.result;
    for (const x of arr(r.summary).slice(0, 6)) W(`в чатах: ${x}`, 'чаты');
    for (const f of (Array.isArray(r.feedback) ? r.feedback : []).slice(0, 5)) W(`${f.who || 'коллега'} (${f.kind || 'замечание'}): ${cut(f.text, 160)}`, 'чаты');
    const prom = Array.isArray(r.my_promises) ? r.my_promises : [];
    if (prom.length) context.push(`НЕ СДЕЛАНО, мои обещания в чатах: ${prom.slice(0, 6).map(p => `${cut(p.text, 70)}${p.due ? ` (${p.due})` : ''}`).join('; ')}`);
    const req = Array.isArray(r.requests) ? r.requests : [];
    if (req.length) context.push(`НЕ СДЕЛАНО, просьбы ко мне в чатах: ${req.slice(0, 6).map(p => `${p.who ? p.who + ': ' : ''}${cut(p.text, 70)}`).join('; ')}`);
    const wait = Array.isArray(r.waiting) ? r.waiting : [];
    if (wait.length) context.push(`НЕ ОТВЕЧЕНО, ждут моего ответа: ${wait.slice(0, 6).map(w => `${w.who || w.chat}: ${cut(w.ask, 60)}`).join('; ')}`);
    const pers = Array.isArray(r.personal) ? r.personal : [];
    if (pers.length) context.push(`Личное у людей: ${pers.slice(0, 4).map(p => `${p.who}: ${cut(p.fact, 50)}${p.suggest ? ` → ${cut(p.suggest, 50)}` : ''}`).join('; ')}`);
  }
  const groups = tg.groupSummaries();
  for (const [, g] of Object.entries(groups)) {
    if (!g?.at || !sameDay(g.at, d)) continue;
    for (const x of arr(g.result?.decisions).slice(0, 3)) W(`${g.name || 'группа'}: решили — ${x}`, 'чаты');
    for (const x of arr(g.result?.for_me).slice(0, 3)) context.push(`${g.name || 'группа'}, касается меня: ${x}`);
  }
  // Моя активность в переписке (только на Mac, где есть сама переписка)
  const data = tg.tgData();
  if (data?.messages?.length) {
    const myToday = data.messages.filter(m => m.me && sameDay(m.date, d));
    const chats = new Set(myToday.map(m => m.chat));
    if (myToday.length) context.push(`Сегодня я написала ${myToday.length} сообщений в ${chats.size} чатах: ${[...chats].slice(0, 8).map(id => tg.chatName(id)).join(', ')}`);
  }

  // Обучение: сессии, темы для разбора, карточки, материалы, страницы базы знаний
  const sessions = db.all('studySessions').filter(x => x.date === d);
  const areaName = (id) => (id && db.get('learningAreas', id)?.name) || '';
  for (const x of sessions) P(`занималась ${fmtMinutes(x.minutes || 0)}${areaName(x.areaId) ? `: ${areaName(x.areaId)}` : ''}${x.itemId && db.get('learningItems', x.itemId) ? ` (${cut(db.get('learningItems', x.itemId).title, 50)})` : ''}${x.notes ? ` — ${cut(x.notes, 80)}` : ''}`, 'обучение');
  for (const t of db.all('learnTopics')) {
    if (!sameDay(t.updatedAt, d) && !sameDay(t.createdAt, d)) continue;
    if (t.status === 'done') P(`разобрала тему «${t.title}»${t.gist ? `: ${cut(t.gist, 120)}` : ''}`, 'обучение');
    else if (t.status === 'saved' && sameDay(t.updatedAt, d)) P(`сохранила тему «${t.title}» в базу знаний`, 'обучение');
  }
  const newTopics = db.all('learnTopics').filter(t => t.status === 'new');
  if (newTopics.length) context.push(`НЕ РАЗОБРАНО: в «Обучении» ждут ${newTopics.length} ${newTopics.length === 1 ? 'тема' : newTopics.length < 5 ? 'темы' : 'тем'} для разбора (названия не называть)`);
  const cards = db.all('flashcards').filter(c => sameDay(c.updatedAt, d) && c.reps > 0);
  if (cards.length) P(`повторила ${cards.length} карточек`, 'обучение');
  const dueCards = db.all('flashcards').filter(c => !c.due || c.due <= d).length;
  if (dueCards) context.push(`НЕ СДЕЛАНО, карточек ждёт повторения: ${dueCards}`);
  for (const i of db.all('learningItems')) {
    if (i.status === 'done' && sameDay(i.updatedAt, d)) P(`дочитала/прошла «${i.title}»`, 'обучение');
    else if (i.status === 'active' && sameDay(i.updatedAt, d) && i.progress) P(`продвинулась в «${i.title}» (${i.progress}%)`, 'обучение');
  }
  const actItems = db.all('learningItems').filter(i => i.status === 'active').slice(0, 3);
  if (actItems.length) context.push(`НЕ ЗАВЕРШЕНО, материалы в работе: ${actItems.map(i => `${cut(i.title, 50)} ${i.progress || 0}%`).join('; ')}`);
  for (const p of db.all('kbPages')) if (sameDay(p.createdAt, d) && p.kind !== 'research') P(`страница в базе знаний: «${cut(p.title, 80)}»`, 'база знаний');

  // Привычки, тело, самочувствие
  const habits = db.all('habits').filter(h => !h.archived && habitScheduled(h, d));
  if (habits.length) {
    const hlogs = db.all('habitLogs').filter(l => l.date === d);
    const doneH = habits.filter(h => habitStatus(h, d, hlogs).done);
    if (doneH.length) P(`привычки: ${doneH.map(h => h.name).join(', ')} (${doneH.length}/${habits.length})`, 'привычки');
    const missed = habits.filter(h => !doneH.includes(h));
    if (missed.length) context.push(`НЕ СДЕЛАНО, привычки не закрыты: ${missed.map(h => h.name).join(', ')}`);
  }
  for (const w of db.all('workouts').filter(w => w.date === d)) P(`тренировка: ${w.title || w.type}${w.durationMin ? `, ${fmtMinutes(w.durationMin)}` : ''}`, 'тренировки');
  const sl = sleepOn(d); if (sl?.hours) context.push(`Сон: ${sl.hours} ч${sl.quality ? `, качество ${sl.quality}/5` : ''}`);
  const ci = checkinOn(d); if (ci && (ci.mood || ci.energy)) context.push(`Самочувствие: ${[ci.mood && `настроение ${ci.mood}/5`, ci.energy && `энергия ${ci.energy}/5`, ci.stress && `стресс ${ci.stress}/5`].filter(Boolean).join(', ')}${ci.notes ? ` — ${cut(ci.notes, 80)}` : ''}`);
  const whoop = db.all('whoopDays').find(x => x.date === d); if (whoop?.recovery != null) context.push(`WHOOP: восстановление ${Math.round(whoop.recovery)}%${whoop.strain != null ? `, нагрузка ${Number(whoop.strain).toFixed(1)}` : ''}`);
  const j = db.all('journal').find(x => x.date === d);
  if (j) { if (j.highlight) P(`главное за день (рефлексия): ${cut(j.highlight, 150)}`, 'рефлексия'); if (j.wentWell) P(`что получилось: ${cut(j.wentWell, 150)}`, 'рефлексия'); if (j.lessons) P(`урок дня: ${cut(j.lessons, 150)}`, 'рефлексия'); if (j.improve) context.push(`Сама хочу улучшить: ${cut(j.improve, 150)}`); }

  // Для подсказок модели: цели и правила из закреплённой сводки «Задачи» (кратко)
  const goals = db.all('goals').filter(g => g.status === 'active').slice(0, 4);
  if (goals.length) context.push(`Активные цели: ${goals.map(g => cut(g.title, 50)).join('; ')}`);
  const digest = db.all('notes').find(n => n.tgDigest);
  if (digest?.body) { const m = String(digest.body).match(/\*\*Главное правило[^\n]*\*\*\n([\s\S]*?)\n\n/); if (m) context.push(`Моё главное правило (из «Задачи»): ${cut(m[1].replace(/^- /gm, ''), 400)}`); }
  if (s.visionStatement) context.push(`Видение: ${cut(s.visionStatement, 200)}`);

  return { work, personal, context, counts: { done: done.length, open: open.length, notes: notes.length, study: sessions.reduce((a, x) => a + (x.minutes || 0), 0) } };
}

// ---------- разбор моделью ----------
function prompt(d, facts, name) {
  const list = (xs) => (xs.length ? xs.map(x => `- [${x.src}] ${x.t}`).join('\n') : '- (пусто)');
  return `Ты — личный ассистент${name ? ` пользователя по имени ${name}` : ''} (она). Сегодня ${d}. Ниже — факты её дня из приложения: что сделано, что записано, что разобрано в чатах и в обучении, плюс контекст (несделанное, обещания, цели). Составь честное и уважительное ретро дня. Верни СТРОГО JSON без пояснений:
{
  "work": {
    "done": ["что сделано по работе — конкретно, по одному пункту, 3–7 шт."],
    "better": ["что стало лучше благодаря сегодняшним действиям: процесс, отношения, ясность — 1–4 шт."],
    "improve": ["что улучшить в работе: где недотянула, что отложила, что можно было сделать на 101% — 1–4 шт., по делу, без морали"]
  },
  "personal": {
    "learned": ["что узнала: из обучения, книг, заметок, сводки — 1–5 шт."],
    "sorted": ["что разобрала: темы, мысли, записи, отношения — 1–4 шт."],
    "did": ["что сделала для себя: привычки, тело, сон, отдых, личные дела — 1–4 шт."]
  },
  "more": [{"text": "что ещё можно сделать сегодня, чтобы день стал полезнее: конкретное действие на 5–30 минут", "why": "зачем, 1 фраза"}],
  "verdict": "одна-две фразы: чем день был полезен, ровно и по-взрослому, без восторгов и без упрёков",
  "score": 7
}
Правила:
- Только то, что есть в ФАКТАХ ниже. Ничего не выдумывай, не бери примеры из этой инструкции, не называй проекты и людей, которых нет в фактах. Если в корзине ничего нет — пустой список.
- КОНТЕКСТ — это НЕ достижения: там несделанное, ожидания, состояние. Из него берутся только «improve» и «more». Темы, карточки и материалы из контекста ещё не разобраны — в «sorted» и «learned» их не писать.
- Пиши безлично и коротко (до 15 слов на пункт): «Закрыты две задачи по сайту», «Договорились с Максимом о звонке».
- «more» — 2–4 конкретных действия на сегодня, опирайся на несделанное, обещания, ждущие ответа чаты, карточки и темы из контекста.
- score — целое 1–10: польза дня, не настроение. Пиши по-русски.

РАБОТА (факты):
${list(facts.work)}

ЛИЧНОЕ (факты):
${list(facts.personal)}

КОНТЕКСТ (не достижения — несделанное, ожидания, состояние):
${facts.context.length ? facts.context.map(x => `- ${x}`).join('\n') : '- (пусто)'}`;
}

function normalize(r) {
  const g = (o, k) => arr(o?.[k]).slice(0, 8);
  return {
    work: { done: g(r.work, 'done'), better: g(r.work, 'better'), improve: g(r.work, 'improve') },
    personal: { learned: g(r.personal, 'learned'), sorted: g(r.personal, 'sorted'), did: g(r.personal, 'did') },
    more: (Array.isArray(r.more) ? r.more : []).map(m => (typeof m === 'string' ? { text: m, why: '' } : { text: cut(m?.text || m?.title || '', 160), why: cut(m?.why || '', 120) })).filter(m => m.text).slice(0, 5),
    verdict: cut(r.verdict || '', 300),
    score: Math.max(1, Math.min(10, Math.round(Number(r.score) || 0))) || null,
  };
}

// Собрать ретро за день: факты → модель → запись retros (синхронизируется). Возвращает запись.
export async function buildRetro(d = retroDay(), { signal } = {}) {
  if (busy) return null;
  if (!aiReady()) throw new Error('Помощник не подключён: ретро собирает локальная модель на Mac');
  const facts = collectDay(d);
  if (!facts.work.length && !facts.personal.length) throw new Error('Пока нет фактов за день: закройте задачу, сделайте заметку или разберите чаты — тогда будет что подытожить');
  busy = true; emit();
  try {
    const raw = await askPlain(prompt(d, facts, db.settings().name || ''), { json: true, maxTokens: 1800, signal });
    const r = parseJson(raw);
    if (!r) throw new Error('Модель ответила не по форме. Попробуйте ещё раз.');
    const cur = retroOn(d);
    const rec = { ...(cur || {}), id: retroId(d), date: d, result: normalize(r), facts: { work: facts.work.length, personal: facts.personal.length, ...facts.counts }, at: new Date().toISOString() };
    db.upsert('retros', rec);
    return rec;
  } finally { busy = false; emit(); }
}

// Ретро устарело, если после него появились новые факты (сделанные задачи, заметки, разбор чатов)
export function isStale(d = retroDay()) {
  const r = retroOn(d); if (!r) return true;
  const f = collectDay(d);
  return (f.work.length + f.personal.length) !== ((r.facts?.work || 0) + (r.facts?.personal || 0));
}

// Вечером на Mac: собрать ретро само, если его ещё нет или оно устарело (не чаще раза в 2 часа).
let autoTimer = null;
export async function autoRetro() {
  const s = db.settings();
  if (s.retroAuto === false || busy || !aiReady()) return null;
  const d = retroDay(); const hour = new Date().getHours();
  if (hour >= dayEndHour() && hour < Number(s.eveningFrom ?? 18)) return null;   // ночь до dayEndHour — ещё «вечер» прошлого дня
  const r = retroOn(d);
  if (r && (!isStale(d) || Date.now() - new Date(r.at).getTime() < 2 * 3600 * 1000)) return null;
  try { return await buildRetro(d); } catch (e) { console.warn('autoRetro', e); return null; }
}
export function scheduleRetro() {
  if (autoTimer) return;
  autoTimer = setInterval(autoRetro, 15 * 60 * 1000);
  setTimeout(autoRetro, 90 * 1000);
}
