// Исследования: раздел Базы знаний (kbSections.kind = 'research'), страницы — kbPages с kind 'research' и полями
// { source (ссылка/DOI), authors, year, venue, abstract, fullText, body (разбор моделью + заметки), tags, rating 1|-1|null, status }.
// Текст статьи берётся из вставленного текста, по ссылке через мост (HTML или PDF) или из загруженного файла (PDF/TXT);
// модель раскладывает его на «что проверяли / как / что получилось / что это значит для меня». Новые исследования
// модель подбирает по интересам пользователя: придумывает поисковые запросы → OpenAlex (открытая база научных работ,
// без ключа) → модель отбирает и объясняет, почему это может быть интересно. Подборка хранится в localStorage.
import { db } from './db.js';
import { fetchText, bridgeStatus, probeLocal } from './signals.js';
import { readable } from './signals-ai.js';
import { askPlain, aiReady } from './ai.js';

const SUGGEST_KEY = 'ultimate_research_suggest';
const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.8.69/pdf.min.mjs';
const PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.8.69/pdf.worker.min.mjs';
const MAX_TEXT = 60000;     // сколько текста статьи храним
const MODEL_TEXT = 14000;   // сколько отдаём модели

const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
function parseJson(raw) { const m = String(raw || '').match(/\{[\s\S]*\}/); if (!m) return null; try { return JSON.parse(m[0]); } catch { return null; } }

// ---------- раздел и страницы ----------
export const section = () => db.all('kbSections').find(s => s.kind === 'research') || null;
export function ensureSection() {
  let s = section();
  if (!s) s = db.add('kbSections', { name: 'Исследования', icon: '🔬', kind: 'research', order: db.all('kbSections').length, description: 'Научные исследования: что проверяли, что вышло и что это значит для меня. Модель подбирает новые по моим интересам.' });
  return s;
}
export const pages = () => { const s = section(); return s ? db.where('kbPages', p => p.sectionId === s.id) : []; };
export const isResearchPage = (p) => !!p && (p.kind === 'research' || section()?.id === p.sectionId);
export function interests() { return String(db.settings().researchInterests || '').trim(); }
export const INTERESTS_HINT = 'эксперименты над поведением людей (конформизм, послушание, социальное давление), опыты на животных про обучение и страх (мыши, запахи, условные рефлексы), как добавки и вещества влияют на организм (креатин, кофеин, сон), привычки и здоровье';

