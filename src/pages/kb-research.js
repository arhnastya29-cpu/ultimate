// База знаний → раздел «Исследования»: добавление (текст, ссылка, файл), интересы, подборка от модели, карточки и страница.
import { db } from '../db.js';
import { esc, icon, toast, on, fmtDate, plural } from '../ui.js';
import { aiReady, aiLabel } from '../ai.js';
import * as R from '../research.js';

let addBusy = '';      // текст состояния добавления
let addError = '';

const yearOf = (p) => p.year ? String(p.year).slice(0, 4) : '';
const metaLine = (p) => [p.authors ? esc(p.authors) : '', yearOf(p), p.venue ? esc(p.venue) : ''].filter(Boolean).join(' · ');
const ratingBtns = (p) => `<span class="rs-rate"><button type="button" class="chip xs ${p.rating === 1 ? 'active good' : ''}" data-action="rs-rate" data-id="${esc(p.id)}" data-v="1" title="Интересно: подбирать похожее">${icon('star')} интересно</button><button type="button" class="chip xs ${p.rating === -1 ? 'active' : ''}" data-action="rs-rate" data-id="${esc(p.id)}" data-v="-1" title="Не интересно: похожее не предлагать">не интересно</button></span>`;

export function researchList({ section, list }) {
  const s = db.settings();
  const sug = R.suggestions();
  const busy = R.isSuggesting();
  const ready = aiReady();
  const add = `<div class="card" data-block="rs-add" data-block-title="Добавить исследование">
    <div class="section-title"><h2>${icon('plus')} Добавить исследование</h2><span class="tiny muted">${ready ? esc(aiLabel()) : 'помощник не подключён'}</span></div>
    <form data-rs-add class="form">
      <textarea class="input" name="text" data-rs-text rows="3" placeholder="Вставьте ссылку на статью, DOI или сам текст исследования" ${addBusy ? 'disabled' : ''}></textarea>
      <div class="row wrap between" style="gap:8px;align-items:center">
        <label class="btn sm secondary" style="cursor:pointer">${icon('upload')} Файл PDF или TXT<input type="file" data-rs-file accept=".pdf,.txt,.md,application/pdf,text/plain" hidden ${addBusy ? 'disabled' : ''}></label>
        <button type="submit" class="btn" ${addBusy ? 'disabled' : ''}>${addBusy ? esc(addBusy) : `${icon('check')} Добавить и разобрать`}</button>
      </div>
      ${addError ? `<div class="small bad">${esc(addError)}</div>` : ''}
      <div class="tiny muted">Модель разложит текст на «что проверяли · как · что получилось · что это значит для меня» и поставит теги. Ссылки на PDF и статьи загружаются через мост на Mac; на телефоне проще вставить текст.</div>
    </form>
  </div>`;
  const interests = `<div class="card" data-block="rs-interests" data-block-title="Что мне интересно">
    <div class="section-title"><h2>${icon('target')} Что мне интересно</h2></div>
    <textarea class="input" data-rs-interests rows="3" placeholder="${esc(R.INTERESTS_HINT)}">${esc(s.researchInterests || '')}</textarea>
    <div class="tiny muted" style="margin-top:6px">По этому описанию и по вашим оценкам «интересно / не интересно» модель подбирает новые исследования.</div>
  </div>`;
  const items = sug?.items || [];
  const suggestions = `<div class="card" data-block="rs-suggest" data-block-title="Подборка от модели">
    <div class="section-title"><h2>${icon('zap')} Что ещё почитать</h2><span class="tiny muted">${busy ? esc(R.suggestStatus()) : sug ? `подобрано ${esc(fmtDate(sug.at.slice(0, 10)))}` : ''}</span></div>
    ${items.length ? `<div class="stack tight">${items.map(it => `<div class="rs-sug">
        <div class="bold">${esc(it.titleRu || it.title)}</div>
        ${it.titleRu && it.titleRu !== it.title ? `<div class="tiny faint">${esc(it.title)}</div>` : ''}
        <div class="tiny muted">${[it.authors ? esc(it.authors) : '', it.year || '', it.cited ? `цитирований ${it.cited}` : '', it.venue ? esc(it.venue) : ''].filter(Boolean).join(' · ')}</div>
        ${it.gist ? `<div class="small" style="margin-top:4px">${esc(it.gist)}</div>` : ''}
        ${it.why ? `<div class="small rs-why">${icon('zap')} ${esc(it.why)}</div>` : ''}
        <div class="row wrap" style="gap:6px;margin-top:8px">
          <button type="button" class="btn sm" data-action="rs-save" data-id="${esc(it.id)}">${icon('plus')} В коллекцию</button>
          ${it.url ? `<a class="btn sm secondary" href="${esc(it.url)}" target="_blank" rel="noopener">${icon('link')} Открыть</a>` : ''}
          <button type="button" class="chip xs" data-action="rs-dismiss" data-id="${esc(it.id)}">не интересно</button>
        </div>
      </div>`).join('')}</div>`
      : busy ? '<div class="small muted">Ищу…</div>' : `<div class="small muted">${ready ? 'Нажмите «Подобрать»: модель придумает, что искать, найдёт статьи в открытой научной базе OpenAlex и объяснит, почему они могут быть вам интересны.' : 'Подборка работает там, где доступна модель: на Mac через start.command или с ключом Claude.'}</div>`}
    ${ready ? `<div class="row wrap" style="gap:8px;margin-top:12px"><button type="button" class="btn ${items.length ? 'secondary' : ''} sm" data-action="rs-suggest" ${busy ? 'disabled' : ''}>${icon('zap')} ${busy ? 'Подбираю…' : items.length ? 'Подобрать ещё' : 'Подобрать'}</button></div>` : ''}
  </div>`;
  const cards = list.length ? `<div class="stack tight" data-block="rs-list" data-block-title="Мои исследования">${list.map(p => `<div class="card kb-item rs-item ${p.rating === 1 ? 'is-liked' : p.rating === -1 ? 'is-disliked' : ''}" role="button" tabindex="0" data-action="open" data-id="${esc(p.id)}">
      <div class="row between top" style="gap:8px"><div class="bold">${p.pinned ? '📌 ' : ''}${esc(p.title)}</div><span class="tiny faint" style="white-space:nowrap">${yearOf(p) || esc(fmtDate((p.updatedAt || p.createdAt || '').slice(0, 10)))}</span></div>
      ${metaLine(p) ? `<div class="tiny muted">${metaLine(p)}</div>` : ''}
      <div class="tiny muted kb-preview" style="margin-top:4px">${esc(String(p.body || p.abstract || '').replace(/^>\s?/m, '').replace(/[#>*]/g, '').replace(/\s+/g, ' ').trim().slice(0, 180))}</div>
      <div class="row wrap between" style="gap:6px;margin-top:6px"><div class="row wrap" style="gap:4px">${(p.tags || []).slice(0, 5).map(t => `<span class="tag">#${esc(t)}</span>`).join('')}${!p.analyzed ? `<span class="pill ${R.isAnalyzing(p.id) ? 'accent' : 'warn'}">${R.isAnalyzing(p.id) ? 'разбираю…' : 'не разобрано'}</span>` : ''}</div>${p.rating === 1 ? `<span class="tiny good">${icon('star')} интересно</span>` : p.rating === -1 ? '<span class="tiny faint">не интересно</span>' : ''}</div>
    </div>`).join('')}</div>` : `<div class="card kb-empty"><span class="muted">Коллекция пока пуста — добавьте первое исследование или возьмите из подборки.</span></div>`;
  return `<div data-block="pages" data-block-title="Исследования">
    <div class="row between wrap" style="gap:8px;margin-bottom:10px"><div class="grow"><h2 style="font-size:18px">${esc(section.icon || '🔬')} ${esc(section.name)}</h2>${section.description ? `<div class="tiny muted">${esc(section.description)}</div>` : ''}</div></div>
    <div class="rs-grid">${add}${interests}</div>
    ${suggestions}
    <div class="section-title" style="margin-top:14px"><h2>Моя коллекция${list.length ? ` <span class="faint" style="font-weight:400">· ${list.length}</span>` : ''}</h2></div>
    ${cards}
  </div>`;
}

// Шапка-метаданные для открытой страницы исследования (вставляется над текстом)
export function researchMeta(p) {
  const busy = R.isAnalyzing(p.id);
  return `<div class="rs-meta">
    ${p.titleOrig && p.titleOrig !== p.title ? `<div class="tiny faint">${esc(p.titleOrig)}</div>` : ''}
    ${metaLine(p) ? `<div class="small muted">${metaLine(p)}</div>` : ''}
    <div class="row wrap" style="gap:6px;margin-top:8px;align-items:center">
      ${p.source ? `<a class="btn sm secondary" href="${esc(p.source)}" target="_blank" rel="noopener">${icon('link')} Источник</a>` : ''}
      ${aiReady() ? `<button type="button" class="btn sm ${p.analyzed ? 'secondary' : ''}" data-action="rs-analyze" data-id="${esc(p.id)}" ${busy ? 'disabled' : ''}>${icon('zap')} ${busy ? 'Разбираю…' : p.analyzed ? 'Разобрать заново' : 'Разобрать'}</button>` : ''}
      ${p.source && !p.fullText && aiReady() ? `<button type="button" class="btn sm secondary" data-action="rs-fetch" data-id="${esc(p.id)}" ${busy ? 'disabled' : ''}>${icon('download')} Загрузить полный текст</button>` : ''}
      ${ratingBtns(p)}
    </div>
    ${busy ? '<div class="tiny muted" style="margin-top:6px">Читаю и раскладываю по полочкам…</div>' : ''}
    ${p.abstract ? `<details class="rs-abs"><summary class="tiny muted">Аннотация (оригинал)</summary><div class="small" style="margin-top:6px">${esc(p.abstract)}</div></details>` : ''}
    ${p.fullText ? `<details class="rs-abs"><summary class="tiny muted">Полный текст · ${Math.round(p.fullText.length / 1000)} тыс. знаков</summary><div class="small rs-full">${esc(p.fullText.slice(0, 6000))}${p.fullText.length > 6000 ? '…' : ''}</div></details>` : ''}
  </div>`;
}

export function bindResearch(view, { rerender, openPage }) {
  on(view, 'change', '[data-rs-interests]', (e, el) => { db.setSettings({ researchInterests: el.value.trim() }); toast('Сохранено'); });
  on(view, 'submit', '[data-rs-add]', async (e, form) => {
    e.preventDefault();
    const raw = form.text.value.trim(); if (!raw || addBusy) return;
    await addFrom({ raw }, rerender, openPage);
  });
  on(view, 'change', '[data-rs-file]', async (e, el) => { const f = el.files?.[0]; if (!f || addBusy) return; await addFrom({ file: f }, rerender, openPage); });
  on(view, 'click', '[data-action="rs-suggest"]', async () => {
    try { await R.suggest({ onStep: () => rerender() }); toast('Подборка готова'); }
    catch (err) { toast('Не удалось подобрать: ' + (err.message || err), 5000); }
    rerender();
  });
  on(view, 'click', '[data-action="rs-save"]', (e, el) => { const p = R.saveSuggestion(el.dataset.id); if (p) { toast('Добавлено в коллекцию'); rerender(); if (aiReady()) R.analyze(p.id).catch(() => {}); } });
  on(view, 'click', '[data-action="rs-dismiss"]', (e, el) => { R.dismissSuggestion(el.dataset.id); rerender(); });
  on(view, 'click', '[data-action="rs-rate"]', (e, el) => { e.stopPropagation(); R.rate(el.dataset.id, Number(el.dataset.v)); rerender(); });
  on(view, 'click', '[data-action="rs-analyze"]', async (e, el) => {
    rerender();
    try { await R.analyze(el.dataset.id); toast('Разобрано'); } catch (err) { toast('Не удалось разобрать: ' + (err.message || err), 5000); }
    rerender();
  });
  on(view, 'click', '[data-action="rs-fetch"]', async (e, el) => {
    const p = db.get('kbPages', el.dataset.id); if (!p?.source) return;
    el.disabled = true; el.textContent = 'Загружаю…';
    try { const r = await R.textFromUrl(p.source); if (!r.text || r.text.length < 300) throw new Error('на странице не нашлось текста статьи, возможно нужен доступ'); db.update('kbPages', p.id, { fullText: r.text.slice(0, 60000) }); toast('Текст загружен, разбираю'); rerender(); await R.analyze(p.id); }
    catch (err) { toast('Не удалось загрузить: ' + (err.message || err), 5000); }
    rerender();
  });
}

async function addFrom({ raw = '', file = null }, rerender, openPage) {
  addError = '';
  try {
    let rec;
    if (file) {
      addBusy = file.name.toLowerCase().endsWith('.pdf') ? 'Читаю PDF…' : 'Читаю файл…'; rerender();
      const r = await R.textFromFile(file);
      if (!r.text.trim()) throw new Error('В файле не нашлось текста (отсканированный PDF без текстового слоя?)');
      rec = R.addResearch({ title: r.title, text: r.text, source: '' });
    } else if (/^(https?:\/\/|www\.|doi\.org\/|10\.\d{4,}\/)/i.test(raw) && !/\s/.test(raw)) {
      addBusy = 'Загружаю по ссылке…'; rerender();
      const r = await R.textFromUrl(raw);
      if (!r.text || r.text.trim().length < 200) throw new Error('По ссылке не нашлось текста статьи. Попробуйте ссылку на PDF или вставьте текст.');
      rec = R.addResearch({ title: r.title || raw, text: r.text, source: raw, authors: r.meta?.authors || '', year: r.meta?.year || '', venue: r.meta?.venue || '', abstract: r.meta?.abstract || '' });
    } else {
      rec = R.addResearch({ title: raw.split('\n')[0].slice(0, 120), text: raw });
    }
    addBusy = aiReady() ? 'Разбираю…' : ''; rerender();
    if (aiReady()) { try { await R.analyze(rec.id); } catch (err) { toast('Добавлено, но разобрать не удалось: ' + (err.message || err), 5000); } }
    addBusy = ''; toast(aiReady() ? 'Исследование добавлено и разобрано' : 'Исследование добавлено'); openPage(rec.id);
  } catch (err) { addBusy = ''; addError = String(err.message || err); rerender(); }
}
