// Сигналы и модель: разметка новостей (тема, важность, повторы), краткий пересказ статьи, сводки за день и неделю,
// утренний автозапуск. Работает пачками и с ограничением по размеру, чтобы влезать в контекст локальной модели.
import { db } from './db.js';
import { items, sources, activeSources, topics, untagged, applyTags, isPrimary, focusTerms, votedExamples, digestInput, digestPrompt, saveDigest, todayDigest, weekDigest, fetchText, cleanDigest, refreshAll, staleFor, isRefreshing, untranslated } from './signals.js';
import { askPlain, aiReady, aiProvider } from './ai.js';
import { today } from './ui.js';

const BATCH = 20;
let busy = false, progress = null;
export const isTagging = () => busy;
export const tagProgress = () => progress;

const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

function prompt(batch, known, srcName) {
  const list = topics();
  const focus = String(db.settings().signalsFocus || '').trim();
  const ex = votedExamples(8);
  return `Ты — редактор новостной ленты. Темы: ${list.join(', ')}.
Для каждой новой записи определи:
- topic — одна тема из списка (если не подходит ни одна — «${list.includes('Другое') ? 'Другое' : list[list.length - 1]}»);
- importance — 3: важно знать сегодня (законы и решения регуляторов, крупные сделки и смены руководства, события, меняющие рынок или работу пользователя${focus ? ', а также всё, что прямо касается интересов пользователя' : ''}), 2: полезно знать, 1: фон — скидки, обзоры гаджетов, развлечения, мелкие апдейты, реклама; «важно» ставь не больше чем четверти записей;
- dup — если запись рассказывает о том же событии, что другая: номер новой записи (число) или код известной («E3»); иначе null. Повтор — это то же событие, а не просто та же тема.
${focus ? `\nИнтересы пользователя (что важно в первую очередь): ${focus}.` : ''}${ex.up.length ? `\nПримеры записей, которые пользователь отметил полезными:\n${ex.up.map(i => `- ${cut(i.title, 110)}`).join('\n')}` : ''}${ex.down.length ? `\nПримеры записей, которые пользователь отметил НЕполезными (похожее ставь в фон):\n${ex.down.map(i => `- ${cut(i.title, 110)}`).join('\n')}` : ''}

${known.length ? `Уже известные записи (для поиска повторов):\n${known.map((k, i) => `E${i + 1}. ${cut(k.title, 120)}`).join('\n')}\n\n` : ''}Новые записи:
${batch.map((it, i) => `${i + 1}. [${cut(srcName(it.sourceId), 25)}] ${cut(it.title, 140)}${it.summary && it.summary !== it.title ? ` — ${cut(it.summary, 160)}` : ''}`).join('\n')}

Верни СТРОГО JSON без пояснений: {"items":[{"n":1,"topic":"…","importance":2,"dup":null}, …]} — по одному объекту на каждую новую запись.`;
}

function parse(raw) {
  const m = String(raw || '').match(/\{[\s\S]*\}/); if (!m) return null;
  try { const j = JSON.parse(m[0]); return Array.isArray(j.items) ? j.items : Array.isArray(j) ? j : null; } catch { return null; }
}

