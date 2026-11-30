// Карта области обучения. История — лента времени по эпохам с фильтром по регионам: тап по эпохе → рассказ модели
// (что происходило, ключевые события с датами, почему это важно). Остальные области — карта тем: модель строит
// план разделов и подтем, тап по подтеме → объяснение. Всё, что модель собрала, лежит в коллекции learnExplore
// и синхронизируется, поэтому на телефоне читается без модели.
//   learnExplore: { id, areaId, kind: 'period'|'outline'|'topic', key, title, body, events[{year,text}], figures[], why, createdAt }
import { db } from './db.js';
import { askPlain, aiReady } from './ai.js';

export const HISTORY_PERIODS = [
  { id: 'ancient', label: 'Древний мир', from: -3500, to: -800 },
  { id: 'antiquity', label: 'Античность', from: -800, to: 500 },
  { id: 'early-middle', label: 'Раннее Средневековье', from: 500, to: 1000 },
  { id: 'high-middle', label: 'Высокое и позднее Средневековье', from: 1000, to: 1450 },
  { id: 'renaissance', label: 'Возрождение и Великие открытия', from: 1450, to: 1600 },
  { id: 'early-modern', label: 'Новое время', from: 1600, to: 1789 },
  { id: 'revolutions', label: 'Эпоха революций', from: 1789, to: 1870 },
  { id: 'imperial', label: 'Империи и индустрия', from: 1870, to: 1914 },
  { id: 'wars', label: 'Мировые войны', from: 1914, to: 1945 },
  { id: 'cold-war', label: 'Холодная война', from: 1945, to: 1991 },
  { id: 'modern', label: 'Современность', from: 1991, to: 2026 },
];
export const REGIONS = ['Мир', 'Европа', 'Россия', 'Азия', 'Ближний Восток', 'Америка', 'Африка'];
export const yearLabel = (y) => (y < 0 ? `${Math.abs(y)} до н. э.` : String(y));
export const isHistoryArea = (a) => /истор/i.test(a?.name || '');

const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const parseJson = (raw) => { const m = String(raw || '').match(/\{[\s\S]*\}/); if (!m) return null; try { return JSON.parse(m[0]); } catch { return null; } };
const emit = () => window.dispatchEvent(new Event('ultimate:explore'));
export const find = (areaId, key) => db.all('learnExplore').find(x => x.areaId === areaId && x.key === key) || null;
const busyKeys = new Set();
export const isBusy = (key) => busyKeys.has(key);
export const anyBusy = () => busyKeys.size > 0;

// ---------- история: эпоха × регион ----------
export async function getPeriod(area, period, region = 'Мир') {
  const key = `period:${period.id}:${region}`;
  const have = find(area.id, key); if (have) return have;
  if (!aiReady()) throw new Error('Рассказ собирает модель на Mac: откройте этот отрезок там, и он появится здесь после синхронизации');
  if (busyKeys.has(key)) return null;
  busyKeys.add(key); emit();
  try {
    const raw = await askPlain(`Ты — увлечённый преподаватель истории. Расскажи про период «${period.label}» (${yearLabel(period.from)} — ${yearLabel(period.to)})${region === 'Мир' ? ' в мировом масштабе' : `, фокус — ${region}`}, для взрослого без исторического образования. Верни СТРОГО JSON:
{
  "title": "короткое название периода для этого региона",
  "summary": "суть периода: что менялось и почему, 5–7 предложений простым языком, с одной живой деталью",
  "events": [{"year": "год или диапазон (для до н. э. пиши «... до н. э.»)", "text": "событие и его значение, одно предложение"}],
  "figures": ["3–5 ключевых людей или явлений с пояснением в 3–6 слов"],
  "why": "почему это стоит знать сегодня: 1–2 предложения, с параллелью к современности",
  "next": ["2–3 вопроса, которые стоит разобрать дальше"]
}
Событий 8–12, в хронологическом порядке, только реальные и точно датированные. Отвечай только по-русски.`, { json: true, maxTokens: 2200 });
    const j = parseJson(raw); if (!j || !j.summary) throw new Error('Модель ответила не по форме, попробуйте ещё раз');
    const rec = db.add('learnExplore', { areaId: area.id, kind: 'period', key, periodId: period.id, region, title: cut(j.title || period.label, 120), body: String(j.summary).trim().slice(0, 3000),
      events: (Array.isArray(j.events) ? j.events : []).slice(0, 14).map(e => ({ year: cut(e.year, 30), text: cut(e.text, 300) })), figures: (Array.isArray(j.figures) ? j.figures : []).slice(0, 6).map(x => cut(x, 120)), why: cut(j.why, 400), next: (Array.isArray(j.next) ? j.next : []).slice(0, 3).map(x => cut(x, 160)) });
    return rec;
  } finally { busyKeys.delete(key); emit(); }
}

