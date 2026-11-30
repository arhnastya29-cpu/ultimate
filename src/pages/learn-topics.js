// Блок «Темы для разбора» во вкладке Обучение (и «Тема дня» на главной): карточки тем от модели.
import { db } from '../db.js';
import { esc, icon, toast, on, fmtDate, plural } from '../ui.js';
import { addNote } from '../model.js';
import { aiReady, aiLabel } from '../ai.js';
import * as L from '../learn-ai.js';
import { addResearch } from '../research.js';

const open = new Set();
let showDone = false;
const STATUS = { new: ['новая', ''], saved: ['отложена', 'accent'], done: ['разобрана', 'good'], skip: ['не интересно', ''] };

export function topicCard(t, { compact = false } = {}) {
  const isOpen = open.has(t.id) && !compact;
  const [sl, sc] = STATUS[t.status] || STATUS.new;
  return `<div class="card lt-card ${t.status === 'skip' ? 'is-skip' : ''} ${t.status === 'done' ? 'is-done' : ''}" data-id="${esc(t.id)}">
    <div class="row between top" style="gap:8px">
      <div class="row wrap" style="gap:6px">${t.area ? `<span class="tag">${esc(t.area)}</span>` : ''}<span class="pill ${sc}">${sl}</span>${t.rating === 1 ? `<span class="tag good">${icon('star')} интересно</span>` : ''}</div>
      <span class="tiny faint" style="white-space:nowrap">${esc(fmtDate(t.date || (t.createdAt || '').slice(0, 10)))}</span>
    </div>
    <button type="button" class="lt-title" data-action="lt-toggle" data-id="${esc(t.id)}">${esc(t.title)}</button>
    ${t.why ? `<div class="small lt-why">${icon('zap')} ${esc(t.why)}</div>` : ''}
    ${isOpen || compact ? `<div class="small lt-gist">${esc(t.gist || '')}</div>` : ''}
    ${isOpen && (t.questions || []).length ? `<div class="tiny muted" style="margin-top:8px">Вопросы для размышления</div><ol class="lt-q">${t.questions.map(q => `<li>${esc(q)}</li>`).join('')}</ol>` : ''}
    ${isOpen && (t.links || []).length ? `<div class="tiny muted" style="margin-top:8px">Почитать</div><div class="lt-links">${t.links.map((l, i) => `<div class="lt-link"><a href="${esc(l.url)}" target="_blank" rel="noopener">${icon(l.kind === 'wiki' ? 'book' : 'flask')} ${esc(l.title)}</a>${l.year ? ` <span class="tiny faint">${l.year}${l.cited ? ` · цит. ${l.cited}` : ''}</span>` : ''}${l.note ? `<div class="tiny muted">${esc(l.note)}</div>` : ''}${l.kind === 'paper' ? `<button type="button" class="link tiny" data-action="lt-research" data-id="${esc(t.id)}" data-i="${i}">в исследования</button>` : ''}</div>`).join('')}</div>` : ''}
    <div class="row wrap" style="gap:6px;margin-top:8px;align-items:center">
      ${compact ? `<a class="chip xs" href="#/kb?tab=learning">${icon('book')} разобрать</a>` : `<button type="button" class="chip xs" data-action="lt-toggle" data-id="${esc(t.id)}">${isOpen ? 'свернуть' : 'раскрыть'}</button>`}
      <button type="button" class="chip xs ${t.rating === 1 ? 'active good' : ''}" data-action="lt-rate" data-v="1" data-id="${esc(t.id)}" title="Таких тем хочу больше">${icon('star')} интересно</button>
      <button type="button" class="chip xs ${t.status === 'skip' ? 'active' : ''}" data-action="lt-rate" data-v="-1" data-id="${esc(t.id)}" title="Не предлагать похожее">не интересно</button>
      ${t.status !== 'done' ? `<button type="button" class="chip xs" data-action="lt-status" data-status="done" data-id="${esc(t.id)}" title="Разобрала тему">${icon('check')} разобрано</button>` : `<button type="button" class="chip xs" data-action="lt-status" data-status="new" data-id="${esc(t.id)}">вернуть</button>`}
      ${t.kbPageId && db.get('kbPages', t.kbPageId) ? `<a class="chip xs active good" href="#/kb?page=${esc(t.kbPageId)}" title="Открыть страницу в базе знаний">${icon('folder')} в базе знаний</a>` : `<button type="button" class="chip xs" data-action="lt-kb" data-id="${esc(t.id)}" title="Сделать страницу в базе знаний: объяснение, вопросы, ссылки">${icon('folder')} в базу знаний</button>`}
      <button type="button" class="chip xs" data-action="lt-note" data-id="${esc(t.id)}" title="Сохранить объяснение и вопросы в заметки">${icon('pen')} в заметки</button>
      <button type="button" class="chip xs ncard-del" data-action="lt-del" data-id="${esc(t.id)}" style="margin-left:auto">${icon('trash')}</button>
    </div>
  </div>`;
}

