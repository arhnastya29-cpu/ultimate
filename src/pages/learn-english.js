// Блок «Английский сегодня» во вкладке Обучение: порция слов, фраз и предложений дня. Тап по карточке — перевод,
// пример и подсказка; «знаю» / «повторить» — обычный интервал повторения (как у остальных карточек).
import { db } from '../db.js';
import { esc, icon, toast, on, plural, addDays, today } from '../ui.js';
import { aiReady, aiLabel } from '../ai.js';
import * as E from '../english-ai.js';

const open = new Set();
const SPEAK = 'speechSynthesis' in window;

// Упрощённый SM-2 (как в learning.js): «знаю» → good, «повторить» → again.
function schedule(card, grade) {
  let interval = Number(card.interval) || 0, ease = Number(card.ease) || 2.5, reps = Number(card.reps) || 0, lapses = Number(card.lapses) || 0;
  if (grade === 'again') { interval = 1; lapses += 1; ease = Math.max(1.3, ease - 0.2); }
  else { interval = reps === 0 ? 1 : reps === 1 ? 3 : Math.round(interval * ease); }
  return { interval: Math.max(1, interval), ease: Math.round(ease * 100) / 100, reps: reps + 1, lapses, due: addDays(today(), Math.max(1, interval)) };
}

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
      </div>` : `<div class="tiny faint" style="margin-top:4px">нажмите, чтобы увидеть перевод</div>`}
  </div>`;
}

export function englishView() {
  const s = db.settings();
  const cards = E.todayCards();
  const all = E.englishCards();
  const due = E.dueEnglish().filter(c => c.date !== today());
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
      ${due.length ? `<a class="btn sm secondary" href="#/kb?tab=learning&lt=cards">${icon('repeat')} Повторить ${due.length}</a>` : ''}
      <span class="tiny muted">${all.length ? `всего ${all.length}${learned ? ` · выучено ${learned}` : ''}` : ''}</span>
      <label class="row tiny muted" style="gap:6px;margin-left:auto">уровень <select class="input" data-en-level style="width:auto;padding:4px 8px">${E.LEVELS.map(v => `<option value="${v}" ${level === v ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label class="row tiny muted" style="gap:6px">по <select class="input" data-en-n style="width:auto;padding:4px 8px">${[3, 5, 7, 10].map(v => `<option value="${v}" ${(Number(s.englishPerDay) || 5) === v ? 'selected' : ''}>${v}</option>`).join('')}</select> в день</label>
      <label class="row tiny muted" style="gap:6px"><input type="checkbox" data-en-auto ${s.englishAuto !== false ? 'checked' : ''}> каждый день сама</label>
    </div>
    <input class="input" data-en-focus style="margin-top:8px" placeholder="Какие темы нужны: работа, маркетинг, переговоры, путешествия, быт…" value="${esc(s.englishFocus || '')}">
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
  on(view, 'change', '[data-en-level]', (e, el) => { db.setSettings({ englishLevel: el.value }); toast('Уровень сохранён'); });
  on(view, 'change', '[data-en-n]', (e, el) => db.setSettings({ englishPerDay: Number(el.value) || 5 }));
  on(view, 'change', '[data-en-auto]', (e, el) => db.setSettings({ englishAuto: el.checked }));
  on(view, 'change', '[data-en-focus]', (e, el) => { db.setSettings({ englishFocus: el.value.trim() }); toast('Сохранено'); });
}
