// Английский каждый день: порция новых слов, фраз и предложений в карточках (коллекция flashcards, область «Английский»).
// На Mac порцию подбирает локальная модель под уровень и темы пользователя; без модели (телефон) берётся стартовый
// набор, а карточки, собранные на Mac, приходят по синхронизации. Повторение — обычные карточки по интервалам.
//   flashcards (английские): { areaId, front (англ.), back (перевод), example (пример на англ.), note (как употреблять),
//                              kind: 'word'|'phrase'|'sentence', lang: 'en', date (день добавления), source: 'ai'|'seed',
//                              due, interval, ease, reps, lapses }
import { db } from './db.js';
import { askPlain, aiReady } from './ai.js';
import { today, addDays } from './ui.js';

const AUTO_KEY = 'ultimate_english_auto';
export const LEVELS = ['A2', 'B1', 'B2', 'C1'];
export const KINDS = { word: 'слово', phrase: 'фраза', sentence: 'предложение' };
const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const parseJson = (raw) => { const m = String(raw || '').match(/\{[\s\S]*\}/); if (!m) return null; try { return JSON.parse(m[0]); } catch { return null; } };
const emit = () => window.dispatchEvent(new Event('ultimate:english'));
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z' ]+/g, ' ').replace(/\s+/g, ' ').trim();

