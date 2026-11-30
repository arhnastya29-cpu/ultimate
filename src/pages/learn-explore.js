// Вкладка «Карта» в Обучении: выбор области → лента времени (История) или карта тем (остальные).
import { db } from '../db.js';
import { esc, icon, toast, on } from '../ui.js';
import { aiReady } from '../ai.js';
import * as X from '../learn-explore.js';

let areaId = null, periodId = null, region = 'Мир', topicKey = null, outlineOpen = new Set();
let error = '';

const areaLabel = (a) => `${a.icon || ''} ${a.name}`.trim();
const ITEM_TYPES = { course: 'Курс', book: 'Книга', article: 'Статья', video: 'Видео', practice: 'Практика', other: 'Другое' };
// Свои материалы, привязанные к эпохе или подтеме (learningItems.mapKey)
function materialsBlock(area, mapKey, mapLabel) {
  const items = db.all('learningItems').filter(i => i.mapKey === mapKey);
  return `<div class="xp-mats">
    <div class="row between" style="gap:8px;align-items:center"><div class="tiny muted">Мои материалы${items.length ? ` · ${items.length}` : ''}</div><button type="button" class="chip xs" data-action="xp-add-item" data-key="${esc(mapKey)}" data-label="${esc(mapLabel)}">${icon('plus')} материал</button></div>
    ${items.length ? `<div class="list">${items.map(it => `<div class="list-item clickable" data-action="xp-edit-item" data-id="${esc(it.id)}"><div class="main"><div class="title">${it.url ? `<a href="${esc(it.url)}" target="_blank" rel="noopener" data-stop>${esc(it.title)}</a>` : esc(it.title)}</div><div class="sub"><span class="pill accent">${esc(ITEM_TYPES[it.type] || it.type)}</span> ${it.status === 'done' ? 'готово' : it.status === 'active' ? 'в работе' : 'запланировано'}${it.progress ? ` · ${it.progress}%` : ''}${it.notes ? ` · ${esc(it.notes.slice(0, 80))}` : ''}</div></div></div>`).join('')}</div>` : ''}
  </div>`;
}

function periodCard(area, p) {
  const rec = X.find(area.id, `period:${p.id}:${region}`);
  const busy = X.isBusy(`period:${p.id}:${region}`);
  return `<div class="card xp-card">
    <div class="row between top" style="gap:8px">
      <div><div class="eyebrow" style="margin-bottom:4px">${esc(X.yearLabel(p.from))} — ${esc(X.yearLabel(p.to))}${region !== 'Мир' ? ` · ${esc(region)}` : ''}</div><h2 class="xp-title">${esc(rec?.title || p.label)}</h2></div>
      ${rec ? (rec.kbPageId && db.get('kbPages', rec.kbPageId) ? `<a class="chip xs active good" href="#/kb?page=${esc(rec.kbPageId)}">${icon('folder')} в базе знаний</a>` : `<button type="button" class="chip xs" data-action="xp-kb" data-id="${esc(rec.id)}">${icon('folder')} в базу знаний</button>`) : ''}
    </div>
    ${busy ? '<div class="small muted" style="margin-top:10px">Модель собирает рассказ, около минуты…</div>'
      : rec ? `<div class="small xp-body">${esc(rec.body)}</div>
        ${(rec.events || []).length ? `<div class="xp-events">${rec.events.map(e => `<div class="xp-ev"><span class="xp-year">${esc(e.year)}</span><span>${esc(e.text)}</span></div>`).join('')}</div>` : ''}
        ${(rec.figures || []).length ? `<div class="tiny muted" style="margin-top:10px">Люди и явления</div><div class="row wrap" style="gap:6px;margin-top:4px">${rec.figures.map(f => `<span class="tag">${esc(f)}</span>`).join('')}</div>` : ''}
        ${rec.why ? `<div class="small xp-why">${icon('zap')} ${esc(rec.why)}</div>` : ''}
        ${(rec.next || []).length ? `<div class="tiny muted" style="margin-top:10px">Разобрать дальше</div><ul class="tg-summary">${rec.next.map(q => `<li>${esc(q)}</li>`).join('')}</ul>` : ''}
        <div class="row wrap" style="gap:6px;margin-top:10px"><button type="button" class="chip xs" data-action="xp-regen" data-id="${esc(rec.id)}">собрать заново</button></div>`
      : error ? `<div class="small bad" style="margin-top:10px">${esc(error)}</div>`
      : `<div class="small muted" style="margin-top:10px">${aiReady() ? 'Нажмите «Рассказать»: модель соберёт суть периода, ключевые события с датами и почему это важно сегодня.' : 'Рассказ ещё не собран. На Mac модель соберёт его за минуту, и он появится здесь.'}</div>
        ${aiReady() ? `<div style="margin-top:10px"><button type="button" class="btn sm" data-action="xp-period">${icon('zap')} Рассказать</button></div>` : ''}`}
    ${materialsBlock(area, `period:${p.id}:${region}`, `${p.label}${region !== 'Мир' ? ` · ${region}` : ''}`)}
  </div>`;
}

