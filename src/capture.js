// Глобальная кнопка «+»: одно окно для любой записи. Сначала текст, потом тип и детали.
// Тип угадывается по тексту (время → событие, сумма → расход, «выпила 500» → активность),
// контекст — по открытому разделу (Shadow → задача от CEO, карточка человека → с этим человеком,
// проект → в проект). Сохраняет в общие модели (model.js), так что запись сразу видна везде.
import { db } from './db.js';
import { esc, icon, el, toast, today, addDays, fmtDate } from './ui.js';
import { addTask, addNote, addTransaction, addWater, addSteps, setSleepHours, ceoPerson, NOTE_TYPES } from './model.js';
import { aiReady as aiReadyNow } from './ai.js';

const TYPES = [
  ['task', 'Задача', 'check'],
  ['event', 'Событие', 'calendar'],
  ['note', 'Заметка', 'pen'],
  ['voice', 'Голос + разбор', 'play'],
  ['money', 'Расход', 'wallet'],
  ['promise', 'Обещание', 'users'],
  ['activity', 'Активность', 'activity'],
];
// Подсказки «куда попадёт» и плейсхолдеры по типу (дизайн-пакет: окно «Записать»)
const TYPE_HINT = { voice: ['Надиктуйте или напишите всё подряд: мысли, договорённости, что сделать', 'Сохранится в Заметках; модель сделает итог и вытащит задачи, как в «Записи»'], task: ['Что сделать? «!» — важная, «завтра», «в пятницу»', 'Попадёт в План и в «Фокус дня»'], event: ['Встреча завтра в 15:00', 'Появится в Плане'], note: ['Мысль, идея, цитата', 'Сохранится в Заметках'], money: ['450 кофе', 'Добавится в Финансы'], promise: ['Сергею: прислать отчёт в пятницу', 'Попадёт в Люди и Shadow'], activity: ['Выпила 500 мл, пробежка 30 мин', 'Запишется в Здоровье'] };
const WD = { пн: 0, вт: 1, ср: 2, чт: 3, пт: 4, сб: 5, вс: 6, понедельник: 0, вторник: 1, среда: 2, среду: 2, четверг: 3, пятница: 4, пятницу: 4, суббота: 5, субботу: 5, воскресенье: 6 };
const RU_MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
let open = false;