// Стартовый набор: рабочий и повседневный английский уровня B1–B2 (пригодится и без модели).
export const STARTER = [
  { front: 'to follow up', back: 'напомнить о себе, вернуться к вопросу', example: "I'll follow up with the team on Monday.", note: 'Про письма и задачи: follow up on something / with someone', kind: 'phrase' },
  { front: 'deadline', back: 'крайний срок', example: 'The deadline for the report is Friday.', note: 'meet a deadline — успеть, miss a deadline — сорвать', kind: 'word' },
  { front: 'to keep someone posted', back: 'держать в курсе', example: 'Keep me posted on the relocation.', note: 'Разговорное, в письмах тоже уместно', kind: 'phrase' },
  { front: 'accountable', back: 'ответственный (отвечающий за результат)', example: 'Who is accountable for this launch?', note: 'Сильнее, чем responsible: с кого спрос', kind: 'word' },
  { front: 'to push back', back: 'возразить, не согласиться', example: 'She pushed back on the new timeline.', note: 'Вежливо не согласиться с решением или сроком', kind: 'phrase' },
  { front: 'Could you clarify what you mean by that?', back: 'Не могли бы вы уточнить, что вы имеете в виду?', example: 'Could you clarify what you mean by "soon"?', note: 'Вопрос вместо догадок', kind: 'sentence' },
  { front: 'to prioritize', back: 'расставить приоритеты', example: 'We need to prioritize the VIP channel first.', note: 'prioritize A over B — поставить A выше B', kind: 'word' },
  { front: 'bottleneck', back: 'узкое место', example: 'Approvals are the bottleneck in this process.', note: 'Про процессы и людей, которые тормозят', kind: 'word' },
  { front: 'to take ownership', back: 'взять на себя ответственность', example: 'I will take ownership of the onboarding process.', note: 'Про задачи, проекты, ошибки', kind: 'phrase' },
  { front: "Let's take this offline.", back: 'Давайте обсудим это отдельно (не на этой встрече).', example: "Good point. Let's take this offline and decide by tomorrow.", note: 'Чтобы не уводить встречу в сторону', kind: 'sentence' },
  { front: 'to escalate', back: 'эскалировать, поднять выше', example: 'If there is no reply by noon, escalate it to the manager.', note: 'escalate an issue to someone', kind: 'word' },
  { front: 'straightforward', back: 'простой, понятный', example: 'The setup is straightforward: two steps.', note: 'Про задачи, инструкции, людей (прямолинейный)', kind: 'word' },
  { front: 'to be on the same page', back: 'понимать друг друга одинаково', example: 'Before we start, let’s make sure we are on the same page.', note: 'Про договорённости', kind: 'phrase' },
  { front: 'What is the next step?', back: 'Какой следующий шаг?', example: 'Thanks for the update. What is the next step and who owns it?', note: 'Закрывает любое обсуждение действием', kind: 'sentence' },
  { front: 'to reach out', back: 'связаться, написать', example: 'Feel free to reach out if you have questions.', note: 'reach out to someone', kind: 'phrase' },
  { front: 'leverage', back: 'рычаг; использовать с выгодой', example: 'We can leverage the owner’s channel to grow the audience.', note: 'И существительное, и глагол', kind: 'word' },
  { front: 'tentative', back: 'предварительный', example: 'The date is tentative until we get the permit.', note: 'tentative plan / date / agreement', kind: 'word' },
  { front: 'to hold someone accountable', back: 'спрашивать с кого-то за результат', example: 'Managers should hold their teams accountable for deadlines.', note: 'hold A accountable for B', kind: 'phrase' },
  { front: 'I’d rather not.', back: 'Я бы предпочла этого не делать.', example: 'Can you work this Sunday? — I’d rather not.', note: 'Мягкий, но твёрдый отказ', kind: 'sentence' },
  { front: 'to narrow down', back: 'сузить (выбор, список)', example: 'Let’s narrow down the candidates to three.', note: 'narrow down to a number', kind: 'phrase' },
  { front: 'insight', back: 'понимание сути, важное наблюдение', example: 'The interview gave us a useful insight into the audience.', note: 'insight into something', kind: 'word' },
  { front: 'to be up to speed', back: 'быть в курсе всего', example: 'Bring the new manager up to speed by Wednesday.', note: 'bring someone up to speed — ввести в курс', kind: 'phrase' },
  { front: 'Let me get back to you on that.', back: 'Я вернусь к вам с ответом по этому вопросу.', example: 'I don’t have the numbers now. Let me get back to you on that by 5 pm.', note: 'Вместо «не знаю»', kind: 'sentence' },
  { front: 'to streamline', back: 'упростить, отладить процесс', example: 'We streamlined the approval process from five steps to two.', note: 'Про процессы', kind: 'word' },
  { front: 'trade-off', back: 'компромисс, размен', example: 'Speed versus quality is the usual trade-off.', note: 'a trade-off between A and B', kind: 'word' },
  { front: 'to sign off on', back: 'утвердить, дать добро', example: 'The owner needs to sign off on the budget.', note: 'Формальное согласование', kind: 'phrase' },
  { front: 'I see your point, but…', back: 'Я понимаю вашу мысль, но…', example: 'I see your point, but the data says otherwise.', note: 'Вежливое несогласие', kind: 'sentence' },
  { front: 'to delegate', back: 'делегировать', example: 'Delegate the routine and keep the decisions.', note: 'delegate a task to someone', kind: 'word' },
  { front: 'outcome', back: 'результат, итог', example: 'What outcome do we expect from this meeting?', note: 'outcome, а не result, когда речь о следствии решения', kind: 'word' },
  { front: 'to wrap up', back: 'завершить, подвести итог', example: 'Let’s wrap up: three decisions and two owners.', note: 'wrap up a meeting / a project', kind: 'phrase' },
];

export const englishArea = () => db.all('learningAreas').find(a => String(a.name).trim().toLowerCase() === 'английский') || null;
export function ensureEnglishArea() {
  return englishArea() || db.add('learningAreas', { name: 'Английский', icon: '🇬🇧', color: 'var(--c6)', description: 'Слова и фразы каждый день', weeklyMinutesTarget: 60 });
}
const isEnglish = (c) => c.lang === 'en' || (englishArea() && c.areaId === englishArea().id);
export const englishCards = () => db.all('flashcards').filter(isEnglish);
export const todayCards = (d = today()) => englishCards().filter(c => c.date === d).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
export const dueEnglish = (d = today()) => englishCards().filter(c => (c.due || d) <= d);

