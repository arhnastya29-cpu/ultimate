// Запись разговора: большая кнопка, таймер, живая расшифровка с компьютера, найденные пункты, итог.
// Логика в src/voice-rec.js; распознавание делает воркер на компьютере пользователя (Windows, faster-whisper).
import { db } from '../db.js';
import { esc, icon, toast, on, fmtDate } from '../ui.js';
import { status as syncStatus } from '../sync.js';
import * as V from '../voice-rec.js';

export const title = 'Запись';
const KIND = { task: ['Задача', 'check'], agreement: ['Договорённость', 'users'], decision: ['Решение', 'target'], fact: ['Факт', 'info'] };
const mmss = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
const ago = (t) => { const m = Math.round((Date.now() - t) / 1000); return m < 60 ? `${m} с назад` : `${Math.round(m / 60)} мин назад`; };

function view() {
  const st = V.state();
  const sync = syncStatus();
  if (!V.supported()) return `<div class="card"><div class="section-title"><h2>${icon('play')} Запись разговора</h2></div><p class="small muted">Этот браузер не умеет записывать звук. На iPhone откройте ULTIMATE в Safari или с экрана «Домой».</p></div>`;
  if (!sync.enabled) return `<div class="card"><div class="section-title"><h2>${icon('play')} Запись разговора</h2></div><p class="small muted">Запись уходит в то же облако, что и синхронизация, под тем же паролем. Включите синхронизацию в Настройках на этом устройстве.</p><a class="btn" href="#/settings">${icon('settings')} Настройки</a></div>`;
  const s = st.status;
  const items = Array.isArray(s?.items) ? s.items : [];
  const live = st.active || st.stopping;
  const worker = !st.sessionId ? '' : st.workerSilent && !s ? '<div class="small warn">Компьютер с распознаванием не отвечает. Запись сохраняется и будет разобрана, когда он включится (куски ждут в облаке сутки).</div>'
    : s ? `<div class="tiny muted">${s.status === 'done' ? 'Разбор завершён' : s.status === 'processing' ? 'Компьютер разбирает…' : 'Компьютер слушает'}${s.asr ? ` · распознавание ${s.asr === 'cuda' ? 'на видеокарте' : 'на процессоре'}` : ''}${st.statusAt ? ` · ${ago(st.statusAt)}` : ''}</div>` : '<div class="tiny muted">Жду компьютер…</div>';
  return `<div class="rec">
    <div class="card rec-main" data-block="rec-main" data-block-title="Запись">
      <button type="button" class="rec-btn ${live ? 'on' : ''}" data-action="rec-toggle" ${st.stopping ? 'disabled' : ''} aria-label="${live ? 'Остановить' : 'Начать запись'}"><span class="rec-dot"></span></button>
      <div class="rec-timer">${live || st.sessionId ? mmss(st.seconds || Math.round((s?.seconds || 0))) : '00:00'}</div>
      <div class="small muted">${st.stopping ? 'Отправляю последние куски…' : st.active ? `Слушаю · отправлено ${st.sent}${st.queued ? `, в очереди ${st.queued}` : ''}` : st.sessionId ? 'Запись остановлена' : 'Нажмите, чтобы начать. Телефон можно положить на стол; экран должен оставаться включённым.'}</div>
      ${st.error ? `<div class="small bad">${esc(st.error)}</div>` : ''}
      ${worker}
      ${!live && st.sessionId ? `<div class="row wrap" style="gap:8px;margin-top:8px;justify-content:center"><button type="button" class="btn sm secondary" data-action="rec-new">${icon('plus')} Новая запись</button></div>` : ''}
      ${!st.sessionId ? '<div class="tiny faint" style="margin-top:8px">Собеседники должны знать, что разговор записывается.</div>' : ''}
    </div>
    ${s?.summary ? `<div class="card" data-block="rec-summary" data-block-title="Итог">
      <div class="section-title"><h2>${icon('zap')} ${esc(s.summary.title || 'Итог разговора')}</h2>${s.noteId ? `<a class="link" href="#/notes">в заметках</a>` : ''}</div>
      ${s.summary.summary ? `<div class="small" style="white-space:pre-wrap">${esc(s.summary.summary)}</div>` : ''}
      ${Array.isArray(s.summary.next) && s.summary.next.length ? `<div class="tiny muted" style="margin:8px 0 4px">Следующие шаги</div><ul class="tg-summary">${s.summary.next.map(x => `<li>${esc(typeof x === 'string' ? x : x.title || JSON.stringify(x))}</li>`).join('')}</ul>` : ''}
    </div>` : ''}
    ${items.length ? `<div class="card" data-block="rec-items" data-block-title="Найдено">
      <div class="section-title"><h2>${icon('list')} Найдено · ${items.length}</h2></div>
      <div class="stack tight">${items.slice().reverse().map(it => { const [label, ic] = KIND[it.kind] || ['Пункт', 'info']; const rec = it.recId ? db.get('tasks', it.recId) : null; return `<div class="rec-item">
        <div class="row between" style="gap:8px"><span class="tiny muted">${icon(ic)} ${label}${it.who ? ` · ${esc(it.who)}` : ''}${it.date ? ` · ${esc(fmtDate(it.date))}${it.time ? ' ' + esc(it.time) : ''}` : ''}${it.origin === 'trigger' ? ' · по слову' : ''}</span>${rec ? `<button type="button" class="link" data-action="rec-open" data-id="${esc(rec.id)}">открыть задачу</button>` : ''}</div>
        <div class="small bold">${esc(it.title || '')}</div>
        ${it.quote ? `<div class="tiny faint">«${esc(it.quote)}»</div>` : ''}
      </div>`; }).join('')}</div>
    </div>` : ''}
    ${s?.transcript ? `<div class="card" data-block="rec-text" data-block-title="Расшифровка">
      <div class="section-title"><h2>${icon('pen')} Расшифровка</h2><button type="button" class="link" data-action="rec-copy">копировать</button></div>
      <div class="rec-transcript small" data-rec-transcript>${esc(s.transcript)}</div>
    </div>` : live ? '<div class="card tiny muted" style="text-align:center">Расшифровка появится здесь через несколько секунд после первых слов</div>' : ''}
  </div>`;
}

