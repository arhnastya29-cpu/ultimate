// Темы для разбора: локальная модель (на Mac) по областям обучения, интересам и оценкам предлагает темы вроде
// «когнитивные искажения», «теория игр», «нейробиология привычек» — с объяснением, вопросами и подборкой статей
// (русская Википедия + научные работы из OpenAlex). Темы лежат в коллекции learnTopics и синхронизируются на телефон.
//   learnTopics: { id, title, area, why, gist, questions[], links[{ title, url, kind: 'wiki'|'paper', year, note }],
//                 status: 'new'|'saved'|'done'|'skip', rating 1|-1|null, date, createdAt }
import { db } from './db.js';
import { askPlain, aiReady } from './ai.js';
import { searchWorks } from './research.js';
import { today } from './ui.js';

const AUTO_KEY = 'ultimate_learn_auto';
// Каталог настоящих тем: локальная модель склонна выдумывать «эффекты», поэтому выбирает отсюда (и может добавить своё,
// но своё проходит проверку по Википедии). Название — как заголовок статьи в русской Википедии.
export const CATALOG = {
  'Психология': ['Эффект Даннинга — Крюгера', 'Когнитивное искажение', 'Эксперимент Аша', 'Эксперимент Милгрэма', 'Стэнфордский тюремный эксперимент', 'Эффект свидетеля', 'Когнитивный диссонанс', 'Эффект якоря', 'Ошибка выжившего', 'Эффект Зейгарник', 'Выученная беспомощность', 'Зефирный эксперимент', 'Эффект плацебо', 'Эффект ореола', 'Эффект Пигмалиона', 'Эффект Барнума', 'Предвзятость подтверждения', 'Неприятие потери', 'Эффект владения', 'Эффект прожектора', 'Синдром самозванца', 'Теория привязанности', 'Эффект Струпа', 'Ложные воспоминания', 'Эффект фрейминга'],
  'Нейробиология': ['Нейропластичность', 'Дофамин', 'Зеркальные нейроны', 'Гиппокамп', 'Префронтальная кора', 'Миндалевидное тело', 'Условный рефлекс', 'Долговременная потенциация', 'Сон (физиология)', 'Циркадный ритм', 'Нейрогенез', 'Серотонин', 'Кортизол', 'Система вознаграждения', 'Привычка'],
  'Теория игр и экономика поведения': ['Дилемма заключённого', 'Равновесие Нэша', 'Игра «Ультиматум»', 'Трагедия общин', 'Теория перспектив', 'Подталкивание (концепция)', 'Ошибка невозвратных затрат', 'Парадокс выбора', 'Око за око (стратегия)', 'Аукцион Викри', 'Проблема безбилетника', 'Теория ожидаемой полезности'],
  'Эмпатия и общение': ['Эмпатия', 'Активное слушание', 'Ненасильственное общение', 'Эмоциональный интеллект', 'Теория разума', 'Гарвардский метод переговоров', 'Окно Джохари', 'Эффект Франклина', 'Групповое мышление', 'Эмоциональное заражение'],
  'История': ['Карибский кризис', 'Тюльпаномания', 'Пузырь Южных морей', 'Чёрная смерть', 'Промышленная революция', 'Эпоха Просвещения', 'Великая депрессия', 'Реставрация Мэйдзи', 'Шёлковый путь', 'План Маршалла', 'Кризис III века'],
  'Мышление и обучение': ['Интервальные повторения', 'Метод Фейнмана', 'Кривая забывания', 'Эффект тестирования', 'Метакогниция', 'Бритва Оккама', 'Байесовский вывод', 'Систематическая ошибка отбора', 'Состояние потока', 'Дедлайн (закон Паркинсона)'],
};
const words = (t) => new Set(String(t || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9 ]+/gi, ' ').split(/\s+/).filter(w => w.length > 3));
const overlap = (a, b) => { const A = words(a), B = words(b); if (!A.size || !B.size) return 0; let n = 0; for (const w of A) if (B.has(w)) n++; return n / Math.min(A.size, B.size); };
const inCatalog = (title) => Object.values(CATALOG).flat().some(x => overlap(x, title) >= 0.6);
const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const parseJson = (raw) => { const m = String(raw || '').match(/\{[\s\S]*\}/); if (!m) return null; try { return JSON.parse(m[0]); } catch { return null; } };
const emit = () => window.dispatchEvent(new Event('ultimate:learn'));

