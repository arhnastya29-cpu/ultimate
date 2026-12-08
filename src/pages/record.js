// Запись разговора: большая кнопка, таймер, живая расшифровка с компьютера, найденные пункты, итог.
// Логика в src/voice-rec.js; распознавание делает воркер на компьютере пользователя (Windows, faster-whisper).
import { db } from '../db.js';
import { esc, icon, toast, on, fmtDate, plural } from '../ui.js';
import { renderMarkup } from './kb.js';
import { status as syncStatus } from '../sync.js';
import * as V from '../voice-rec.js';
import { linkRecordings } from '../cal-ai.js';

export const title = 'Запись';
const KIND = { task: ['Задача', 'check'], agreement: ['Договорённость', 'users'], decision: ['Решение', 'target'], fact: ['Факт', 'info'] };
const mmss = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
const ago = (t) => { const m = Math.round((Date.now() - t) / 1000); return m < 60 ? `${m} с назад` : `${Math.round(m / 60)} мин назад`; };

let pendingEvent = null;   // встреча из адреса (#/record?event=…), к которой относится следующая запись
const eventLine = (ev) => ev ? `<div class="rec-event tiny muted">${icon('calendar')} Встреча: <b>${esc(ev.title)}</b>${ev.time ? ` · ${esc(ev.time)}${ev.endTime ? `–${esc(ev.endTime)}` : ''}` : ''}${ev.gcal ? ' · из Google' : ''}</div>` : '';
function view() {
  const st = V.state();
  const sync = syncStatus();
  const curEvent = (st.eventId && db.get('events', st.eventId)) || (!st.sessionId ? pendingEvent : null);
  if (!V.supported()) return `<div class="rec"><div class="card"><div class="section-title"><h2>${icon('play')} Запись разговора</h2></div><p class="small muted">Этот браузер не умеет записывать звук. На iPhone откройте ULTIMATE в Safari или с экрана «Домой».</p></div>${historyView()}</div>`;
  if (!sync.enabled) return `<div class="rec"><div class="card"><div class="section-title"><h2>${icon('play')} Запись разговора</h2></div>${eventLine(curEvent)}<p class="small muted">Запись уходит в то же облако, что и синхронизация, под тем же паролем. Включите синхронизацию в Настройках на этом устройстве.</p><a class="btn" href="#/settings">${icon('settings')} Настройки</a></div>${historyView()}</div>`;
  const s = st.status;
  const items = Array.isArray(s?.items) ? s.items : [];
  const live = st.active || st.stopping;
  const worker = !st.sessionId ? '' : st.workerSilent && !s ? '<div class="small warn">Компьютер с распознаванием не отвечает. Запись сохраняется и будет разобрана, когда он включится (куски ждут в облаке сутки).</div>'
    : s ? `<div class="tiny muted">${s.status === 'done' ? 'Разбор завершён' : s.status === 'processing' ? 'Компьютер разбирает…' : 'Компьютер слушает'}${s.asr ? ` · распознавание ${s.asr === 'cuda' ? 'на видеокарте' : s.asr === 'mlx' ? 'на Mac' : 'на процессоре'}` : ''}${st.statusAt ? ` · ${ago(st.statusAt)}` : ''}</div>` : '<div class="tiny muted">Жду компьютер…</div>';
  return `<div class="rec">
    <div class="card rec-main" data-block="rec-main" data-block-title="Запись">
      ${eventLine(curEvent)}
      <button type="button" class="rec-btn ${live ? 'on' : ''}" data-action="rec-toggle" ${st.stopping ? 'disabled' : ''} aria-label="${live ? 'Остановить' : 'Начать запись'}"><span class="rec-dot"></span></button>
      <div class="rec-timer">${live || st.sessionId ? mmss(st.seconds || Math.round((s?.seconds || 0))) : '00:00'}</div>
      <div class="small muted">${st.uploading ? 'Загружаю файл…' : st.stopping ? 'Отправляю последние куски…' : st.active ? `Слушаю · отправлено ${st.sent}${st.queued ? `, в очереди ${st.queued}` : ''}` : st.sessionId ? (st.sent && !s ? 'Файл отправлен, жду компьютер' : 'Запись остановлена') : 'Нажмите, чтобы начать. Телефон можно положить на стол; экран должен оставаться включённым.'}</div>
      ${st.error ? `<div class="small bad">${esc(st.error)}</div>` : ''}
      ${s?.error ? `<div class="small bad">${esc(s.error)}</div>` : ''}
      ${worker}
      ${!live && st.sessionId ? `<div class="row wrap" style="gap:8px;margin-top:8px;justify-content:center"><button type="button" class="btn sm secondary" data-action="rec-new">${icon('plus')} Новая запись</button></div>` : ''}
      ${!live ? `<div class="rec-upload"><label class="btn sm secondary" style="cursor:pointer">${icon('upload')} Загрузить запись из Диктофона<input type="file" accept="audio/*,.m4a,.mp3,.wav,.ogg,.webm" data-rec-file hidden ${st.uploading ? 'disabled' : ''}></label><div class="tiny muted" style="margin-top:6px">Если экран телефона должен быть выключен: запишите разговор в «Диктофоне», затем откройте файл здесь через «Поделиться» или выберите его. Компьютер разберёт его так же, как живую запись.</div>${st.uploading ? `<div class="tiny accent" style="margin-top:4px">${esc(uploadNote || 'Отправляю…')}</div>` : ''}</div>` : ''}
      ${!st.sessionId ? '<div class="tiny faint" style="margin-top:8px">Собеседники должны знать, что разговор записывается.</div>' : ''}
    </div>
    ${s?.summary ? `<div class="card" data-block="rec-summary" data-block-title="Итог">
      <div class="section-title"><h2>${icon('zap')} ${esc(s.summary.title || 'Итог разговора')}</h2>${s.noteId ? `<a class="link" href="#/notes">в заметках</a>` : ''}</div>
      ${st.eventId && db.get('events', st.eventId) ? `<div class="tiny muted" style="margin-bottom:6px">${icon('calendar')} Итог привязан к встрече «${esc(db.get('events', st.eventId).title)}»</div>` : ''}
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
    ${historyView()}
  </div>`;
}

// ---------- история записей ----------
// Итоги пишет компьютер в заметки (тип meeting, теги «голос» и «запись», заголовок с 🎙) — они синхронизируются.
// Сессии без заметки берём из журнала этого устройства и показываем «итог ещё не пришёл» с проверкой статуса.
let uploadNote = '';
const histOpen = new Set();
const histStatus = new Map();   // sessionId → статус из облака (по кнопке «Проверить»)
const isVoiceNote = (n) => (n.tags || []).includes('голос') || /^🎙/.test(n.title || '') || n.link?.kind === 'voice';
const noteWhen = (n) => { const m = String(n.body || '').match(/Записано (\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2})/); return m ? new Date(`${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:00`).getTime() : new Date(n.createdAt || n.date || 0).getTime(); };
const noteDur = (n) => { const m = String(n.body || '').match(/длительность (\d+) мин (\d+) с/); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const hm = (t) => { const d = new Date(t); return isNaN(d) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
function history() {
  const notes = db.all('notes').filter(isVoiceNote).map(n => ({ kind: 'note', id: n.id, note: n, at: noteWhen(n), seconds: noteDur(n), sessionId: n.link?.sessionId || null }));
  const log = V.sessionLog();
  const rows = [...notes];
  for (const l of log) {
    const t = new Date(l.startedAt).getTime();
    const matched = notes.find(x => x.sessionId === l.sessionId) || notes.find(x => Math.abs(x.at - t) < 4 * 60000);   // по id или по времени ±4 мин
    if (matched) { if (!matched.sessionId) matched.sessionId = l.sessionId; if (matched.seconds == null) matched.seconds = l.seconds; continue; }
    rows.push({ kind: 'session', id: l.sessionId, sessionId: l.sessionId, at: t, seconds: l.seconds, stopped: !!l.stoppedAt });
  }
  return rows.sort((a, b) => b.at - a.at);
}
function historyView() {
  const rows = history();
  const cur = V.state().sessionId;
  const list = rows.filter(r => !(r.kind === 'session' && r.sessionId === cur && (V.state().active || V.state().stopping)));
  if (!list.length) return '';
  const body = list.slice(0, 40).map(r => {
    const open = histOpen.has(r.id);
    const when = `${esc(fmtDate(new Date(r.at).toISOString().slice(0, 10)))} ${hm(r.at)}`;
    const dur = r.seconds != null ? ` · ${mmss(Math.round(r.seconds))}` : '';
    if (r.kind === 'note') {
      const n = r.note; const text = String(n.body || '');
      const gist = text.split('\n').map(x => x.trim()).filter(x => x && !/^\*\*/.test(x) && !/^Записано/.test(x))[0] || '';
      return `<div class="rec-hist ${n.pinned ? 'is-pinned' : ''}">
        <div class="row between top" style="gap:8px"><button type="button" class="rec-hist-title" data-action="rh-toggle" data-id="${esc(r.id)}">${esc(n.title.replace(/^🎙\s*/, ''))}</button><span class="tiny faint" style="white-space:nowrap">${when}${dur}</span></div>
        ${!open && gist ? `<div class="tiny muted ellipsis">${esc(gist.slice(0, 140))}</div>` : ''}
        ${open ? `<div class="small ncard-body rec-hist-body">${renderMarkup(text, { linkPages: false })}</div>` : ''}
        <div class="row wrap" style="gap:6px;margin-top:6px">
          <button type="button" class="chip xs" data-action="rh-toggle" data-id="${esc(r.id)}">${open ? 'свернуть' : 'раскрыть'}</button>
          <button type="button" class="chip xs ${n.pinned ? 'active good' : ''}" data-action="rh-pin" data-id="${esc(n.id)}">${icon('star')} ${n.pinned ? 'важное' : 'в важное'}</button>
          <a class="chip xs" href="#/notes?q=${encodeURIComponent(n.title.replace(/^🎙\s*/, '').slice(0, 60))}">${icon('pen')} в заметках</a>
          <button type="button" class="chip xs ncard-del" data-action="rh-del" data-id="${esc(n.id)}" style="margin-left:auto">${icon('trash')} удалить</button>
        </div>
      </div>`;
    }
    const st = histStatus.get(r.sessionId);
    return `<div class="rec-hist is-pending">
      <div class="row between top" style="gap:8px"><span class="rec-hist-title muted">${r.stopped ? 'Запись без итога' : 'Прерванная запись'}</span><span class="tiny faint" style="white-space:nowrap">${when}${dur}</span></div>
      <div class="tiny ${st?.error ? 'bad' : 'muted'}">${st ? (st.error ? esc(st.error) : st.status === 'done' ? 'Компьютер закончил, но заметки нет — возможно, разговор был пустой' : `Компьютер: ${st.status === 'processing' ? 'разбирает' : 'слушает'}${st.transcript ? ` · «${esc(String(st.transcript).slice(0, 120))}»` : ''}`) : 'Итог ещё не пришёл с компьютера: он появится здесь и в Заметках, когда компьютер обработает запись'}</div>
      <div class="row wrap" style="gap:6px;margin-top:6px"><button type="button" class="chip xs" data-action="rh-check" data-id="${esc(r.sessionId)}">${icon('refresh')} проверить</button><button type="button" class="chip xs ncard-del" data-action="rh-forget" data-id="${esc(r.sessionId)}" style="margin-left:auto">${icon('x')} убрать</button></div>
    </div>`;
  }).join('');
  return `<div class="card" data-block="rec-history" data-block-title="История записей">
    <div class="section-title"><h2>${icon('clock')} История записей</h2><span class="tiny muted">${list.length} ${plural(list.length, 'запись', 'записи', 'записей')}</span></div>
    <div class="stack tight">${body}</div>
  </div>`;
}

export async function render(root, { params }) {
  V.resumeLast();
  pendingEvent = params?.event ? db.get('events', params.event) || null : null;
  if (pendingEvent && V.state().sessionId && !V.state().active && !V.state().stopping && V.state().eventId !== pendingEvent.id) V.discard();   // прошлая запись закончена — готовим новую для этой встречи
  const draw = () => { root.innerHTML = `<div>
      <div class="page-head"><div><div class="eyebrow">Работа</div><h1>Запись</h1></div></div>
      ${view()}
    </div>`; const t = root.querySelector('[data-rec-transcript]'); if (t) t.scrollTop = t.scrollHeight; };
  draw();
  const rerender = () => { const y = window.scrollY; try { linkRecordings(); } catch {} draw(); window.scrollTo(0, y); };
  on(root, 'click', '[data-action="rec-toggle"]', async () => {
    const st = V.state();
    try { if (st.active) { await V.stop(); toast('Запись остановлена, компьютер доделает итог'); } else { if (st.sessionId) V.discard(); await V.start({ eventId: pendingEvent?.id || null }); } }
    catch (e) { toast(String(e.message || e), 5000); }
    rerender();
  });
  on(root, 'click', '[data-action="rec-new"]', () => { V.discard(); rerender(); });
  on(root, 'change', '[data-rec-file]', async (e, el) => {
    const f = el.files?.[0]; if (!f) return;
    try { if (V.state().sessionId && !V.state().active) V.discard(); await V.uploadFile(f, { eventId: pendingEvent?.id || null, onProgress: (t) => { uploadNote = t; rerender(); } }); uploadNote = ''; toast('Файл отправлен, компьютер разбирает запись'); }
    catch (err) { uploadNote = ''; toast(String(err.message || err), 6000); }
    rerender();
  });
  on(root, 'click', '[data-action="rec-copy"]', async () => { try { await navigator.clipboard.writeText(V.state().status?.transcript || ''); toast('Скопировано'); } catch { toast('Не удалось скопировать'); } });
  on(root, 'click', '[data-action="rec-open"]', async (e, el) => { const t = db.get('tasks', el.dataset.id); if (!t) return; const m = await import('./task-modal.js'); m.openTaskModal(t); });
  on(root, 'click', '[data-action="rh-toggle"]', (e, el) => { const id = el.dataset.id; histOpen.has(id) ? histOpen.delete(id) : histOpen.add(id); rerender(); });
  on(root, 'click', '[data-action="rh-pin"]', (e, el) => { const n = db.get('notes', el.dataset.id); if (n) { db.update('notes', n.id, { pinned: !n.pinned }); toast(n.pinned ? 'Убрано из важного' : 'Отмечено как важное'); } });
  on(root, 'click', '[data-action="rh-del"]', (e, el) => { const n = db.get('notes', el.dataset.id); if (!n) return; if (!confirm(`Удалить запись «${n.title.replace(/^🎙\s*/, '')}»? Это нельзя отменить.`)) return; db.remove('notes', n.id); toast('Удалено'); });
  on(root, 'click', '[data-action="rh-forget"]', (e, el) => { V.logRemove(el.dataset.id); rerender(); });
  on(root, 'click', '[data-action="rh-check"]', async (e, el) => { el.disabled = true; try { const st = await V.sessionStatus(el.dataset.id); histStatus.set(el.dataset.id, st || { status: 'none' }); if (!st) toast('Компьютер эту запись ещё не видел'); } catch (err) { toast('Не удалось проверить: ' + (err.message || err)); } rerender(); });
  const onV = () => rerender();
  window.addEventListener('ultimate:voice', onV);
  if (params?.start === '1' && !V.state().active) { try { if (V.state().sessionId) V.discard(); await V.start({ eventId: pendingEvent?.id || null }); } catch (e) { toast(String(e.message || e), 5000); } rerender(); }
  return () => window.removeEventListener('ultimate:voice', onV);
}