// Размечает все неразмеченные записи. onProgress({ done, total }).
export async function tagNew({ onProgress, signal, limit = 200 } = {}) {
  if (busy || !aiReady()) return null;
  const todo = untagged().sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, limit);
  if (!todo.length) return { done: 0 };
  busy = true; progress = { done: 0, total: todo.length };
  window.dispatchEvent(new Event('ultimate:signals'));
  const srcMap = new Map(sources().map(s => [s.id, s.name]));
  const srcName = (id) => srcMap.get(id) || '?';
  const since = new Date(Date.now() - 3 * 86400000).toISOString();
  let done = 0, errors = 0;
  try {
    for (let i = 0; i < todo.length; i += BATCH) {
      if (signal?.aborted) break;
      const batch = todo.slice(i, i + BATCH);
      const known = items().filter(x => x.tagged && isPrimary(x) && String(x.date) >= since && !batch.includes(x)).sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 40);
      try {
        const raw = await askPlain(prompt(batch, known, srcName), { json: true, maxTokens: 1800, signal });
        const rows = parse(raw) || [];
        const map = {};
        for (const r of rows) {
          const it = batch[Number(r.n) - 1]; if (!it) continue;
          let dupOf = null;
          if (typeof r.dup === 'string' && /^E\d+$/i.test(r.dup.trim())) dupOf = known[Number(r.dup.trim().slice(1)) - 1]?.id || null;
          else if (r.dup != null && r.dup !== '' && Number(r.dup) > 0) { const other = batch[Number(r.dup) - 1]; if (other && other.id !== it.id) dupOf = other.id; }
          map[it.id] = { topic: r.topic, importance: r.importance, dupOf };
        }
        // Внутри пачки: если A→B и B→A, оставляем более раннюю как основную
        for (const [id, r] of Object.entries(map)) if (r.dupOf && map[r.dupOf]?.dupOf === id) { const a = db.get('signalItems', id), b = db.get('signalItems', r.dupOf); if (String(a.date) <= String(b.date)) r.dupOf = null; else map[r.dupOf].dupOf = null; }
        for (const it of batch) if (!map[it.id]) map[it.id] = { topic: '', importance: 2, dupOf: null };
        applyTags(map);
      } catch (e) { if (e.name === 'AbortError') break; errors++; console.warn('tagNew batch failed', e); if (errors > 2) break; }
      done += batch.length; progress = { done, total: todo.length }; onProgress?.(progress);
      window.dispatchEvent(new Event('ultimate:signals'));
    }
  } finally { busy = false; progress = null; window.dispatchEvent(new Event('ultimate:signals')); }
  return { done, errors };
}

// ---------- перевод ----------
// Записи не на русском переводятся пачками: заголовок и анонс → titleRu/summaryRu. Оригинал остаётся в title/summary.
const TR_BATCH = 6;   // маленькие пачки: первые переводы появляются быстрее
let trBusy = false, trProgress = null;
export const isTranslating = () => trBusy;
export const translateProgress = () => trProgress;
function trPrompt(batch) {
  return `Переведи на русский заголовки и анонсы новостей. Переводи точно и естественно, как редактор делового издания: названия компаний, регуляторов, продуктов и аббревиатуры (UKGC, AUSTRAC, iGaming) оставляй как есть, суммы и даты сохраняй. Анонс не сокращай и не дополняй; если в анонсе есть служебный хвост вроде «The post … appeared first on …», его не переводи, а убери.

Записи:
${batch.map((it, i) => `${i + 1}. TITLE: ${cut(it.title, 200)}\n   SUMMARY: ${it.summary && it.summary !== it.title ? cut(it.summary, 420) : ''}`).join('\n')}

Верни СТРОГО JSON без пояснений: {"items":[{"n":1,"title":"…","summary":"…"}, …]} — по одному объекту на каждую запись; если анонса не было, summary оставь пустой строкой.`;
}
// Без модели (на телефоне) переводим через Google Переводчик: по одному запросу на заголовок и анонс, без ключа.
const GT = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=ru&dt=t&q=';
const stripTail = (t) => String(t || '').replace(/\s*The post .{0,200}? appeared first on .{0,120}?(\.|$)/i, '').replace(/\s*Read more.*$/i, '').trim();
export async function gtranslate(text, signal) {
  const t = stripTail(text); if (!t) return '';
  const r = await fetch(GT + encodeURIComponent(t.slice(0, 1500)), { signal, cache: 'no-store' });
  if (!r.ok) throw new Error(`переводчик ответил ${r.status}`);
  const j = await r.json();
  return (j?.[0] || []).map(x => x?.[0] || '').join('').trim();
}
export const canTranslate = () => db.settings().signalsTranslate !== false && (aiReady() || db.settings().signalsTranslateWeb !== false);
export const translateMode = () => aiReady() ? 'model' : db.settings().signalsTranslateWeb !== false ? 'web' : null;
export async function translateNew({ onProgress, signal, limit = 80 } = {}) {
  if (trBusy || !canTranslate()) return null;
  if (!aiReady()) return translateWeb({ onProgress, signal, limit });
  const todo = untranslated().sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, limit);
  if (!todo.length) return { done: 0 };
  trBusy = true; trProgress = { done: 0, total: todo.length };
  window.dispatchEvent(new Event('ultimate:signals'));
  let done = 0, errors = 0;
  try {
    for (let i = 0; i < todo.length; i += TR_BATCH) {
      if (signal?.aborted) break;
      const batch = todo.slice(i, i + TR_BATCH);
      try {
        const raw = await askPlain(trPrompt(batch), { json: true, maxTokens: 2200, signal });
        const rows = parse(raw) || [];
        const seen = new Set();
        for (const r of rows) {
          const it = batch[Number(r.n) - 1]; if (!it || seen.has(it.id)) continue; seen.add(it.id);
          const title = String(r.title || '').trim(), summary = String(r.summary || '').trim();
          if (!title) continue;
          db.update('signalItems', it.id, { translated: true, titleRu: cut(title, 220), summaryRu: summary && summary !== title ? cut(summary, 520) : '' });
        }
        for (const it of batch) if (!seen.has(it.id)) db.update('signalItems', it.id, { translated: true });   // модель пропустила — не пробовать бесконечно
      } catch (e) { if (e.name === 'AbortError') break; errors++; console.warn('translate batch failed', e); if (errors > 2) break; }
      done += batch.length; trProgress = { done, total: todo.length }; onProgress?.(trProgress);
      window.dispatchEvent(new Event('ultimate:signals'));
    }
  } finally { trBusy = false; trProgress = null; window.dispatchEvent(new Event('ultimate:signals')); }
  return { done, errors };
}