export const topics = () => [...db.all('learnTopics')].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
export const openTopics = () => topics().filter(t => t.status === 'new' || t.status === 'saved');
export const todayTopic = () => topics().find(t => t.status === 'new') || null;
export function rateTopic(id, v) { const t = db.get('learnTopics', id); if (!t) return; db.update('learnTopics', id, { rating: t.rating === v ? null : v, status: v === -1 ? 'skip' : t.status === 'skip' ? 'new' : t.status }); emit(); }
export function setTopicStatus(id, status) { db.update('learnTopics', id, { status }); emit(); }

let busy = false, step = '';
export const isSuggesting = () => busy;
export const suggestStep = () => step;

function profile() {
  const areas = db.all('learningAreas').map(a => `${a.name}${a.description ? ` — ${cut(a.description, 80)}` : ''}`);
  const items = db.all('learningItems').filter(i => i.status !== 'done').slice(-12).map(i => cut(i.title, 60));
  const all = topics();
  return {
    areas, items,
    interests: [db.settings().learnInterests, db.settings().researchInterests].filter(Boolean).join('; '),
    liked: all.filter(t => t.rating === 1).slice(0, 10).map(t => t.title),
    disliked: all.filter(t => t.rating === -1).slice(0, 8).map(t => t.title),
    recent: all.slice(0, 40).map(t => t.title),
  };
}

async function wiki(title) {
  try {
    const r = await fetch(`https://ru.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(title)}&srlimit=1&format=json&origin=*`);
    const hit = (await r.json())?.query?.search?.[0]; if (!hit) return null;
    const s = await (await fetch(`https://ru.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(hit.title)}`)).json();
    return { title: hit.title, url: s.content_urls?.desktop?.page || `https://ru.wikipedia.org/wiki/${encodeURIComponent(hit.title)}`, kind: 'wiki', note: cut(s.extract || '', 220) };
  } catch { return null; }
}