let busy = false;
export const isBusy = () => busy;

// Интервальное повторение (упрощённый SM-2, как в learning.js): again / hard / good / easy.
export function scheduleCard(card, grade) {
  let interval = Number(card.interval) || 0, ease = Number(card.ease) || 2.5, reps = Number(card.reps) || 0, lapses = Number(card.lapses) || 0;
  if (grade === 'again') { interval = 1; lapses += 1; ease = Math.max(1.3, ease - 0.2); }
  else if (grade === 'hard') { interval = Math.max(1, Math.round(interval * 1.2)); }
  else if (grade === 'good') { interval = reps === 0 ? 1 : reps === 1 ? 3 : Math.round(interval * ease); }
  else { interval = Math.round(Math.max(interval, 1) * ease * 1.3); ease += 0.15; }
  interval = Math.max(1, interval);
  return { interval, ease: Math.round(ease * 100) / 100, reps: reps + 1, lapses, due: addDays(today(), interval) };
}

// Своя карточка (слово из переписки, книги, встречи): если модель под рукой — сама переведёт и даст пример.
export function addOwnCard(c) { const have = englishCards().find(x => norm(x.front) === norm(c.front)); if (have) return have; const r = addCard(c, 'own'); emit(); return r; }
export async function explainWord(front, { signal } = {}) {
  if (!aiReady()) return null;
  const s = db.settings();
  const level = LEVELS.includes(s.englishLevel) ? s.englishLevel : 'B1';
  const raw = await askPlain(`Ты — преподаватель английского для русскоязычной ученицы уровня ${level}. Она встретила слово или фразу: «${cut(front, 120)}».
Сделай карточку: front — это же слово в словарной форме (глагол с to, с нужным предлогом; если это целое предложение — оставь как есть, поправив только явные опечатки); back — точный перевод на русский (1–2 значения, самые нужные); example — живой пример на английском (6–12 слов) из рабочей или бытовой ситуации; note — одна короткая подсказка по-русски: сочетаемость, оттенок, с чем не путать; kind — word, phrase или sentence.
Верни СТРОГО JSON: {"front":"…","back":"…","example":"…","note":"…","kind":"word"}`, { json: true, maxTokens: 400, signal });
  const r = parseJson(raw);
  if (!r || !r.back || !/[а-яё]/i.test(r.back)) return null;
  return { front: /[a-z]/i.test(r.front || '') ? r.front : front, back: r.back, example: r.example || '', note: r.note || '', kind: r.kind };
}

function addCard(c, source) {
  const area = ensureEnglishArea();
  return db.add('flashcards', {
    areaId: area.id, lang: 'en', source, date: today(),
    front: cut(c.front, 120), back: cut(c.back, 160), example: cut(c.example || '', 200), note: cut(c.note || '', 160),
    kind: KINDS[c.kind] ? c.kind : (String(c.front).split(' ').length > 5 ? 'sentence' : String(c.front).includes(' ') ? 'phrase' : 'word'),
    due: today(), interval: 0, ease: 2.5, reps: 0, lapses: 0,
  });
}

// Порция из стартового набора (без модели): n карточек, которых ещё нет.
export function addFromStarter(n = Number(db.settings().englishPerDay) || 5) {
  const have = new Set(englishCards().map(c => norm(c.front)));
  const added = [];
  for (const c of STARTER) { if (added.length >= n) break; if (have.has(norm(c.front))) continue; added.push(addCard(c, 'seed')); }
  if (added.length) emit();
  return added;
}

