// Блок «Английский сегодня» во вкладке Обучение: порция слов, фраз и предложений дня. Тап по карточке — перевод,
// пример и подсказка; «знаю» / «повторить» — обычный интервал повторения (как у остальных карточек).
import { db } from '../db.js';
import { esc, icon, toast, on, plural, today, modal, field, fmtDate } from '../ui.js';
import { aiReady, aiLabel } from '../ai.js';
import * as E from '../english-ai.js';

const open = new Set();
const SPEAK = 'speechSynthesis' in window;

const schedule = E.scheduleCard;
const GRADES = [
  { key: 'again', label: 'Снова', cls: 'danger' },
  { key: 'hard', label: 'Трудно', cls: 'secondary' },
  { key: 'good', label: 'Хорошо', cls: '' },
  { key: 'easy', label: 'Легко', cls: 'good' },
];
let adding = false;

export function englishCard(c, { compact = false } = {}) {
  const isOpen = open.has(c.id) || compact;
  const rated = c.reps > 0 && c.due > today();
  return `<div class="en-card ${isOpen ? 'is-open' : ''} ${rated ? 'is-rated' : ''}" data-id="${esc(c.id)}" role="button" tabindex="0" data-action="en-toggle">
    <div class="row between top" style="gap:8px">
      <div class="en-front">${esc(c.front)}</div>
      <span class="tiny faint" style="white-space:nowrap">${esc(E.KINDS[c.kind] || '')}</span>
    </div>
    ${isOpen ? `<div class="en-back">${esc(c.back)}</div>
      ${c.example ? `<div class="en-example">${esc(c.example)}</div>` : ''}
      ${c.note ? `<div class="tiny muted en-note">${icon('zap')} ${esc(c.note)}</div>` : ''}
      <div class="row wrap" style="gap:6px;margin-top:8px">
        ${SPEAK ? `<button type="button" class="chip xs" data-action="en-say" data-id="${esc(c.id)}" title="Произнести">${icon('play')} сказать</button>` : ''}
        ${rated ? `<span class="pill good">${icon('check')} через ${c.interval} ${plural(c.interval, 'день', 'дня', 'дней')}</span>`
          : `<button type="button" class="chip xs good" data-action="en-rate" data-grade="good" data-id="${esc(c.id)}">${icon('check')} знаю</button>
             <button type="button" class="chip xs" data-action="en-rate" data-grade="again" data-id="${esc(c.id)}">${icon('repeat')} повторить</button>`}
        <button type="button" class="chip xs ncard-del" data-action="en-del" data-id="${esc(c.id)}" style="margin-left:auto" title="Удалить карточку">${icon('trash')}</button>
      </div>` : `<div class="tiny faint" style="margin-top:4px">нажмите, чтобы увидеть перевод</div>`}
  </div>`;
}