async function translateWeb({ onProgress, signal, limit = 60 } = {}) {
  const todo = untranslated().sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, limit);
  if (!todo.length) return { done: 0 };
  trBusy = true; trProgress = { done: 0, total: todo.length };
  window.dispatchEvent(new Event('ultimate:signals'));
  let done = 0, errors = 0;
  try {
    for (const it of todo) {
      if (signal?.aborted) break;
      try {
        const title = await gtranslate(it.title, signal);
        const summary = it.summary && it.summary !== it.title ? await gtranslate(it.summary, signal) : '';
        if (!title) throw new Error('пустой перевод');
        db.update('signalItems', it.id, { translated: true, titleRu: cut(title, 220), summaryRu: summary && summary !== title ? cut(summary, 520) : '', translatedBy: 'web' });
      } catch (e) { if (e.name === 'AbortError') break; errors++; console.warn('web translate failed', e); if (errors > 4) break; }
      done++; if (done % 3 === 0) { trProgress = { done, total: todo.length }; onProgress?.(trProgress); window.dispatchEvent(new Event('ultimate:signals')); }
    }
  } finally { trBusy = false; trProgress = null; window.dispatchEvent(new Event('ultimate:signals')); }
  return { done, errors };
}

// ---------- фоновая работа на устройстве с моделью ----------
// Пока приложение открыто на Mac: новые записи (в том числе пришедшие синхронизацией с телефона) размечаются и
// переводятся сами, а раз в полчаса обновляется лента. На телефоне без модели — только перевод через Google.
let watchStarted = false;
export function startSignalsWatch() {
  if (watchStarted) return; watchStarted = true;
  let tm = null;
  const tick = async () => {
    const s = db.settings();
    if (!activeSources().length) return;
    try {
      if (aiReady() && s.signalsAutoTag !== false && untagged().length && !busy) await tagNew({ limit: 60 });
      if (canTranslate() && untranslated().length && !trBusy) await translateNew({ limit: 60 });
    } catch (e) { console.warn('signals watch', e); }
  };
  db.subscribe((col) => { if (col === 'signalItems' || col === '*') { clearTimeout(tm); tm = setTimeout(tick, 15000); } });
  setInterval(async () => { if (activeSources().length && staleFor(30 * 60 * 1000) && !isRefreshing() && (aiReady() || canTranslate())) { try { await refreshAll(); } catch {} } await tick(); }, 30 * 60 * 1000);
  setTimeout(tick, 12000);
}