function historyView(area) {
  const p = X.HISTORY_PERIODS.find(x => x.id === periodId) || null;
  const haveKeys = new Set(db.all('learnExplore').filter(x => x.areaId === area.id && x.kind === 'period').map(x => `${x.periodId}:${x.region}`));
  return `<div class="card" style="padding:14px 16px">
    <div class="section-title" style="margin-bottom:8px"><h2>${icon('clock')} Лента времени</h2><span class="tiny muted">тап по эпохе</span></div>
    <div class="xp-timeline" role="tablist">${X.HISTORY_PERIODS.map(x => `<button type="button" role="tab" class="xp-seg ${periodId === x.id ? 'active' : ''} ${haveKeys.has(`${x.id}:${region}`) ? 'has' : ''}" aria-selected="${periodId === x.id}" data-action="xp-pick" data-id="${x.id}"><span class="xp-seg-years">${esc(X.yearLabel(x.from))}</span><span class="xp-seg-label">${esc(x.label)}</span></button>`).join('')}</div>
    <div class="chips nchips" style="margin-top:12px">${X.REGIONS.map(r => `<button type="button" class="chip xs ${region === r ? 'active' : ''}" data-action="xp-region" data-region="${esc(r)}">${esc(r)}</button>`).join('')}</div>
  </div>
  ${p ? periodCard(area, p) : '<div class="card tiny muted" style="text-align:center">Выберите эпоху на ленте — откроется рассказ: что происходило, ключевые события, почему это важно. Регион меняет фокус рассказа.</div>'}`;
}