export function topicsView() {
  const s = db.settings();
  const all = L.topics();
  const list = showDone ? all : all.filter(t => t.status !== 'done' && t.status !== 'skip');
  const hidden = all.length - list.length;
  const busy = L.isSuggesting();
  return `<div class="card" data-block="lt-head" data-block-title="Темы для разбора">
    <div class="section-title"><h2>${icon('brain')} Темы для разбора</h2><span class="tiny muted">${busy ? esc(L.suggestStep()) : aiReady() ? esc(aiLabel()) : 'модель доступна на Mac'}</span></div>
    <div class="tiny muted" style="margin-bottom:8px">Модель на Mac каждый день подбирает новые темы по вашим областям обучения и оценкам: что это, почему вам, вопросы и что почитать. Оценки «интересно / не интересно» делают подбор точнее.</div>
    <textarea class="input" data-lt-interests rows="2" placeholder="Что ещё интересно: когнитивные искажения, теория игр, нейробиология привычек, эмпатия и переговоры…">${esc(s.learnInterests || '')}</textarea>
    <div class="row wrap" style="gap:8px;margin-top:10px;align-items:center">
      ${aiReady() ? `<button type="button" class="btn sm" data-action="lt-suggest" ${busy ? 'disabled' : ''}>${icon('zap')} ${busy ? 'Подбираю…' : 'Подобрать темы'}</button>` : ''}
      <label class="row tiny muted" style="gap:6px"><input type="checkbox" data-lt-auto ${s.learnAutoTopics !== false ? 'checked' : ''}> подбирать каждый день самой</label>
      <label class="row tiny muted" style="gap:6px">по <select class="input" data-lt-n style="width:auto;padding:4px 8px">${[1, 2, 3, 5].map(v => `<option value="${v}" ${Number(s.learnTopicsPerDay) === v ? 'selected' : ''}>${v}</option>`).join('')}</select> темы</label>
    </div>
  </div>
  ${list.length ? `<div class="stack tight" data-block="lt-list" data-block-title="Темы">${list.map(t => topicCard(t)).join('')}</div>` : `<div class="card tiny muted" style="text-align:center">${busy ? 'Подбираю первые темы…' : all.length ? 'Все темы разобраны или отложены' : 'Тем пока нет: нажмите «Подобрать темы» на Mac или подождите утреннего подбора'}</div>`}
  ${hidden ? `<div style="text-align:center;margin-top:8px"><button type="button" class="link" data-action="lt-showdone">${showDone ? 'скрыть разобранные и неинтересные' : `показать разобранные и неинтересные · ${hidden}`}</button></div>` : ''}`;
}