// ---------- остальные области: план разделов и подтем ----------
export async function getOutline(area) {
  const key = 'outline';
  const have = find(area.id, key); if (have) return have;
  if (!aiReady()) throw new Error('Карту тем строит модель на Mac: откройте область там, и она появится здесь после синхронизации');
  if (busyKeys.has(area.id + key)) return null;
  busyKeys.add(area.id + key); emit();
  try {
    const raw = await askPlain(`Составь карту области «${area.name}»${area.description ? ` (${cut(area.description, 120)})` : ''} для самообразования взрослого: 5–7 разделов от основ к продвинутому, в каждом 4–6 конкретных подтем (понятия, эффекты, методы, эксперименты — с устоявшимися названиями, как в Википедии, без выдуманных). Верни СТРОГО JSON: {"sections":[{"title":"раздел","hint":"о чём он, одной фразой","topics":[{"title":"подтема","hint":"3–8 слов, что это"}]}]}. Только по-русски.`, { json: true, maxTokens: 2000 });
    const j = parseJson(raw); const sections = Array.isArray(j?.sections) ? j.sections : [];
    if (!sections.length) throw new Error('Модель не построила карту, попробуйте ещё раз');
    return db.add('learnExplore', { areaId: area.id, kind: 'outline', key, title: area.name, sections: sections.slice(0, 8).map(s => ({ title: cut(s.title, 80), hint: cut(s.hint, 140), topics: (Array.isArray(s.topics) ? s.topics : []).slice(0, 7).map(t => ({ title: cut(t.title, 80), hint: cut(t.hint, 100) })) })) });
  } finally { busyKeys.delete(area.id + key); emit(); }
}
export async function getTopic(area, sectionTitle, topic) {
  const key = `topic:${topic.title}`;
  const have = find(area.id, key); if (have) return have;
  if (!aiReady()) throw new Error('Объяснение собирает модель на Mac');
  if (busyKeys.has(area.id + key)) return null;
  busyKeys.add(area.id + key); emit();
  try {
    const raw = await askPlain(`Объясни подтему «${topic.title}» (раздел «${sectionTitle}», область «${area.name}») взрослому без специального образования. Верни СТРОГО JSON:
{"summary": "суть простым языком, 4–6 предложений, с одним примером из жизни или известным экспериментом", "points": ["3–5 ключевых тезисов, по одному предложению"], "practice": "как применить или заметить это на этой неделе, 1–2 предложения", "question": "один вопрос для размышления", "related": ["2–3 связанные подтемы"]}
Только реальные факты и названия, только по-русски.`, { json: true, maxTokens: 1200 });
    const j = parseJson(raw); if (!j || !j.summary) throw new Error('Модель ответила не по форме, попробуйте ещё раз');
    return db.add('learnExplore', { areaId: area.id, kind: 'topic', key, section: sectionTitle, title: topic.title, body: String(j.summary).trim().slice(0, 2500), points: (Array.isArray(j.points) ? j.points : []).slice(0, 6).map(x => cut(x, 220)), practice: cut(j.practice, 300), question: cut(j.question, 200), related: (Array.isArray(j.related) ? j.related : []).slice(0, 3).map(x => cut(x, 80)) });
  } finally { busyKeys.delete(area.id + key); emit(); }
}

// ---------- в базу знаний ----------
export function toKb(rec, area) {
  if (rec.kbPageId && db.get('kbPages', rec.kbPageId)) return db.get('kbPages', rec.kbPageId);
  let section = db.all('kbSections').find(s => s.kind !== 'research' && s.name.toLowerCase() === area.name.toLowerCase());
  if (!section) section = db.add('kbSections', { name: area.name, icon: area.icon || '🧠', description: 'Карта области и темы из Обучения', order: db.all('kbSections').length });
  const period = rec.kind === 'period' ? HISTORY_PERIODS.find(p => p.id === rec.periodId) : null;
  const title = rec.kind === 'period' ? `${rec.title}${rec.region && rec.region !== 'Мир' ? ` · ${rec.region}` : ''}` : rec.title;
  const body = [
    period ? `*${period.label}, ${yearLabel(period.from)} — ${yearLabel(period.to)}${rec.region ? `, ${rec.region}` : ''}*` : rec.section ? `*${rec.section}*` : '',
    rec.body ? `# Суть\n${rec.body}` : '',
    (rec.events || []).length ? `# Ключевые события\n${rec.events.map(e => `- **${e.year}** — ${e.text}`).join('\n')}` : '',
    (rec.figures || []).length ? `# Люди и явления\n${rec.figures.map(x => `- ${x}`).join('\n')}` : '',
    (rec.points || []).length ? `# Главное\n${rec.points.map(x => `- ${x}`).join('\n')}` : '',
    rec.why ? `# Почему это важно\n${rec.why}` : '', rec.practice ? `# Как применить\n${rec.practice}` : '',
    rec.question ? `> ${rec.question}` : '', (rec.next || []).length ? `# Разобрать дальше\n${rec.next.map(x => `- ${x}`).join('\n')}` : '',
    '# Мои заметки\n',
  ].filter(Boolean).join('\n\n');
  const page = db.add('kbPages', { sectionId: section.id, title, body, tags: ['обучение', area.name.toLowerCase()], pinned: false });
  db.update('learnExplore', rec.id, { kbPageId: page.id });
  return page;
}