function outlineView(area) {
  const outline = X.find(area.id, 'outline');
  const busy = X.isBusy(area.id + 'outline');
  if (!outline) return `<div class="card"><div class="section-title"><h2>${icon('brain')} Карта области «${esc(area.name)}»</h2></div>
    ${busy ? '<div class="small muted">Модель строит карту разделов и подтем…</div>' : error ? `<div class="small bad">${esc(error)}</div>` : `<div class="small muted">${aiReady() ? 'Модель разложит область на разделы и подтемы от основ к продвинутому. Тап по подтеме даст объяснение с примером.' : 'Карта ещё не построена. Откройте область на Mac, и она появится здесь.'}</div>`}
    ${aiReady() && !busy ? `<div style="margin-top:10px"><button type="button" class="btn sm" data-action="xp-outline">${icon('zap')} Построить карту</button></div>` : ''}</div>`;
  const topicRec = topicKey ? X.find(area.id, topicKey) : null;
  const topicBusy = topicKey && X.isBusy(area.id + topicKey);
  const cur = topicKey ? topicKey.slice(6) : '';
  return `${topicKey ? `<div class="card xp-card">
      <div class="row between top" style="gap:8px"><div><div class="eyebrow" style="margin-bottom:4px">${esc(topicRec?.section || '')}</div><h2 class="xp-title">${esc(cur)}</h2></div>
        <span class="row" style="gap:6px">${topicRec ? (topicRec.kbPageId && db.get('kbPages', topicRec.kbPageId) ? `<a class="chip xs active good" href="#/kb?page=${esc(topicRec.kbPageId)}">${icon('folder')} в базе знаний</a>` : `<button type="button" class="chip xs" data-action="xp-kb" data-id="${esc(topicRec.id)}">${icon('folder')} в базу знаний</button>`) : ''}<button type="button" class="icon-btn sm" data-action="xp-close" aria-label="Закрыть">${icon('x')}</button></span></div>
      ${topicBusy ? '<div class="small muted" style="margin-top:10px">Модель объясняет…</div>' : topicRec ? `<div class="small xp-body">${esc(topicRec.body)}</div>
        ${(topicRec.points || []).length ? `<ul class="tg-summary" style="margin-top:8px">${topicRec.points.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
        ${topicRec.practice ? `<div class="small xp-why">${icon('zap')} ${esc(topicRec.practice)}</div>` : ''}
        ${topicRec.question ? `<div class="small" style="margin-top:8px"><b>Вопрос:</b> ${esc(topicRec.question)}</div>` : ''}
        ${(topicRec.related || []).length ? `<div class="row wrap" style="gap:6px;margin-top:10px">${topicRec.related.map(r => `<button type="button" class="chip xs" data-action="xp-topic" data-section="${esc(topicRec.section || '')}" data-title="${esc(r)}">${esc(r)}</button>`).join('')}</div>` : ''}` : error ? `<div class="small bad" style="margin-top:10px">${esc(error)}</div>` : ''}
      ${materialsBlock(area, topicKey, cur)}
    </div>` : ''}
    <div class="stack tight">${outline.sections.map((s, i) => { const open = outlineOpen.has(i) || outlineOpen.size === 0 && i === 0; return `<div class="card xp-sec">
      <button type="button" class="xp-sec-head" data-action="xp-sec" data-i="${i}"><span class="xp-num">${i + 1}</span><span class="grow"><b>${esc(s.title)}</b>${s.hint ? `<div class="tiny muted">${esc(s.hint)}</div>` : ''}</span><span class="muted">${open ? '▴' : '▾'}</span></button>
      ${open ? `<div class="row wrap" style="gap:6px;margin-top:10px">${s.topics.map(t => { const k = `topic:${t.title}`; const have = !!X.find(area.id, k); return `<button type="button" class="chip ${topicKey === k ? 'active' : ''} ${have ? 'xp-have' : ''}" data-action="xp-topic" data-section="${esc(s.title)}" data-title="${esc(t.title)}" title="${esc(t.hint || '')}">${esc(t.title)}</button>`; }).join('')}</div>` : ''}
    </div>`; }).join('')}</div>
    <div style="text-align:center;margin-top:6px"><button type="button" class="link" data-action="xp-outline-regen">перестроить карту</button></div>`;
}

export function exploreView(areas) {
  if (!areas.length) return '<div class="card tiny muted" style="text-align:center">Сначала добавьте область обучения</div>';
  if (!areaId || !areas.some(a => a.id === areaId)) areaId = (areas.find(X.isHistoryArea) || areas[0]).id;
  const area = areas.find(a => a.id === areaId);
  return `<div class="chips nchips ln-chips">${areas.map(a => `<button type="button" class="chip ${a.id === areaId ? 'active' : ''}" data-action="xp-area" data-id="${esc(a.id)}">${esc(areaLabel(a))}</button>`).join('')}</div>
    ${X.isHistoryArea(area) ? historyView(area) : outlineView(area)}`;
}

export function bindExplore(view, rerender, areas, { openItem, editItem } = {}) {
  const area = () => areas.find(a => a.id === areaId);
  on(view, 'click', '[data-action="xp-add-item"]', (e, el) => openItem?.({ areaId, mapKey: el.dataset.key, mapLabel: el.dataset.label, type: X.isHistoryArea(area()) ? 'book' : 'article' }));
  on(view, 'click', '[data-action="xp-edit-item"]', (e, el) => { if (e.target.closest('[data-stop]')) return; const it = db.get('learningItems', el.dataset.id); if (it) editItem?.(it); });
  on(view, 'click', '[data-action="xp-area"]', (e, el) => { areaId = el.dataset.id; topicKey = null; error = ''; rerender(); });
  on(view, 'click', '[data-action="xp-pick"]', async (e, el) => { periodId = el.dataset.id; error = ''; rerender(); autoPeriod(); });
  on(view, 'click', '[data-action="xp-region"]', (e, el) => { region = el.dataset.region; error = ''; rerender(); autoPeriod(); });
  on(view, 'click', '[data-action="xp-period"]', () => loadPeriod());
  on(view, 'click', '[data-action="xp-regen"]', (e, el) => { db.remove('learnExplore', el.dataset.id); loadPeriod(); });
  on(view, 'click', '[data-action="xp-outline"]', () => loadOutline());
  on(view, 'click', '[data-action="xp-outline-regen"]', () => { const o = X.find(areaId, 'outline'); if (o && confirm('Перестроить карту области? Объяснения подтем останутся.')) { db.remove('learnExplore', o.id); loadOutline(); } });
  on(view, 'click', '[data-action="xp-sec"]', (e, el) => { const i = Number(el.dataset.i); if (outlineOpen.size === 0) outlineOpen.add(0); outlineOpen.has(i) ? outlineOpen.delete(i) : outlineOpen.add(i); if (!outlineOpen.size) outlineOpen.add(-1); rerender(); });
  on(view, 'click', '[data-action="xp-topic"]', (e, el) => { topicKey = `topic:${el.dataset.title}`; error = ''; rerender(); loadTopic(el.dataset.section, el.dataset.title); });
  on(view, 'click', '[data-action="xp-close"]', () => { topicKey = null; rerender(); });
  on(view, 'click', '[data-action="xp-kb"]', (e, el) => { const rec = db.get('learnExplore', el.dataset.id); if (!rec) return; const page = X.toKb(rec, area()); toast(page ? `Страница «${page.title}» в базе знаний` : 'Не удалось'); });
  async function autoPeriod() { const p = X.HISTORY_PERIODS.find(x => x.id === periodId); if (p && !X.find(areaId, `period:${p.id}:${region}`) && aiReady()) loadPeriod(); }
  async function loadPeriod() {
    const p = X.HISTORY_PERIODS.find(x => x.id === periodId); if (!p) return;
    try { await X.getPeriod(area(), p, region); } catch (err) { error = String(err.message || err); }
    rerender();
  }
  async function loadOutline() { try { await X.getOutline(area()); } catch (err) { error = String(err.message || err); } rerender(); }
  async function loadTopic(section, title) { if (X.find(areaId, `topic:${title}`)) return; try { await X.getTopic(area(), section, { title }); } catch (err) { error = String(err.message || err); } rerender(); }
  const onX = () => rerender();
  window.addEventListener('ultimate:explore', onX);
  return () => window.removeEventListener('ultimate:explore', onX);
}