export function englishView() {
  const s = db.settings();
  const cards = E.todayCards();
  const all = E.englishCards();
  const due = E.dueEnglish().filter(c => !(c.date === today() && !(Number(c.reps) || 0)));   // новые сегодняшние — в сетке выше
  const learned = all.filter(c => (Number(c.interval) || 0) >= 21).length;
  const busy = E.isBusy();
  const level = E.LEVELS.includes(s.englishLevel) ? s.englishLevel : 'B1';
  return `<div class="card en-head" data-block="en-head" data-block-title="Английский">
    <div class="section-title"><h2>🇬🇧 Английский сегодня</h2><span class="tiny muted">${busy ? 'подбираю слова…' : aiReady() ? esc(aiLabel()) : all.length ? 'модель доступна на Mac' : ''}</span></div>
    <div class="tiny muted" style="margin-bottom:8px">Каждый день: новые слова, фразы и одно предложение под ваш уровень и темы. Нажмите на карточку, отметьте «знаю» или «повторить» — дальше они приходят на повторение по интервалам вместе с остальными карточками.</div>
    ${cards.length ? `<div class="en-grid">${cards.map(c => englishCard(c)).join('')}</div>`
      : `<div class="tiny muted" style="text-align:center;padding:10px 0">${busy ? 'Подбираю первую порцию…' : 'Порции на сегодня ещё нет'}</div>`}
    <div class="row wrap" style="gap:8px;margin-top:10px;align-items:center">
      <button type="button" class="btn sm ${cards.length ? 'secondary' : ''}" data-action="en-more" ${busy ? 'disabled' : ''}>${icon('zap')} ${busy ? 'Подбираю…' : cards.length ? 'Ещё слова' : 'Дать слова'}</button>
      ${due.length ? `<button type="button" class="btn sm secondary" data-action="en-review">${icon('repeat')} Повторить ${due.length}</button>` : ''}
      <span class="tiny muted">${all.length ? `всего ${all.length}${learned ? ` · выучено ${learned}` : ''}` : ''}</span>
      <label class="row tiny muted" style="gap:6px;margin-left:auto">уровень <select class="input" data-en-level style="width:auto;padding:4px 8px">${E.LEVELS.map(v => `<option value="${v}" ${level === v ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label class="row tiny muted" style="gap:6px">по <select class="input" data-en-n style="width:auto;padding:4px 8px">${[3, 5, 7, 10].map(v => `<option value="${v}" ${(Number(s.englishPerDay) || 5) === v ? 'selected' : ''}>${v}</option>`).join('')}</select> в день</label>
      <label class="row tiny muted" style="gap:6px"><input type="checkbox" data-en-auto ${s.englishAuto !== false ? 'checked' : ''}> каждый день сама</label>
    </div>
    <input class="input" data-en-focus style="margin-top:8px" placeholder="Какие темы нужны: работа, маркетинг, переговоры, путешествия, быт…" value="${esc(s.englishFocus || '')}">
    <form class="row en-add" data-en-add style="gap:8px;margin-top:8px">
      <input class="input grow" name="front" data-no-mic placeholder="Своё слово или фраза из переписки, книги, встречи: to rely on" autocomplete="off" ${adding ? 'disabled' : ''}>
      <button type="submit" class="btn sm secondary" ${adding ? 'disabled' : ''}>${icon('plus')} ${adding ? 'Перевожу…' : 'В карточки'}</button>
    </form>
    <div class="tiny faint" style="margin-top:4px">${aiReady() ? 'Модель сама переведёт, даст пример и подсказку; карточка попадёт в сегодняшнюю порцию и на повторение.' : 'Без модели перевод и пример впишете сами.'}</div>
  </div>`;
}

export function bindEnglish(view, rerender) {
  on(view, 'click', '[data-action="en-toggle"]', (e, el) => {
    if (e.target.closest('button, select, input, a')) return;
    open.has(el.dataset.id) ? open.delete(el.dataset.id) : open.add(el.dataset.id); rerender();
  });
  on(view, 'click', '[data-action="en-rate"]', (e, el) => {
    const c = db.get('flashcards', el.dataset.id); if (!c) return;
    db.update('flashcards', c.id, schedule(c, el.dataset.grade));
    toast(el.dataset.grade === 'good' ? 'Отлично, вернётся позже' : 'Повторим завтра'); rerender();
  });
  on(view, 'click', '[data-action="en-say"]', (e, el) => {
    const c = db.get('flashcards', el.dataset.id); if (!c || !SPEAK) return;
    try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(c.front); u.lang = 'en-US'; u.rate = 0.9; speechSynthesis.speak(u); } catch {}
  });
  on(view, 'click', '[data-action="en-more"]', async () => {
    try { const r = await E.dailyEnglish({ force: true }); toast(r?.length ? `Новых карточек: ${r.length}` : 'Новых слов не нашлось', 3000); }
    catch (e) { toast(String(e.message || e), 5000); }
    rerender();
  });
  on(view, 'click', '[data-action="en-del"]', (e, el) => { const c = db.get('flashcards', el.dataset.id); if (c && confirm(`Удалить карточку «${c.front}»?`)) { db.remove('flashcards', c.id); open.delete(c.id); rerender(); } });
  on(view, 'click', '[data-action="en-review"]', () => openEnglishReview(rerender));
  on(view, 'submit', '[data-en-add]', async (e, form) => {
    e.preventDefault();
    const front = String(form.front.value || '').trim(); if (!front || adding) return;
    if (!/[a-z]/i.test(front)) { toast('Введите слово или фразу на английском'); return; }
    if (!aiReady()) { openOwnCardModal({ front }, rerender); return; }
    adding = true; rerender();
    try {
      const r = await E.explainWord(front);
      adding = false;
      if (!r) { toast('Модель не справилась, впишите перевод сами', 4000); openOwnCardModal({ front }, rerender); return; }
      E.addOwnCard(r); open.add(E.todayCards().find(c => c.front === r.front)?.id); toast(`Карточка «${r.front}» добавлена`);
    } catch (err) { adding = false; toast(String(err.message || err), 5000); }
    rerender();
  });
  on(view, 'change', '[data-en-level]', (e, el) => { db.setSettings({ englishLevel: el.value }); toast('Уровень сохранён'); });
  on(view, 'change', '[data-en-n]', (e, el) => db.setSettings({ englishPerDay: Number(el.value) || 5 }));
  on(view, 'change', '[data-en-auto]', (e, el) => db.setSettings({ englishAuto: el.checked }));
  on(view, 'change', '[data-en-focus]', (e, el) => { db.setSettings({ englishFocus: el.value.trim() }); toast('Сохранено'); });
}

// Своя карточка руками (без модели или если модель не справилась).
function openOwnCardModal(pre, rerender) {
  modal({
    title: 'Своя карточка',
    body: `${field({ name: 'front', label: 'Слово или фраза', value: pre.front || '', required: true, placeholder: 'to rely on' })}
      ${field({ name: 'back', label: 'Перевод', value: pre.back || '', required: true, placeholder: 'полагаться на' })}
      ${field({ name: 'example', label: 'Пример', type: 'textarea', value: pre.example || '', rows: 2, placeholder: 'We rely on the data, not on guesses.' })}
      ${field({ name: 'note', label: 'Подсказка', value: pre.note || '', placeholder: 'rely on someone / something' })}`,
    submitText: 'В карточки',
    onSubmit: (d) => { E.addOwnCard({ front: d.front, back: d.back, example: d.example || '', note: d.note || '' }); toast('Карточка добавлена'); rerender(); },
  });
}

// Повторение английских карточек, которые ждут сегодня: показать → ответ → оценка (пробел, клавиши 1–4).
export function openEnglishReview(rerender) {
  const t = today();
  const queue = E.dueEnglish().sort((a, b) => String(a.due || '').localeCompare(String(b.due || '')));
  if (!queue.length) { toast('Сегодня повторять нечего'); return; }
  let idx = 0, shown = false, done = 0;
  const m = modal({ title: 'Английский: повторение', body: '', noForm: true, cancelText: 'Закрыть' });
  const body = m.el.querySelector('.modal-body');
  const draw = () => {
    if (idx >= queue.length) { body.innerHTML = `<div class="empty"><div class="big">✓</div>Повторено карточек: ${done}</div>`; return; }
    const c = queue[idx];
    body.innerHTML = `
      <div class="row between tiny muted" style="margin-bottom:10px"><span>Карточка ${idx + 1} из ${queue.length}</span><span>${c.due && c.due < t ? `ждала с ${esc(fmtDate(c.due))}` : `интервал ${Number(c.interval) || 0} дн`}</span></div>
      <div class="card" style="background:var(--bg);box-shadow:none;text-align:center;padding:28px 16px">
        <div class="value" style="font-size:24px">${esc(c.front)}</div>
        ${shown ? `<div class="divider" style="margin:16px 0"></div>
          <div class="value" style="font-size:19px;color:var(--accent)">${esc(c.back)}</div>
          ${c.example ? `<div class="muted small" style="margin-top:8px;font-style:italic">${esc(c.example)}</div>` : ''}
          ${c.note ? `<div class="tiny muted" style="margin-top:6px">${esc(c.note)}</div>` : ''}` : ''}
      </div>
      <div class="row wrap" style="margin-top:14px;justify-content:center;gap:8px">
        ${shown
          ? GRADES.map((g, i) => `<button type="button" class="btn ${g.cls}" data-rate="${g.key}" title="Клавиша ${i + 1}">${g.label}<span class="tiny" style="opacity:.75;margin-left:4px">${schedule(c, g.key).interval} дн</span></button>`).join('')
          : `<button type="button" class="btn" data-show>Показать ответ <span class="tiny" style="opacity:.75;margin-left:4px">пробел</span></button>`}
      </div>`;
  };
  const rate = (grade) => { const c = queue[idx]; db.update('flashcards', c.id, schedule(c, grade)); done++; idx++; shown = false; draw(); };
  body.addEventListener('click', (e) => {
    if (e.target.closest('[data-show]')) { shown = true; draw(); return; }
    const b = e.target.closest('[data-rate]'); if (b) rate(b.dataset.rate);
  });
  const onKey = (e) => {
    if (!document.body.contains(m.el)) { document.removeEventListener('keydown', onKey); rerender?.(); return; }
    if (e.key === ' ' && !shown && idx < queue.length) { e.preventDefault(); shown = true; draw(); }
    else if (shown && /^[1-4]$/.test(e.key)) rate(GRADES[Number(e.key) - 1].key);
  };
  document.addEventListener('keydown', onKey);
  const obs = new MutationObserver(() => { if (!document.body.contains(m.el)) { obs.disconnect(); document.removeEventListener('keydown', onKey); rerender?.(); } });
  obs.observe(document.getElementById('modals'), { childList: true });
  draw();
}