// ---------- текст: ссылка, файл, вставка ----------
async function pdfText(buf) {
  const pdfjs = await import(/* @vite-ignore */ PDFJS);
  pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
  const doc = await pdfjs.getDocument({ data: buf }).promise;
  let out = '';
  for (let i = 1; i <= Math.min(doc.numPages, 80); i++) {
    const page = await doc.getPage(i);
    const c = await page.getTextContent();
    let line = '';
    for (const it of c.items) { line += it.str; if (it.hasEOL) line += '\n'; else line += ' '; }
    out += line + '\n';
    if (out.length > MAX_TEXT * 2) break;
  }
  return out.replace(/-\n(?=[a-zа-я])/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}
async function fetchBinary(url) {
  if (bridgeStatus().local === null) await probeLocal();
  if (!bridgeStatus().local) throw new Error('PDF по ссылке загружается только через мост на Mac (start.command). Либо скачайте файл и загрузите его кнопкой «Файл».');
  const r = await fetch(`${bridgeStatus().base}/__fetch/${Date.now().toString(36)}?url=${encodeURIComponent(url)}`, { cache: 'no-store' });
  if (!r.ok) { let msg = `ответ ${r.status}`; try { msg = (await r.json()).error || msg; } catch {} throw new Error(msg); }
  return { buf: await r.arrayBuffer(), type: r.headers.get('content-type') || '' };
}
const isPdfUrl = (u) => /\.pdf(\?|#|$)/i.test(u) || /arxiv\.org\/pdf\//i.test(u);
// Текст по ссылке: HTML → читаемый текст; PDF → через pdf.js. Возвращает { text, title, type }.
export async function textFromUrl(url, { signal } = {}) {
  url = String(url || '').trim();
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  if (/^https?:\/\/(dx\.)?doi\.org\//i.test(url) === false && /^10\.\d{4,}\//.test(url.replace(/^https?:\/\//, ''))) url = 'https://doi.org/' + url.replace(/^https?:\/\//, '');
  if (isPdfUrl(url)) { const { buf } = await fetchBinary(url); return { text: await pdfText(buf), title: '', type: 'pdf' }; }
  const r = await fetchText(url, { signal });
  if (/application\/pdf/i.test(r.type) || r.text.startsWith('%PDF')) { const { buf } = await fetchBinary(r.finalUrl || url); return { text: await pdfText(buf), title: '', type: 'pdf' }; }
  const doc = new DOMParser().parseFromString(r.text, 'text/html');
  const title = (doc.querySelector('meta[name="citation_title"]')?.getAttribute('content') || doc.querySelector('meta[property="og:title"]')?.getAttribute('content') || doc.querySelector('title')?.textContent || '').trim();
  const meta = { authors: [...doc.querySelectorAll('meta[name="citation_author"]')].map(m => m.getAttribute('content')).filter(Boolean).slice(0, 6).join(', '), year: (doc.querySelector('meta[name="citation_publication_date"], meta[name="citation_date"]')?.getAttribute('content') || '').slice(0, 4), venue: doc.querySelector('meta[name="citation_journal_title"]')?.getAttribute('content') || '', abstract: doc.querySelector('meta[name="citation_abstract"], meta[name="description"]')?.getAttribute('content') || '' };
  const text = readable(r.text);
  return { text, title, type: 'html', meta };
}
export async function textFromFile(file) {
  if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') return { text: await pdfText(await file.arrayBuffer()), title: file.name.replace(/\.pdf$/i, ''), type: 'pdf' };
  return { text: await file.text(), title: file.name.replace(/\.(txt|md)$/i, ''), type: 'text' };
}

// ---------- добавление и разбор ----------
export function addResearch({ title, text = '', source = '', authors = '', year = '', venue = '', abstract = '', tags = [], origin = 'manual' }) {
  const s = ensureSection();
  const t = String(text || '').trim().slice(0, MAX_TEXT);
  return db.add('kbPages', { sectionId: s.id, kind: 'research', title: cut(title || abstract || t, 160) || 'Без названия', body: '', tags, pinned: false,
    source, authors, year: String(year || ''), venue, abstract: cut(abstract, 1500), fullText: t, rating: null, status: 'new', origin, analyzed: false });
}
function analysisPrompt(p) {
  const text = p.fullText || p.abstract || '';
  const int = interests();
  return `Ты — научный редактор. Ниже — текст исследования (или его аннотация). Разбери его для пользователя без научного образования${int ? `, интересы пользователя: ${cut(int, 300)}` : ''}. Верни СТРОГО JSON без пояснений:
{
  "title": "название по-русски (переведи, оригинал не нужен)",
  "authors": "авторы, если видны, иначе пусто",
  "year": "год или пусто",
  "what": "что проверяли: гипотеза или вопрос, 1–2 предложения",
  "how": "как проверяли: кто участвовал (люди, мыши…), сколько, что делали, 2–3 предложения",
  "result": "что получилось: главный результат с цифрами, если есть, 2–3 предложения",
  "meaning": "что это значит для обычного человека: 1–3 практичных вывода",
  "caveats": "оговорки: размер выборки, на ком проверяли, конфликт интересов, что не доказано — 1–2 предложения",
  "tags": ["3–5 коротких тегов по-русски: тема, объект (люди/мыши), вещество или метод"],
  "fun": "одна фраза: чем это исследование запоминается или удивляет"
}
Правила: только то, что есть в тексте, ничего не выдумывай; если текста мало (одна аннотация) — заполни, что можно, остальное пусто; пиши просто и коротко.

Название: ${p.title}
Текст:
${cut(text, MODEL_TEXT)}`;
}
const bodyFrom = (a) => [
  a.fun ? `> ${a.fun}` : '',
  a.what ? `# Что проверяли\n${a.what}` : '', a.how ? `# Как\n${a.how}` : '', a.result ? `# Что получилось\n${a.result}` : '',
  a.meaning ? `# Что это значит для меня\n${a.meaning}` : '', a.caveats ? `# Оговорки\n${a.caveats}` : '',
].filter(Boolean).join('\n\n');
const busyIds = new Set();
export const isAnalyzing = (id) => busyIds.has(id);
export async function analyze(id, { signal } = {}) {
  const p = db.get('kbPages', id);
  if (!p || busyIds.has(id)) return null;
  if (!aiReady()) throw new Error('Помощник не подключён');
  if (!(p.fullText || p.abstract)) throw new Error('Нет текста для разбора');
  busyIds.add(id); window.dispatchEvent(new Event('ultimate:research'));
  try {
    const raw = await askPlain(analysisPrompt(p), { json: true, maxTokens: 1400, signal });
    const a = parseJson(raw); if (!a) throw new Error('Модель ответила не по форме, попробуйте ещё раз');
    const notes = (p.body || '').split('\n# Мои заметки\n')[1];
    const body = bodyFrom(a) + (notes ? `\n\n# Мои заметки\n${notes}` : '');
    db.update('kbPages', id, { body, analyzed: true, title: a.title && /[А-Яа-я]/.test(a.title) ? cut(a.title, 160) : p.title, titleOrig: p.titleOrig || (a.title && a.title !== p.title ? p.title : ''),
      authors: p.authors || a.authors || '', year: p.year || String(a.year || ''), tags: [...new Set([...(p.tags || []), ...(Array.isArray(a.tags) ? a.tags.map(t => String(t).toLowerCase().replace(/^#/, '').trim()).filter(Boolean) : [])])].slice(0, 8) });
    return a;
  } finally { busyIds.delete(id); window.dispatchEvent(new Event('ultimate:research')); }
}
export function rate(id, v) { const p = db.get('kbPages', id); if (!p) return; db.update('kbPages', id, { rating: p.rating === v ? null : v, status: 'read' }); }

// ---------- подбор новых исследований ----------
const OA = 'https://api.openalex.org/works';
function abstractOf(inv) { if (!inv) return ''; const arr = []; for (const [w, pos] of Object.entries(inv)) for (const i of pos) arr[i] = w; return arr.filter(Boolean).join(' '); }
export async function searchWorks(q, { limit = 6, signal } = {}) {
  const url = `${OA}?search=${encodeURIComponent(q)}&per-page=${limit}&filter=has_abstract:true,type:article&select=id,title,publication_year,cited_by_count,doi,primary_location,authorships,abstract_inverted_index`;
  const r = await fetchText(url, { signal });
  const j = JSON.parse(r.text);
  return (j.results || []).map(w => ({ id: w.id, title: w.title || '', year: w.publication_year, cited: w.cited_by_count || 0, url: w.doi || w.primary_location?.landing_page_url || w.id,
    authors: (w.authorships || []).slice(0, 3).map(a => a.author?.display_name).filter(Boolean).join(', '), venue: w.primary_location?.source?.display_name || '', abstract: cut(abstractOf(w.abstract_inverted_index), 900) }));
}
export function suggestions() { try { return JSON.parse(localStorage.getItem(SUGGEST_KEY) || 'null'); } catch { return null; } }
function saveSuggestions(obj) { try { localStorage.setItem(SUGGEST_KEY, JSON.stringify(obj)); } catch {} }
export function dismissSuggestion(id) {
  const s = suggestions(); if (s) { s.items = (s.items || []).filter(x => x.id !== id); saveSuggestions(s); }
  const d = Array.isArray(db.settings().researchDismissed) ? db.settings().researchDismissed : [];
  db.setSettings({ researchDismissed: [...new Set([...d, id])].slice(-300) });
}
export function removeSuggestion(id) { const s = suggestions(); if (s) { s.items = (s.items || []).filter(x => x.id !== id); saveSuggestions(s); } }
export const suggestStale = (days = 3) => { const s = suggestions(); return !s || Date.now() - new Date(s.at).getTime() > days * 86400000; };
let suggestBusy = false, suggestStep = '';
export const isSuggesting = () => suggestBusy;
export const suggestStatus = () => suggestStep;
function profile() {
  const mine = pages();
  const liked = mine.filter(p => p.rating === 1).map(p => p.title);
  const disliked = mine.filter(p => p.rating === -1).map(p => p.title);
  const tags = [...new Set(mine.flatMap(p => p.tags || []))].slice(0, 20);
  return { interests: interests() || INTERESTS_HINT, liked: liked.slice(-8), disliked: disliked.slice(-6), tags, titles: mine.slice(-10).map(p => p.title) };
}
export async function suggest({ signal, onStep } = {}) {
  if (suggestBusy) return null;
  if (!aiReady()) throw new Error('Помощник не подключён');
  suggestBusy = true; const step = (s) => { suggestStep = s; onStep?.(s); window.dispatchEvent(new Event('ultimate:research')); };
  try {
    const pr = profile();
    step('придумываю, что искать…');
    const qraw = await askPlain(`Пользователь коллекционирует научные исследования, которые ему интересны. Его интересы: ${pr.interests}.
${pr.liked.length ? `Понравившиеся исследования: ${pr.liked.map(t => `«${cut(t, 80)}»`).join('; ')}.\n` : ''}${pr.disliked.length ? `Не понравились: ${pr.disliked.map(t => `«${cut(t, 80)}»`).join('; ')}.\n` : ''}${pr.tags.length ? `Теги коллекции: ${pr.tags.join(', ')}.\n` : ''}
Придумай 7 разных поисковых запросов на английском для базы научных статей (OpenAlex): конкретные, 3–7 слов, про известные или любопытные эксперименты и эффекты (например «Asch conformity experiment replication», «caffeine sleep randomized trial», «fear conditioning odor mice»). Охвати разные интересы, не повторяй одну тему. Верни СТРОГО JSON: {"queries":[{"q":"...","why":"одной фразой по-русски, почему это может быть интересно пользователю"}]}`, { json: true, maxTokens: 700, signal });
    const qs = (parseJson(qraw)?.queries || []).map(x => ({ q: String(x.q || '').trim(), why: String(x.why || '') })).filter(x => x.q).slice(0, 7);
    if (!qs.length) throw new Error('Модель не придумала запросы, попробуйте ещё раз');
    const dismissed = new Set(Array.isArray(db.settings().researchDismissed) ? db.settings().researchDismissed : []);
    const have = new Set(pages().map(p => p.source).filter(Boolean));
    const found = new Map();
    for (const [i, x] of qs.entries()) {
      step(`ищу статьи ${i + 1} из ${qs.length}…`);
      try { for (const w of await searchWorks(x.q, { limit: 6, signal })) if (!found.has(w.id) && !dismissed.has(w.id) && !have.has(w.url) && w.abstract) found.set(w.id, { ...w, query: x.q, why: x.why }); }
      catch (e) { console.warn('openalex', x.q, e); }
    }
    const cands = [...found.values()].sort((a, b) => b.cited - a.cited).slice(0, 24);
    if (!cands.length) throw new Error('Ничего не нашлось — проверьте связь или измените интересы');
    step('отбираю лучшие…');
    const praw = await askPlain(`Интересы пользователя: ${pr.interests}. Ниже — найденные научные статьи (номер, год, цитирования, название, аннотация). Выбери до 8 самых интересных и разных по теме для этого пользователя; предпочитай понятные эксперименты с ясным результатом. Для каждой верни по-русски: название (переведи на русский), суть в 1–2 предложениях (что проверяли и что вышло, по аннотации, без выдумок) и почему это может быть интересно пользователю.
Верни СТРОГО JSON: {"picks":[{"n":1,"orig":"точное оригинальное название статьи","title":"название по-русски","gist":"…","why":"…"}]}

Статьи:
${cands.map((c, i) => `${i + 1}. (${c.year || '—'}, цит. ${c.cited}) ${cut(c.title, 150)}\n   ${cut(c.abstract, 500)}`).join('\n')}`, { json: true, maxTokens: 1800, signal });
    const picks = parseJson(praw)?.picks || [];
    const items = [];
    // Локальная модель иногда путает номера: сверяем по оригинальному названию и берём статью, которая совпадает лучше
    const words = (t) => new Set(String(t || '').toLowerCase().replace(/[^a-zа-я0-9 ]+/gi, ' ').split(/\s+/).filter(w => w.length > 3));
    const overlap = (a, b) => { const A = words(a), B = words(b); if (!A.size || !B.size) return 0; let n = 0; for (const w of A) if (B.has(w)) n++; return n / Math.min(A.size, B.size); };
    for (const p of picks) {
      let c = cands[Number(p.n) - 1];
      if (p.orig) { let best = null, bs = 0; for (const x of cands) { const sc = overlap(p.orig, x.title); if (sc > bs) { bs = sc; best = x; } } if (best && bs >= 0.5 && (!c || overlap(p.orig, c.title) < bs)) c = best; else if (c && overlap(p.orig, c.title) < 0.3 && bs < 0.5) continue; }
      if (!c || items.some(x => x.id === c.id)) continue;
      items.push({ ...c, titleRu: String(p.title || '').trim() || c.title, gist: String(p.gist || ''), why: String(p.why || c.why || '') });
    }
    if (!items.length) for (const c of cands.slice(0, 6)) items.push({ ...c, titleRu: c.title, gist: cut(c.abstract, 240), why: c.why });
    const rec = { at: new Date().toISOString(), queries: qs, items };
    saveSuggestions(rec);
    return rec;
  } finally { suggestBusy = false; suggestStep = ''; window.dispatchEvent(new Event('ultimate:research')); }
}
// Сохранить подсказку в коллекцию (с аннотацией; полный текст можно подтянуть позже по ссылке).
export function saveSuggestion(id) {
  const s = suggestions(); const it = (s?.items || []).find(x => x.id === id); if (!it) return null;
  const p = addResearch({ title: it.titleRu || it.title, source: it.url, authors: it.authors, year: it.year, venue: it.venue, abstract: it.abstract, origin: 'suggested', tags: [] });
  db.update('kbPages', p.id, { titleOrig: it.title, body: it.gist ? `> ${it.why || ''}\n\n# Суть (по аннотации)\n${it.gist}` : '' });
  removeSuggestion(id);
  return p;
}