export async function render(root, { params }) {
  V.resumeLast();
  const draw = () => { root.innerHTML = `<div>
      <div class="page-head"><div><div class="eyebrow">Работа</div><h1>Запись</h1></div></div>
      ${view()}
    </div>`; const t = root.querySelector('[data-rec-transcript]'); if (t) t.scrollTop = t.scrollHeight; };
  draw();
  const rerender = () => { const y = window.scrollY; draw(); window.scrollTo(0, y); };
  on(root, 'click', '[data-action="rec-toggle"]', async () => {
    const st = V.state();
    try { if (st.active) { await V.stop(); toast('Запись остановлена, компьютер доделает итог'); } else { if (st.sessionId) V.discard(); await V.start(); } }
    catch (e) { toast(String(e.message || e), 5000); }
    rerender();
  });
  on(root, 'click', '[data-action="rec-new"]', () => { V.discard(); rerender(); });
  on(root, 'click', '[data-action="rec-copy"]', async () => { try { await navigator.clipboard.writeText(V.state().status?.transcript || ''); toast('Скопировано'); } catch { toast('Не удалось скопировать'); } });
  on(root, 'click', '[data-action="rec-open"]', async (e, el) => { const t = db.get('tasks', el.dataset.id); if (!t) return; const m = await import('./task-modal.js'); m.openTaskModal(t); });
  const onV = () => rerender();
  window.addEventListener('ultimate:voice', onV);
  if (params?.start === '1' && !V.state().active) { try { await V.start(); } catch (e) { toast(String(e.message || e), 5000); } rerender(); }
  return () => window.removeEventListener('ultimate:voice', onV);
}