// Тема → страница базы знаний в разделе по её области (раздел создаётся при первой теме этой области).
export function topicToKb(t) {
  if (t.kbPageId && db.get('kbPages', t.kbPageId)) return db.get('kbPages', t.kbPageId);
  const areaName = (t.area || 'Темы для разбора').trim();
  let section = db.all('kbSections').find(s => s.kind !== 'research' && s.name.toLowerCase() === areaName.toLowerCase());
  if (!section) section = db.add('kbSections', { name: areaName, icon: '🧠', description: 'Темы, предложенные моделью в Обучении', order: db.all('kbSections').length });
  const body = [
    t.why ? `> ${t.why}` : '',
    t.gist ? `# Суть\n${t.gist}` : '',
    (t.questions || []).length ? `# Вопросы для размышления\n${t.questions.map(q => `- ${q}`).join('\n')}` : '',
    (t.links || []).length ? `# Почитать\n${t.links.map(l => `- ${l.title}${l.year ? ` (${l.year})` : ''}: ${l.url}`).join('\n')}` : '',
    '# Мои заметки\n',
  ].filter(Boolean).join('\n\n');
  const page = db.add('kbPages', { sectionId: section.id, title: t.title, body, tags: ['обучение', ...(t.area ? [t.area.toLowerCase()] : [])], pinned: false, fromTopicId: t.id });
  db.update('learnTopics', t.id, { kbPageId: page.id, status: t.status === 'new' ? 'saved' : t.status });
  return page;
}

export function bindTopics(view, rerender) {
  on(view, 'change', '[data-lt-interests]', (e, el) => { db.setSettings({ learnInterests: el.value.trim() }); toast('Сохранено'); });
  on(view, 'change', '[data-lt-auto]', (e, el) => db.setSettings({ learnAutoTopics: el.checked }));
  on(view, 'change', '[data-lt-n]', (e, el) => db.setSettings({ learnTopicsPerDay: Number(el.value) || 3 }));
  on(view, 'click', '[data-action="lt-suggest"]', async () => { try { const r = await L.suggestTopics(); toast(r?.length ? `Новых тем: ${r.length}` : 'Новых тем не нашлось'); } catch (e) { toast(String(e.message || e), 5000); } rerender(); });
  on(view, 'click', '[data-action="lt-toggle"]', (e, el) => { open.has(el.dataset.id) ? open.delete(el.dataset.id) : open.add(el.dataset.id); rerender(); });
  on(view, 'click', '[data-action="lt-showdone"]', () => { showDone = !showDone; rerender(); });
  on(view, 'click', '[data-action="lt-rate"]', (e, el) => { L.rateTopic(el.dataset.id, Number(el.dataset.v)); });
  on(view, 'click', '[data-action="lt-status"]', (e, el) => { L.setTopicStatus(el.dataset.id, el.dataset.status); toast(el.dataset.status === 'done' ? 'Отмечено как разобранное' : 'Возвращено в новые'); });
  on(view, 'click', '[data-action="lt-del"]', (e, el) => { const t = db.get('learnTopics', el.dataset.id); if (t && confirm(`Удалить тему «${t.title}»?`)) db.remove('learnTopics', t.id); });
  on(view, 'click', '[data-action="lt-note"]', (e, el) => {
    const t = db.get('learnTopics', el.dataset.id); if (!t) return;
    addNote({ type: 'note', title: t.title, body: `${t.why ? t.why + '\n\n' : ''}${t.gist || ''}${(t.questions || []).length ? '\n\n**Вопросы**\n' + t.questions.map(q => `- ${q}`).join('\n') : ''}${(t.links || []).length ? '\n\n**Почитать**\n' + t.links.map(l => `- ${l.title}: ${l.url}`).join('\n') : ''}`, tags: ['обучение', ...(t.area ? [t.area.toLowerCase()] : [])], date: new Date().toISOString().slice(0, 10) });
    L.setTopicStatus(t.id, 'saved'); toast('Записано в заметки');
  });
  on(view, 'click', '[data-action="lt-kb"]', (e, el) => {
    const t = db.get('learnTopics', el.dataset.id); if (!t) return;
    const page = topicToKb(t);
    toast(page ? `Страница «${page.title}» создана в базе знаний` : 'Не удалось создать страницу');
  });
  on(view, 'click', '[data-action="lt-research"]', (e, el) => {
    const t = db.get('learnTopics', el.dataset.id); const l = t?.links?.[Number(el.dataset.i)]; if (!l) return;
    const p = addResearch({ title: l.title, source: l.url, authors: l.authors || '', year: l.year || '', abstract: l.note || '', origin: 'suggested', tags: t.area ? [t.area.toLowerCase()] : [] });
    toast(p ? 'Добавлено в Исследования' : 'Не удалось добавить');
  });
}