// Подобрать n новых тем. Возвращает добавленные записи.
export async function suggestTopics({ n = Number(db.settings().learnTopicsPerDay) || 3, signal } = {}) {
  if (busy) return null;
  if (!aiReady()) throw new Error('Помощник не подключён: темы подбирает локальная модель на Mac');
  busy = true; const setStep = (s) => { step = s; emit(); };
  try {
    const pr = profile();
    setStep('придумываю темы…');
    const raw = await askPlain(`Ты — наставник, который каждый день предлагает пользователю одну-две любопытные темы для самообразования: психология и когнитивные искажения, теория игр, нейробиология, история, эмпатия и общение, экономика поведения и т. п.
Области, которые пользователь изучает: ${pr.areas.join('; ') || 'не указаны'}.
${pr.items.length ? `Что сейчас в работе: ${pr.items.join('; ')}.\n` : ''}${pr.interests ? `Что ещё интересно: ${pr.interests}.\n` : ''}${pr.liked.length ? `Понравились темы: ${pr.liked.join('; ')}.\n` : ''}${pr.disliked.length ? `Не понравились: ${pr.disliked.join('; ')}.\n` : ''}${pr.recent.length ? `Уже предлагались (не повторяй и не давай почти такие же): ${pr.recent.join('; ')}.\n` : ''}
Вот список настоящих тем по областям, выбирай в первую очередь из него (можно добавить своё, но только реально существующее понятие с устоявшимся названием, как в Википедии; выдуманные эффекты и авторы запрещены):
${Object.entries(CATALOG).map(([k, v]) => `${k}: ${v.filter(x => !pr.recent.some(r => overlap(r, x) >= 0.6)).join(', ')}`).join('\n')}

Предложи ${n} новые темы, разные по областям, наиболее подходящие этому пользователю. Для каждой: конкретное название (эффект, эксперимент, понятие — не общая область), к какой области она относится, почему это стоит разобрать именно этому пользователю (1 фраза), объяснение сути простым языком (3–5 предложений, с одним живым примером), 3 вопроса для размышления, название статьи в русской Википедии по теме и 2 коротких поисковых запроса на английском для научной базы (конкретные, 3–6 слов).
Верни СТРОГО JSON: {"topics":[{"title":"…","area":"…","why":"…","gist":"…","questions":["…","…","…"],"wiki":"…","queries":["…","…"]}]}`, { json: true, maxTokens: 2200, signal });
    const list = (parseJson(raw)?.topics || []).filter(t => t && t.title).slice(0, n);
    if (!list.length) throw new Error('Модель не предложила тем, попробуйте ещё раз');
    const have = new Set(topics().map(t => t.title.toLowerCase()));
    const added = [];
    for (const [i, t] of list.entries()) {
      if (have.has(String(t.title).toLowerCase())) continue;
      setStep(`ищу материалы ${i + 1} из ${list.length}…`);
      const links = [];
      const w = await wiki(t.wiki || t.title);
      // Защита от выдуманных тем: либо тема из каталога, либо в Википедии есть статья с похожим названием
      if (!inCatalog(t.title) && !(w && (overlap(w.title, t.title) >= 0.5 || overlap(w.title, t.wiki) >= 0.6))) { console.warn('тема отклонена как сомнительная', t.title, w?.title); continue; }
      if (w) links.push(w);
      for (const q of (Array.isArray(t.queries) ? t.queries : []).slice(0, 2)) {
        try { for (const p of (await searchWorks(q, { limit: 3, signal })).slice(0, 2)) if (!links.some(l => l.url === p.url)) links.push({ title: p.title, url: p.url, kind: 'paper', year: p.year, note: cut(p.abstract, 200), authors: p.authors, cited: p.cited }); }
        catch (e) { console.warn('openalex', q, e); }
      }
      const rec = db.add('learnTopics', { title: cut(t.title, 120), area: cut(t.area || '', 60), why: cut(t.why || '', 300), gist: String(t.gist || '').trim().slice(0, 1500), questions: (Array.isArray(t.questions) ? t.questions : []).slice(0, 3).map(x => cut(x, 200)), links: links.slice(0, 5), status: 'new', rating: null, date: today() });
      added.push(rec);
    }
    try { localStorage.setItem(AUTO_KEY, JSON.stringify({ day: today(), at: new Date().toISOString() })); } catch {}
    return added;
  } finally { busy = false; step = ''; emit(); }
}

// Раз в день, когда модель доступна (Mac): новые темы, если за сегодня ещё не подбирали и непрочитанных меньше шести.
export async function autoTopics() {
  if (db.settings().learnAutoTopics === false || busy || !aiReady()) return null;
  let st = {}; try { st = JSON.parse(localStorage.getItem(AUTO_KEY) || '{}') || {}; } catch {}
  if (st.day === today()) return null;
  if (topics().some(t => t.date === today())) { try { localStorage.setItem(AUTO_KEY, JSON.stringify({ day: today() })); } catch {} return null; }   // уже подобрано на другом устройстве
  if (openTopics().length >= 6) return null;
  try { return await suggestTopics(); } catch (e) { console.warn('autoTopics', e); return null; }
}
export function scheduleTopicsRun() {
  let tries = 0;
  const attempt = () => { if (tries++ > 6) return; if (aiReady()) autoTopics(); else setTimeout(attempt, 20000); };
  setTimeout(attempt, 45000);   // после утренней сводки сигналов
  window.addEventListener('ultimate:ai', () => { if (aiReady()) setTimeout(autoTopics, 5000); });
}