// Порция от модели: слова, фразы и 1–2 предложения под уровень и темы.
export async function generateEnglish({ n = Number(db.settings().englishPerDay) || 5, signal } = {}) {
  if (busy) return null;
  if (!aiReady()) throw new Error('Помощник не подключён: новые слова подбирает локальная модель на Mac');
  busy = true; emit();
  try {
    const s = db.settings();
    const level = LEVELS.includes(s.englishLevel) ? s.englishLevel : 'B1';
    const focus = cut(s.englishFocus || 'работа: менеджмент, маркетинг и SMM, переговоры, переписка с командой; повседневное общение', 300);
    const all = englishCards();
    const recent = all.slice(-150).map(c => c.front);
    const hard = all.filter(c => (Number(c.lapses) || 0) >= 2).slice(-10).map(c => c.front);
    const raw = await askPlain(`Ты — преподаватель английского для русскоязычной ученицы уровня ${level}. Каждый день ты даёшь ей небольшую порцию полезного английского.
Темы, которые ей нужны: ${focus}.
${hard.length ? `Ей трудно даются: ${hard.join('; ')} — дай 1 карточку с похожим по теме, но другим словом.\n` : ''}${recent.length ? `Уже были (не повторяй и не давай формы тех же слов): ${recent.join('; ')}.\n` : ''}
Подбери ${n} карточек: примерно половина — отдельные слова или устойчивые сочетания, остальное — разговорные фразы, и ровно одна карточка — целое полезное предложение, которое можно сказать на встрече или написать в чат.
Уровень ${level}: слова должны быть чуть выше её уровня, частотные, реально употребимые, без редких и книжных. Никаких слишком простых слов (hello, work, good).
Для каждой карточки: front — английское слово/фраза/предложение (с предлогом, если он нужен: «to rely on»); back — точный перевод на русский; example — живой пример на английском (6–12 слов) из рабочей или бытовой ситуации; note — одна короткая подсказка по-русски, как и когда употреблять (сочетаемость, оттенок, с чем не путать); kind — word, phrase или sentence.
Верни СТРОГО JSON: {"cards":[{"front":"…","back":"…","example":"…","note":"…","kind":"word"}]}`, { json: true, maxTokens: 1600, signal });
    const list = (parseJson(raw)?.cards || []).filter(c => c && c.front && c.back && /[a-z]/i.test(c.front) && /[а-яё]/i.test(c.back)).slice(0, n);
    if (!list.length) throw new Error('Модель не дала карточек, попробуйте ещё раз');
    const have = new Set(all.map(c => norm(c.front)));
    const added = [];
    for (const c of list) { const k = norm(c.front); if (!k || have.has(k)) continue; have.add(k); added.push(addCard(c, 'ai')); }
    try { localStorage.setItem(AUTO_KEY, JSON.stringify({ day: today(), at: new Date().toISOString() })); } catch {}
    return added;
  } finally { busy = false; emit(); }
}

// Порция на сегодня: уже есть — вернуть; есть модель — подобрать; иначе — из стартового набора.
export async function dailyEnglish({ force = false } = {}) {
  const have = todayCards();
  if (have.length && !force) return have;
  if (aiReady()) return generateEnglish();
  return addFromStarter();
}

// Раз в день сама: на Mac — моделью; на телефоне — стартовый набор, если за день ничего не пришло.
export async function autoEnglish() {
  if (db.settings().englishAuto === false || busy) return null;
  if (todayCards().length) return null;
  let st = {}; try { st = JSON.parse(localStorage.getItem(AUTO_KEY) || '{}') || {}; } catch {}
  if (st.day === today() && aiReady()) return null;
  try {
    if (aiReady()) return await generateEnglish();
    if (st.day !== today()) { try { localStorage.setItem(AUTO_KEY, JSON.stringify({ day: today(), seed: true })); } catch {} return addFromStarter(); }
    return null;
  } catch (e) { console.warn('autoEnglish', e); return null; }
}
export function scheduleEnglishRun() {
  let tries = 0;
  const attempt = () => { if (tries++ > 8) { autoEnglish(); return; } if (aiReady()) autoEnglish(); else setTimeout(attempt, 15000); };
  setTimeout(attempt, 60000);
  window.addEventListener('ultimate:ai', () => { if (aiReady()) setTimeout(autoEnglish, 5000); });
}