// ---------- разбор текста ----------
function parseDate(text, base = today()) {
  let t = text, date = null;
  const rep = (re, d) => { if (re.test(t)) { date = d; t = t.replace(re, ' '); } };
  rep(/(^|\s)послезавтра(?=\s|$)/i, addDays(base, 2));
  if (!date) rep(/(^|\s)завтра(?=\s|$)/i, addDays(base, 1));
  if (!date) rep(/(^|\s)сегодня(?=\s|$)/i, base);
  if (!date) {
    const m = t.match(/(^|\s)(?:в|во)\s+(пн|вт|ср|чт|пт|сб|вс|понедельник|вторник|среду|четверг|пятницу|субботу|воскресенье)(?=\s|$)/i);
    if (m) { const want = WD[m[2].toLowerCase()]; const cur = (new Date(base + 'T00:00').getDay() + 6) % 7; let diff = (want - cur + 7) % 7; if (diff === 0) diff = 7; date = addDays(base, diff); t = t.replace(m[0], ' '); }
  }
  if (!date) {
    const m = t.match(/(^|\s)(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?(?=\s|$)/);
    if (m) { const y = m[4] ? (m[4].length === 2 ? '20' + m[4] : m[4]) : base.slice(0, 4); date = `${y}-${m[3].padStart(2, '0')}-${m[2].padStart(2, '0')}`; t = t.replace(m[0], ' '); }
  }
  if (!date) {
    const m = t.match(/(^|\s)(\d{1,2})\s+(янв|фев|мар|апр|мая|май|июн|июл|авг|сен|окт|ноя|дек)[а-я]*(?=\s|$)/i);
    if (m) { const mi = RU_MONTHS.indexOf(m[3].toLowerCase().slice(0, 3).replace('май', 'мая')); if (mi >= 0) { date = `${base.slice(0, 4)}-${String(mi + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`; t = t.replace(m[0], ' '); } }
  }
  return { text: t.replace(/\s{2,}/g, ' ').trim(), date };
}
function parseTime(text) {
  const m = text.match(/(^|\s)(?:в\s+)?(\d{1,2})[:.](\d{2})(?=\s|$)/);
  if (!m) return { text, time: '' };
  const hh = Number(m[2]), mm = Number(m[3]);
  if (hh > 23 || mm > 59) return { text, time: '' };
  return { text: text.replace(m[0], ' ').replace(/\s{2,}/g, ' ').trim(), time: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}` };
}
function parseMoney(text) {
  const m = text.match(/(^|\s)([+-]?)(\d[\d\s]*(?:[.,]\d+)?)\s*(₽|руб\.?|р\.?|\$|€|usd|eur)?(?=\s|$)/i);
  if (!m) return null;
  const amount = Number(m[3].replace(/\s/g, '').replace(',', '.'));
  if (!amount) return null;
  const income = m[2] === '+' || /доход|зарплат|получил|пришл|премия|вернул/i.test(text);
  return { amount, income, rest: text.replace(m[0], ' ').replace(/\s{2,}/g, ' ').trim() };
}
function guessType(text) {
  const s = text.toLowerCase();
  if (/(^|\s)(выпил|вода|воды|шаг|тренир|бег|пробеж|йога|зал|спал|сон\s|занимал|урок|занятие)/.test(s)) return 'activity';
  if (/(^|\s)(потратил|купил|оплатил|расход|доход|зарплат|руб|₽)/.test(s) || /\d+\s*(₽|руб)/.test(s)) return 'money';
  if (/\d{1,2}[:.]\d{2}/.test(s) || /(^|\s)(встреча|созвон|звонок|планёрка|планерка|презентац|собес)/.test(s)) return 'event';
  if (/(^|\s)(идея|заметка|мысль|запомнить|инсайт|совет|рекомендац)/.test(s)) return 'note';
  return 'task';
}
function guessActivity(text) {
  const s = text.toLowerCase();
  if (/выпил|вода|воды|мл|литр/.test(s)) return 'water';
  if (/шаг/.test(s)) return 'steps';
  if (/спал|сон/.test(s)) return 'sleep';
  if (/занимал|урок|занятие|учил|английск|курс/.test(s)) return 'study';
  return 'workout';
}
const firstNumber = (text) => { const m = text.match(/(\d+(?:[.,]\d+)?)/); return m ? Number(m[1].replace(',', '.')) : null; };

// ---------- разбор надиктованной (или набранной) фразы ----------
// «Напомни мне рассказать Сергею про новый мод» → задача на сегодня «Рассказать Сергею про новый мод», человек Сергей.
// Понимает вводные слова (напомни, запиши, идея, встреча…), даты словами (завтра, в пятницу, через 3 дня, в 15 часов),
// важность («важно», «срочно»), людей и проекты по именам из базы.
const NUM_WORDS = { один: 1, одну: 1, два: 2, две: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10, одиннадцать: 11, двенадцать: 12 };
const stem = (name) => { const w = String(name || '').trim().split(/\s+/)[0].toLowerCase().replace(/ё/g, 'е'); return w.length >= 4 ? w.slice(0, w.length >= 6 ? w.length - 2 : w.length - 1) : w; };
const cap = (s) => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
export function parseSpoken(raw, base = today()) {
  let t = String(raw || '').replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '');
  const low = () => t.toLowerCase().replace(/ё/g, 'е');
  let type = null, noteType = 'note', intent = false;
  const intents = [
    [/^(?:пожалуйста,?\s*)?(?:напомни(?:те)?(?:\s+мне)?|напоминание|не\s+забыть|надо\s+не\s+забыть|нужно\s+не\s+забыть|задача|добавь\s+задачу|запиши\s+задачу|поставь\s+задачу|сделать|надо|нужно)\s*[:,]?\s*/i, 'task'],
    [/^(?:идея|идею)\s*[:,]?\s*/i, 'idea'],
    [/^(?:запиши\s+мысль|мысль|инсайт)\s*[:,]?\s*/i, 'insight'],
    [/^(?:запиши|запомни|заметка|заметку|запиши\s+заметку|на\s+заметку)\s*[:,]?\s*/i, 'note'],
    [/^(?:добавь\s+встречу|поставь\s+встречу|событие)\s*[:,]?\s*/i, 'event'],
    [/^(?:встреча|созвон|звонок|планёрка|планерка)(?=\s|$)/i, 'event', true],   // слово остаётся в названии
  ];
  for (const [re, ty, keep] of intents) { if (re.test(t)) { if (!keep) t = t.replace(re, ''); intent = true; if (ty === 'idea' || ty === 'insight') { type = 'note'; noteType = ty; } else type = ty; break; } }
  t = t.replace(/^(?:что\s+)?(?:мне\s+)?(?:надо|нужно)\s+/i, '');
  // важность
  let priority = 2;
  if (/(^|\s)(важно|срочно|важная|срочная|обязательно)(?=[\s,:]|$)/i.test(t)) { priority = 1; t = t.replace(/(^|\s)(важно|срочно|важная|срочная|обязательно)[\s,:]*/gi, ' ').trim(); }
  // даты словами
  let date = null, time = '';
  const rep = (re, fn) => { const m = low().match(re); if (m) { const r = fn(m); if (r !== undefined) date = r; t = t.replace(new RegExp(m[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), ' '); } };
  rep(/(?:^|\s)через\s+(\d+|[а-я]+)\s+(день|дня|дней)(?=\s|$)/, (m) => addDays(base, Number(m[1]) || NUM_WORDS[m[1]] || 1));
  if (!date) rep(/(?:^|\s)через\s+(?:(\d+|[а-я]+)\s+)?(неделю|недели|недель)(?=\s|$)/, (m) => addDays(base, 7 * (Number(m[1]) || NUM_WORDS[m[1]] || 1)));
  if (!date) rep(/(?:^|\s)на\s+следующей\s+неделе(?=\s|$)/, () => { const d = new Date(base + 'T00:00'); const diff = (8 - d.getDay()) % 7 || 7; return addDays(base, diff); });
  if (!date) rep(/(?:^|\s)на\s+выходных(?=\s|$)/, () => { const d = new Date(base + 'T00:00'); const diff = (6 - d.getDay() + 7) % 7 || 7; return addDays(base, diff); });
  if (!date) rep(/(?:^|\s)(?:в\s+)?(?:этот\s+|эту\s+|следующ(?:ий|ую|ее)\s+)?(понедельник|вторник|среду|среда|четверг|пятницу|пятница|субботу|суббота|воскресенье)(?=\s|$)/, (m) => { const want = WD[m[1]]; const cur = (new Date(base + 'T00:00').getDay() + 6) % 7; let diff = (want - cur + 7) % 7; if (diff === 0) diff = 7; return addDays(base, diff); });
  const pd = parseDate(t, base); t = pd.text; if (pd.date) date = pd.date;
  // время словами: «в 15 часов», «в 3 часа дня», «в 10:30», «в половине третьего» не разбираем
  const tm = low().match(/(?:^|\s)в\s+(\d{1,2}|[а-я]+)\s*(?:час(?:а|ов)?)?\s*(утра|дня|вечера|ночи)?(?=\s|$)/);
  if (tm && (/час/.test(tm[0]) || tm[2])) { let h = Number(tm[1]) || NUM_WORDS[tm[1]]; if (h != null && h >= 0 && h <= 23) { if (tm[2] === 'вечера' && h < 12) h += 12; if (tm[2] === 'дня' && h < 11) h += 12; if (tm[2] === 'ночи' && h === 12) h = 0; time = `${String(h).padStart(2, '0')}:00`; t = t.replace(new RegExp(tm[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), ' '); } }
  if (!time) { const pt = parseTime(t); t = pt.text; time = pt.time; }
  t = t.replace(/\s+(утром|днем|днём|вечером)(?=\s|$)/i, '').replace(/\s{2,}/g, ' ').replace(/^[,:\-\s]+|[,\s]+$/g, '').trim();
  // люди и проекты по именам из базы: «Сергею», «с Сергеем», «Сергея»
  const words = low().split(/[\s,]+/);
  let personId = null, projectId = null;
  for (const p of db.all('people')) { const st = stem(p.name); if (st.length >= 3 && words.some(w => w.startsWith(st) && w.length <= st.length + 3)) { personId = p.id; break; } }
  for (const pr of db.all('projects').filter(x => x.status !== 'done')) { const st = stem(pr.name); if (st.length >= 4 && words.some(w => w.startsWith(st) && w.length <= st.length + 3)) { projectId = pr.id; break; } }
  if (!type) type = time ? 'event' : guessType(t || raw);
  if (type === 'task' && intent && !date && !time) date = base;      // «напомни…» без даты — на сегодня; просто текст — в инбокс
  return { type, noteType, title: cap(t), date, time, priority, personId, projectId, intent };
}

// ---------- контекст раздела ----------
function contextOf({ pageId, params }) {
  const ctx = { personId: null, projectId: null, date: null, type: null, source: 'manual', noteType: 'note' };
  if (pageId === 'shadow') { const c = ceoPerson(); if (c) { ctx.personId = c.id; ctx.source = 'ceo'; } }
  if (pageId === 'people' && params?.id && db.get('people', params.id)) ctx.personId = params.id;
  if (pageId === 'projects' && params?.id && db.get('projects', params.id)) { ctx.projectId = params.id; ctx.source = 'project'; }
  if (pageId === 'plan' && params?.date) ctx.date = params.date;
  if (pageId === 'finance') ctx.type = 'money';
  if (pageId === 'notes' || pageId === 'kb') ctx.type = 'note';
  if (pageId === 'journal') { ctx.type = 'note'; ctx.noteType = 'insight'; }
  if (['habits', 'workouts', 'nutrition', 'sleep', 'health'].includes(pageId)) ctx.type = 'activity';
  return ctx;
}

// ---------- окно ----------
export function openCapture({ pageId = 'today', params = {}, type = null, text = '' } = {}) {
  if (open) return; open = true;
  const ctx = contextOf({ pageId, params });
  let curType = type || ctx.type || null;      // null = угадывать по тексту
  let details = false;
  const people = db.all('people').map(p => [p.id, p.name]);
  const projects = db.all('projects').filter(p => p.status !== 'done').map(p => [p.id, p.name]);
  const person = ctx.personId ? db.get('people', ctx.personId) : null;
  const project = ctx.projectId ? db.get('projects', ctx.projectId) : null;

  const wrap = el(`<div class="cap-backdrop" role="dialog" aria-modal="true" aria-label="Записать">
    <div class="cap">
      <div class="cap-handle" aria-hidden="true"></div>
      <div class="cap-head"><b>Записать</b>${person || project ? `<span class="tag">${esc(person ? person.name : project.name)}</span>` : ''}<button type="button" class="icon-btn sm" data-close aria-label="Закрыть">${icon('x')}</button></div>
      <div class="cap-row">
        <textarea class="cap-input" data-no-mic rows="2" placeholder="Что записать? Например: «Напомни рассказать Сергею про новый мод», «Созвон 15:30», «Кофе 350 ₽»" aria-label="Текст записи"></textarea>
        <button type="button" class="cap-mic" data-mic aria-label="Надиктовать" title="Надиктовать: скажите, что записать"><span class="cap-mic-ico"></span></button>
      </div>
      <div class="cap-voice tiny muted" data-voice hidden></div>
      <div class="cap-result" data-result hidden></div>
      <div class="cap-types" role="radiogroup" aria-label="Тип записи"></div>
      <div class="cap-details" hidden></div>
      <div class="cap-foot">
        <button type="button" class="link" data-details>${icon('sliders')} Подробнее</button>
        <button type="button" class="link" data-record title="Записать разговор целиком: расшифровка и задачи с компьютера">${icon('play')} Разговор</button>
        <span class="cap-hint tiny faint"></span>
        <button type="button" class="btn" data-save>${icon('check')} Сохранить</button>
      </div>
    </div></div>`);
  const input = wrap.querySelector('.cap-input'), typesEl = wrap.querySelector('.cap-types'), detEl = wrap.querySelector('.cap-details'), hint = wrap.querySelector('.cap-hint');
  input.value = text;

  const effType = () => curType || parseSpoken(input.value).type;
  const drawTypes = () => {
    const t = effType();
    typesEl.innerHTML = TYPES.map(([v, l, ic]) => `<button type="button" role="radio" aria-checked="${v === t}" class="chip ${v === t ? 'active' : ''}" data-type="${v}">${icon(ic)} ${l}</button>`).join('');
    drawHint();
  };
  const drawHint = () => {
    const t = effType(); const v = input.value.trim();
    input.placeholder = (TYPE_HINT[t] || TYPE_HINT.task)[0];
    if (!v) { hint.textContent = curType ? (TYPE_HINT[t] || [])[1] || '' : 'тип подбирается по тексту'; return; }
    const sp = parseSpoken(v);
    if (t === 'task' || t === 'promise') { const who = person || (sp.personId ? db.get('people', sp.personId) : null); const proj = project || (sp.projectId ? db.get('projects', sp.projectId) : null); hint.textContent = [sp.date ? fmtDate(sp.date) : (ctx.date ? fmtDate(ctx.date) : 'инбокс'), sp.time, sp.priority === 1 ? 'важная' : '', who ? who.name : '', proj ? proj.name : ''].filter(Boolean).join(' · '); }
    else if (t === 'event') { hint.textContent = `${sp.date ? fmtDate(sp.date) : 'сегодня'}${sp.time ? ' · ' + sp.time : ' · без времени'}`; }
    else if (t === 'money') { const m = parseMoney(v); hint.textContent = m ? `${m.income ? 'доход' : 'расход'} ${m.amount} ${db.settings().currency || '₽'}` : 'укажите сумму'; }
    else if (t === 'activity') { const a = guessActivity(v); const n = firstNumber(v); hint.textContent = { water: `вода ${n || 250} мл`, steps: `шаги ${n || 0}`, sleep: `сон ${n || 8} ч`, study: `занятие ${n || 30} мин`, workout: `тренировка ${n || 45} мин` }[a]; }
    else if (t === 'voice') hint.textContent = TYPE_HINT.voice[1];
    else hint.textContent = NOTE_TYPES[detEl.querySelector('[name=noteType]')?.value || ctx.noteType] || 'заметка';
  };
  const sel = (name, label, options, value) => `<label class="field"><span>${esc(label)}</span><select name="${name}">${options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value ?? '') ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
  const inp = (name, label, type = 'text', value = '', extra = '') => `<label class="field"><span>${esc(label)}</span><input type="${type}" name="${name}" value="${esc(value)}" ${extra}></label>`;
  const drawDetails = () => {
    const t = effType();
    let h = '';
    if (t === 'task' || t === 'promise') h = `<div class="form-row">${inp('date', 'Дата', 'date', ctx.date || '')}${inp('time', 'Время', 'time')}${sel('priority', 'Приоритет', [[1, 'Важная'], [2, 'Обычная'], [3, 'Низкая']], 2)}</div>
      <div class="form-row">${sel('personId', 'Человек', [['', '—'], ...people], ctx.personId || '')}${sel('projectId', 'Проект', [['', '—'], ...projects], ctx.projectId || '')}${sel('direction', 'Кто делает', [['mine', 'Я'], ['theirs', 'Другой человек (жду)']], 'mine')}</div>
      <label class="row" style="gap:8px"><input type="checkbox" name="timeless"> Бессрочно, без срока</label>`;
    else if (t === 'event') h = `<div class="form-row">${inp('date', 'Дата', 'date', ctx.date || today())}${inp('time', 'Начало', 'time')}${inp('endTime', 'Конец', 'time')}</div>
      <div class="form-row">${sel('kind', 'Тип', [['meeting', 'Встреча'], ['work', 'Работа'], ['personal', 'Личное'], ['health', 'Здоровье'], ['other', 'Другое']], 'meeting')}${sel('personId', 'С кем', [['', '—'], ...people], ctx.personId || '')}${sel('repeat', 'Повтор', [['none', 'Нет'], ['daily', 'Каждый день'], ['weekdays', 'По будням'], ['weekly', 'Каждую неделю'], ['monthly', 'Каждый месяц']], 'none')}</div>
      ${inp('place', 'Где / ссылка')}`;
    else if (t === 'note') h = `<div class="form-row">${sel('noteType', 'Тип', [['note', 'Заметка'], ['idea', 'Идея'], ['recommendation', 'Рекомендация'], ['meeting', 'Итог встречи'], ['insight', 'Инсайт']], ctx.noteType)}${inp('date', 'Дата', 'date', today())}</div>
      <div class="form-row">${sel('personId', 'Человек', [['', '—'], ...people], ctx.personId || '')}${sel('projectId', 'Проект', [['', '—'], ...projects], ctx.projectId || '')}</div>
      ${inp('tags', 'Теги', 'text', '', 'placeholder="через запятую"')}
      <label class="row" style="gap:8px"><input type="checkbox" name="quote"> Показывать как цитату (при включённых посланиях)</label>`;
    else if (t === 'money') h = `<div class="form-row">${sel('mtype', 'Что это', [['expense', 'Расход'], ['income', 'Доход']], 'expense')}${inp('amount', 'Сумма', 'number', '', 'inputmode="decimal"')}${inp('date', 'Дата', 'date', today())}</div>${inp('category', 'Категория', 'text', '', 'placeholder="Еда, транспорт, подписки…"')}`;
    else if (t === 'activity') h = `<div class="form-row">${sel('akind', 'Что записать', [['water', 'Вода, мл'], ['workout', 'Тренировка, мин'], ['study', 'Занятие, мин'], ['sleep', 'Сон, часов'], ['steps', 'Шаги']], guessActivity(input.value))}${inp('amount', 'Сколько', 'number', '', 'inputmode="decimal"')}${inp('date', 'Дата', 'date', today())}</div>`;
    detEl.innerHTML = h;
    detEl.hidden = !details;
    wrap.querySelector('[data-details]').classList.toggle('active', details);
  };
  const val = (name) => { const e = detEl.querySelector(`[name="${name}"]`); if (!e) return undefined; return e.type === 'checkbox' ? e.checked : e.value; };
  const pick = (name, fallback) => { const v = details ? val(name) : undefined; return v === undefined || v === '' ? fallback : v; };

  // Сохраняет запись. Возвращает { label, undo } или null. keepOpen — не закрывать окно (после диктовки).
  const save = ({ keepOpen = false } = {}) => {
    const raw = input.value.trim();
    const t = effType();
    if (!raw && t !== 'activity') { input.focus(); return null; }
    const sp = parseSpoken(raw);      // вводные слова, даты словами, важность, люди и проекты
    let result = null;
    if (t === 'task' || t === 'promise') {
      let s = sp.title;
      let priority = sp.priority; if (s.startsWith('!')) { priority = 1; s = s.slice(1).trim(); }
      let timeless = false; if (/\s+бессрочно$/i.test(s)) { timeless = true; s = s.replace(/\s+бессрочно$/i, ''); }
      const personId = pick('personId', ctx.personId || sp.personId) || null, projectId = pick('projectId', ctx.projectId || sp.projectId) || null;
      const direction = pick('direction', 'mine');
      const rec = addTask({ title: s, date: pick('timeless', timeless) ? null : (pick('date', ctx.date || sp.date) || null), time: pick('time', sp.time) || '', priority: Number(pick('priority', priority)), personId, projectId, direction, source: t === 'promise' ? 'promise' : personId && ctx.source === 'ceo' ? 'ceo' : personId && direction === 'theirs' ? 'promise' : projectId ? 'project' : personId ? 'promise' : 'manual', timeless: !!pick('timeless', timeless) });
      if (!rec) return null;
      const who = personId ? db.get('people', personId)?.name : '';
      result = { label: `${rec.date ? `Задача на ${fmtDate(rec.date).toLowerCase()}` : rec.timeless ? 'Бессрочная задача' : 'Задача в инбоксе'}${rec.time ? ` в ${rec.time}` : ''}${rec.priority === 1 ? ' · важная' : ''}${who ? ` · ${who}` : ''}`, title: rec.title, undo: () => db.remove('tasks', rec.id) };
    } else if (t === 'event') {
      const s = sp.title;
      const rec = db.add('events', { title: s || 'Событие', date: pick('date', sp.date || ctx.date || today()), time: pick('time', sp.time) || '', endTime: pick('endTime', '') || '', place: pick('place', '') || '', kind: pick('kind', 'meeting'), personId: pick('personId', ctx.personId || sp.personId) || null, repeat: pick('repeat', 'none'), until: '', notes: '' });
      result = { label: `Событие ${fmtDate(rec.date).toLowerCase()}${rec.time ? ` в ${rec.time}` : ''}`, title: rec.title, undo: () => db.remove('events', rec.id) };
    } else if (t === 'voice') {
      const title = raw.split('\n')[0].replace(/\s+/g, ' ').trim().slice(0, 80) || 'Голосовая заметка';
      const rec = addNote({ type: 'note', title, body: raw, rawText: raw, tags: ['голос', 'разбор'], date: today(), aiPending: true });
      if (!rec) return null;
      import('./note-ai.js').then(async (m) => {
        try { const r = await m.reviewNote(rec.id); if (r) toast(r.tasks.length ? `Разобрано: ${r.tasks.length} ${r.tasks.length === 1 ? 'задача' : r.tasks.length < 5 ? 'задачи' : 'задач'}` : 'Разобрано: итог записан в заметку'); }
        catch (e) { toast('Разобрать не удалось: ' + (e.message || e), 4000); }
      });
      result = { label: aiReadyNow() ? 'Заметка сохранена, модель разбирает…' : 'Заметка сохранена, разберётся на Mac', title, undo: () => db.remove('notes', rec.id) };
    } else if (t === 'note') {
      const text = sp.title || raw;
      const lines = text.split('\n'); const title = lines[0].slice(0, 120); const body = lines.length > 1 ? lines.slice(1).join('\n').trim() : (lines[0].length > 120 ? text : '');
      const tags = String(pick('tags', '') || '').split(/[,;]/).map(x => x.trim().replace(/^#/, '').toLowerCase()).filter(Boolean);
      const noteType = pick('noteType', sp.noteType !== 'note' ? sp.noteType : ctx.noteType);
      const rec = addNote({ type: noteType, title, body, date: pick('date', today()), tags, personId: pick('personId', ctx.personId || sp.personId) || null, projectId: pick('projectId', ctx.projectId || sp.projectId) || null, quote: !!pick('quote', false), ...(noteType === 'idea' ? { status: 'new', impact: 2, effort: 2 } : {}), ...(noteType === 'meeting' ? { meetingKind: 'meeting', next: '' } : {}) });
      if (!rec) return null;
      result = { label: `${NOTE_TYPES[noteType] || 'Заметка'} сохранена`, title: rec.title, undo: () => db.remove('notes', rec.id) };
    } else if (t === 'money') {
      const m = parseMoney(raw);
      const amount = Number(pick('amount', m?.amount)); if (!amount) { toast('Укажите сумму'); details = true; drawDetails(); detEl.querySelector('[name=amount]')?.focus(); return null; }
      const type = pick('mtype', m?.income ? 'income' : 'expense');
      const rec = addTransaction({ type, amount, category: pick('category', '') || (m?.rest || '').split(' ').slice(0, 2).join(' ') || '', note: m?.rest || raw, date: pick('date', today()) });
      result = { label: `${type === 'income' ? 'Доход' : 'Расход'} ${amount} ${db.settings().currency || '₽'}`, title: m?.rest || raw, undo: rec?.id ? () => db.remove('transactions', rec.id) : null };
    } else if (t === 'activity') {
      const kind = pick('akind', guessActivity(raw)); const n = Number(pick('amount', firstNumber(raw))); const d = pick('date', today());
      if (kind === 'water') { addWater(n || 250, d); result = { label: `+${n || 250} мл воды`, title: '' }; }
      else if (kind === 'steps') { if (!n) { toast('Сколько шагов?'); return null; } addSteps(n, d); result = { label: `+${n} шагов`, title: '' }; }
      else if (kind === 'sleep') { setSleepHours(d, n || 8); result = { label: `Сон: ${n || 8} ч`, title: '' }; }
      else if (kind === 'study') { const a = db.all('learningAreas')[0]; if (!a) { toast('Сначала создайте область обучения'); return null; } const rec = db.add('studySessions', { areaId: a.id, date: d, minutes: n || 30, notes: raw.replace(/\d+/, '').trim() }); result = { label: `Занятие ${n || 30} мин`, title: '', undo: () => db.remove('studySessions', rec.id) }; }
      else { const rec = db.add('workouts', { date: d, type: /бег|кардио|вело|плав/i.test(raw) ? 'cardio' : /йога|растяж|мобил/i.test(raw) ? 'mobility' : 'strength', title: raw.replace(/\d+\s*(мин)?/i, '').trim() || 'Тренировка', durationMin: n || 45, rpe: null, exercises: [], notes: '' }); result = { label: 'Тренировка записана', title: rec.title, undo: () => db.remove('workouts', rec.id) }; }
    }
    if (!result) return null;
    if (keepOpen) return result;
    toast(result.label);
    close();
    return result;
  };
  // ---- диктовка: микрофон → текст → разбор → сохранить сразу, с возможностью отменить ----
  const micBtn = wrap.querySelector('[data-mic]'), voiceEl = wrap.querySelector('[data-voice]'), resEl = wrap.querySelector('[data-result]');
  const SR = (() => { try { if (localStorage.getItem('ultimate_no_sr') === '1') return null; } catch {} return window.SpeechRecognition || window.webkitSpeechRecognition; })();
  const vprefs = () => { try { return { auto: true, ...(JSON.parse(localStorage.getItem('ultimate_cap_voice') || 'null') || {}) }; } catch { return { auto: true }; } };
  let rec = null, lastHeard = '';
  const showResult = (r, heard) => {
    resEl.hidden = false;
    resEl.innerHTML = `<div class="cap-result-main"><b>${esc(r.label)}</b>${r.title ? `<div class="small">${esc(r.title)}</div>` : ''}${heard ? `<div class="tiny faint">услышала: «${esc(heard)}»</div>` : ''}</div>
      <div class="row wrap" style="gap:6px">${r.undo ? `<button type="button" class="btn sm secondary" data-undo>${icon('x')} Отменить</button><button type="button" class="btn sm secondary" data-fix>${icon('edit')} Изменить</button>` : ''}<button type="button" class="btn sm" data-again>${icon('play')} Ещё</button><button type="button" class="btn sm secondary" data-close>Готово</button></div>`;
    input.value = ''; curType = type || ctx.type || null; details = false; drawTypes(); drawDetails();
    resEl.querySelector('[data-undo]')?.addEventListener('click', () => { r.undo?.(); resEl.hidden = true; toast('Отменено'); input.focus(); });
    resEl.querySelector('[data-fix]')?.addEventListener('click', () => { r.undo?.(); resEl.hidden = true; input.value = heard || r.title; const sp = parseSpoken(input.value); curType = sp.type; details = true; drawTypes(); drawDetails(); const set = (n, v) => { const e = detEl.querySelector(`[name="${n}"]`); if (e && v) e.value = v; }; set('date', sp.date); set('time', sp.time); set('priority', sp.priority); set('personId', sp.personId); set('projectId', sp.projectId); if (sp.noteType !== 'note') set('noteType', sp.noteType); drawHint(); input.focus(); });
    resEl.querySelector('[data-again]')?.addEventListener('click', () => { resEl.hidden = true; listen(); });
  };
  const listen = async () => {
    if (!SR) {   // без распознавания в браузере — через компьютер (src/voice.js → voice-rec.js)
      const V = await import('./voice.js');
      resEl.hidden = true; voiceEl.hidden = false; voiceEl.textContent = 'Говорите. Нажмите микрофон ещё раз, чтобы закончить — текст придёт с компьютера';
      micBtn.classList.add('rec');
      await V.dictateInto(input, micBtn, { onDone: () => { voiceEl.hidden = true; const heard = input.value.trim(); if (!heard) return; if (curType !== 'voice') { const sp = parseSpoken(heard); curType = sp.type; drawTypes(); drawDetails(); } if (vprefs().auto) { const r = save({ keepOpen: true }); if (r) showResult(r, heard); } else input.focus(); } });
      if (!micBtn.classList.contains('rec') && !micBtn.classList.contains('wait')) voiceEl.hidden = true;
      return;
    }
    if (rec) { rec.stop(); return; }
    rec = new SR(); rec.lang = 'ru-RU'; rec.interimResults = true; rec.continuous = false; rec.maxAlternatives = 1;
    const base = input.value.trim() ? input.value.trim() + ' ' : '';
    let finalText = '';
    micBtn.classList.add('rec'); voiceEl.hidden = false; voiceEl.textContent = 'Слушаю… скажите, что записать, например: «напомни завтра позвонить Сергею»'; resEl.hidden = true;
    rec.onresult = (e) => { let s = ''; for (const r of e.results) s += r[0].transcript; input.value = base + s; if (e.results[e.results.length - 1].isFinal) finalText = base + s; if (!curType) drawTypes(); else drawHint(); };
    rec.onerror = (e) => { voiceEl.textContent = e.error === 'not-allowed' ? 'Нет доступа к микрофону: разрешите его в настройках браузера' : e.error === 'no-speech' ? 'Ничего не услышала, попробуйте ещё раз' : 'Микрофон недоступен'; };
    rec.onend = () => {
      micBtn.classList.remove('rec'); rec = null;
      const heard = (finalText || input.value).trim();
      if (!heard) { if (!voiceEl.textContent.includes('услышала')) voiceEl.hidden = true; return; }
      lastHeard = heard; voiceEl.hidden = true;
      if (!vprefs().auto) { const sp = parseSpoken(heard); curType = sp.type; drawTypes(); drawHint(); input.focus(); return; }
      if (curType !== 'voice') { const sp = parseSpoken(heard); curType = sp.type; drawTypes(); drawDetails(); }
      const r = save({ keepOpen: true });
      if (r) showResult(r, heard); else input.focus();
    };
    try { rec.start(); } catch { micBtn.classList.remove('rec'); rec = null; voiceEl.textContent = 'Не удалось включить микрофон'; }
  };
  if (!SR) { import('./voice-rec.js').then(m => { if (!m.dictationSupported()) { micBtn.hidden = true; if (/iPhone|iPad|Android/i.test(navigator.userAgent)) { voiceEl.hidden = false; voiceEl.textContent = 'Для диктовки включите синхронизацию (звук распознаёт ваш компьютер) или нажмите микрофон на клавиатуре телефона'; } } }); }
  micBtn.addEventListener('click', listen);
  const close = () => { if (rec) { try { rec.abort(); } catch {} rec = null; } wrap.classList.remove('open'); document.removeEventListener('keydown', onKey); setTimeout(() => { wrap.remove(); open = false; }, 180); };
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
  document.addEventListener('keydown', onKey);
  wrap.addEventListener('click', (e) => {
    if (e.target === wrap || e.target.closest('[data-close]')) return close();
    const tb = e.target.closest('[data-type]'); if (tb) { curType = tb.dataset.type; drawTypes(); drawDetails(); return; }
    if (e.target.closest('[data-details]')) { details = !details; drawDetails(); if (details) detEl.querySelector('input,select')?.focus(); return; }
    if (e.target.closest('[data-record]')) { close(); import('./voice-rec.js').then(async (m) => { try { await m.start(); } catch (err) { toast(String(err.message || err), 5000); } location.hash = '#/record'; }); return; }
    if (e.target.closest('[data-save]')) save();
    if (e.target.closest('[data-mic]')) return;
  });
  input.addEventListener('input', () => { if (!curType) drawTypes(); else drawHint(); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && effType() !== 'voice') { e.preventDefault(); save(); } });
  detEl.addEventListener('change', drawHint);
  document.getElementById('modals').appendChild(wrap);
  drawTypes(); drawDetails();
  requestAnimationFrame(() => { wrap.classList.add('open'); input.focus(); });
}