// Полный текст статьи для чтения в карточке (не сохраняется в базу; живёт в памяти страницы).
export async function fullText(item, { signal } = {}) {
  if (!item?.link) throw new Error('У записи нет ссылки');
  if (/^https:\/\/t\.me\//.test(item.link)) return item.summary || item.title;
  const r = await fetchText(item.link, { signal });
  const text = /html/i.test(r.type) || /<html|<body|<p[\s>]/i.test(r.text.slice(0, 4000)) ? readable(r.text) : r.text;
  const t = String(text || '').trim();
  if (t.length < 200) throw new Error('На странице не нашлось текста статьи — откройте её по ссылке');
  return t.slice(0, 40000);
}
// Перевод длинного текста: через Google по абзацам (быстро); моделью — только если Google-перевод выключен в настройках
export async function translateLong(text, { signal, onPart } = {}) {
  const paras = String(text).split(/\n+/).map(x => x.trim()).filter(Boolean);
  const chunks = []; let cur = '';
  for (const p of paras) { if ((cur + '\n' + p).length > 1400 && cur) { chunks.push(cur); cur = p; } else cur = cur ? cur + '\n' + p : p; }
  if (cur) chunks.push(cur);
  const out = [];
  for (const c of chunks.slice(0, 20)) {
    if (signal?.aborted) break;
    // Длинный текст локальная модель переводит минутами, поэтому по умолчанию — Google (секунда на кусок); модель — только если Google выключен
    const ru = db.settings().signalsTranslateWeb === false && aiReady()
      ? String(await askPlain(`Переведи на русский точно и естественно, сохраняя абзацы, названия компаний и цифры. Верни только перевод.\n\n${c}`, { signal, maxTokens: 1500 }) || '').trim()
      : await gtranslate(c, signal);
    out.push(ru); onPart?.(out.join('\n\n'));
  }
  return out.join('\n\n');
}

// ---------- пересказ статьи ----------
// Загружает страницу по ссылке через мост, вытаскивает читаемый текст и просит модель пересказать в трёх строках.
const briefBusy = new Set();
export const isBriefing = (id) => briefBusy.has(id);
export function readable(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const sel of ['script', 'style', 'noscript', 'nav', 'header', 'footer', 'aside', 'form', 'iframe', 'svg', '[role=navigation]', '.share', '.comments', '.related']) doc.querySelectorAll(sel).forEach(n => n.remove());
  // Кандидаты на «тело статьи»: берём тот, где больше осмысленных абзацев (на лендингах <article> бывает пустым)
  const roots = [doc.querySelector('[itemprop=articleBody]'), doc.querySelector('article'), doc.querySelector('main'), doc.querySelector('.post, .entry-content, .article, .content, .article-body'), doc.body].filter(Boolean);
  let best = '';
  for (const root of roots) {
    const paras = [...root.querySelectorAll('p, h1, h2, h3, li, blockquote')].map(n => (n.textContent || '').replace(/\s+/g, ' ').trim()).filter(t => t.length > 30);
    const text = paras.join('\n');
    if (text.length > best.length) best = text;
    if (best.length >= 1500) break;
  }
  if (best.length < 300) { const all = (doc.body?.textContent || '').replace(/\s+/g, ' ').trim(); if (all.length > best.length) best = all; }
  return best;
}
export async function brief(id, { signal, maxChars = 7000 } = {}) {
  const it = db.get('signalItems', id);
  if (!it || !it.link || briefBusy.has(id)) return null;
  if (!aiReady()) throw new Error('Помощник не подключён');
  briefBusy.add(id); window.dispatchEvent(new Event('ultimate:signals'));
  try {
    let text = '';
    if (/^https:\/\/t\.me\//.test(it.link)) text = it.summary || it.title;      // пост Telegram: весь текст уже в записи
    else {
      const r = await fetchText(it.link, { signal });
      text = /html/i.test(r.type) || /<html|<body|<p[\s>]/i.test(r.text.slice(0, 4000)) ? readable(r.text) : r.text;
    }
    text = String(text || '').trim();
    if (text.length < 200 && (it.summary || '').length > text.length) text = it.summary;
    if (!text) throw new Error('Не удалось прочитать текст статьи');
    text = text.slice(0, maxChars);
    const out = await askPlain(`Перескажи статью по-русски ровно в трёх коротких строках (каждая — одно предложение, без списков, заголовков и вступлений): 1) что произошло, 2) детали и цифры, 3) почему это важно или что будет дальше. Только факты из текста, ничего не выдумывай. Если это не статья, а список или реклама — скажи одной строкой, что там.\n\nЗаголовок: ${it.title}\nТекст:\n${text}`, { signal, maxTokens: 400 });
    const res = String(out || '').trim();
    if (!res) throw new Error('Пустой ответ модели');
    db.update('signalItems', id, { brief: res, briefAt: new Date().toISOString(), read: true });
    return res;
  } finally { briefBusy.delete(id); window.dispatchEvent(new Event('ultimate:signals')); }
}

// ---------- сводки ----------
let digestBusyKind = null;
export const digestBusy = () => digestBusyKind;
// Сводка за день (weekly=false) или неделю. onText — поток текста для отрисовки. Возвращает { text, items } или null, если нечего собирать.
// markRead — отметить записи сводки прочитанными (только когда сводку собрали вручную; утренняя сводка ленту не трогает).
export async function makeDigest({ weekly = false, signal, onText, minItems = 1, markRead = false } = {}) {
  if (digestBusyKind || !aiReady()) return null;
  const s = db.settings();
  const input = weekly ? digestInput({ hours: 168, limit: 70, maxChars: 14000 }) : digestInput({ hours: Number(s.signalsHours) || 24 });
  if (input.items.length < minItems) return null;
  digestBusyKind = weekly ? 'week' : 'day'; window.dispatchEvent(new Event('ultimate:signals'));
  let draft = '';
  try {
    const raw = await askPlain(digestPrompt(input.text, { focus: s.signalsFocus || '', name: s.name || '', weekly }), { signal, maxTokens: weekly ? 1800 : 1500, onText: (tx) => { draft += tx; onText?.(draft); } });
    const text = cleanDigest(raw);
    const rec = { text, itemIds: input.items.map(i => i.id), provider: aiProvider(), period: input.period, kind: weekly ? 'week' : 'day' };
    saveDigest(rec);
    if (!weekly && markRead) for (const i of input.items) if (!i.read) db.update('signalItems', i.id, { read: true });
    return { text, items: input.items };
  } catch (e) {
    if (e.name === 'AbortError' && draft.trim()) { saveDigest({ text: cleanDigest(draft.trim()), itemIds: input.items.map(i => i.id), provider: aiProvider(), period: input.period, kind: weekly ? 'week' : 'day' }); return { text: draft.trim(), items: input.items }; }
    throw e;
  } finally { digestBusyKind = null; window.dispatchEvent(new Event('ultimate:signals')); }
}

// ---------- утренний запуск ----------
// При первом открытии за день (на любом устройстве, где доступна модель): обновить ленты, если давно не обновлялись,
// разметить новое, собрать сводку дня, а по понедельникам — и обзор недели. Повторно за день не запускается.
const AUTO_KEY = 'ultimate_signals_auto';
function autoState() { try { return JSON.parse(localStorage.getItem(AUTO_KEY) || 'null') || {}; } catch { return {}; } }
function setAuto(patch) { try { localStorage.setItem(AUTO_KEY, JSON.stringify({ ...autoState(), ...patch })); } catch {} }
let morningBusy = false;
export const isMorningRun = () => morningBusy;
export async function morningRun() {
  const s = db.settings();
  if (morningBusy || s.signalsAutoDigest === false || !activeSources().length || !aiReady()) return null;
  const d = today();
  const st = autoState();
  if (st.day === d && (todayDigest() || st.failed >= 2)) return null;   // уже есть сводка на сегодня или две неудачи подряд
  morningBusy = true;
  try {
    if (staleFor() && !isRefreshing()) await refreshAll();
    if (s.signalsAutoTag !== false && untagged().length) await tagNew({ limit: 120 });
    if (s.signalsTranslate !== false && untranslated().length) await translateNew({ limit: 80 });
    let made = null;
    if (!todayDigest()) made = await makeDigest({ minItems: 3 });
    if (s.signalsWeekly !== false && !weekDigest() && new Date().getDay() === 1) await makeDigest({ weekly: true, minItems: 8 }).catch(e => console.warn('weekly digest', e));
    setAuto({ day: d, at: new Date().toISOString(), failed: 0 });
    return made;
  } catch (e) {
    console.warn('morningRun', e);
    setAuto({ day: d, failed: (st.day === d ? st.failed || 0 : 0) + 1 });
    return null;
  } finally { morningBusy = false; window.dispatchEvent(new Event('ultimate:signals')); }
}
// Планировщик: пробует после загрузки и при появлении модели (Ollama отвечает не сразу).
export function scheduleMorningRun() {
  let tries = 0;
  const attempt = () => { if (tries++ > 6) return; if (aiReady()) morningRun(); else setTimeout(attempt, 20000); };
  setTimeout(attempt, 5000);
  window.addEventListener('ultimate:ai', () => { if (aiReady()) morningRun(); });
}
