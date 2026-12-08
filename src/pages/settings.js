import { db, DEFAULT_SETTINGS, COLLECTIONS } from '../db.js';
import { esc, icon, field, formRow, formData, toast, on, fmtNum, modal, fmtDate } from '../ui.js';
import { canInstall, promptInstall, isStandalone, onInstallChange, appVersion, checkUpdate } from '../pwa.js';
import { status as syncStatus, onChange as onSyncChange, enable as syncEnable, disable as syncDisable, syncNow } from '../sync.js';
import { aiConfig, setAiConfig, aiReady, testKey, MODELS, aiProvider, probeOllama, ollamaStatus } from '../ai.js';
import { PAGES } from '../app.js';
import { whoopStatus, refreshStatus as whoopRefresh, saveConfig as whoopSaveConfig, sync as whoopSync, disconnect as whoopDisconnect, connectUrl as whoopConnectUrl, isSyncing as whoopSyncing, lastSyncAt as whoopLastSync, whoopUsed } from '../whoop.js';
import { voiceWorkerStatus, refreshVoiceWorker, canHandKey, handKey as voiceHandKey, forgetKey as voiceForgetKey } from '../voice-worker.js';
import { gcalStatus, refreshStatus as gcalRefresh, addCalendar as gcalAdd, removeCalendar as gcalRemove, sync as gcalSync, isSyncing as gcalSyncing, lastSyncAt as gcalLastSync, googleEvents } from '../gcal.js';

// Пресеты модулей: какие разделы включены в меню. Остальные остаются доступными (скрыты из меню).
export const PRESETS = {
  minimal: { label: 'Минимальный', on: ['today', 'plan', 'notes'] },
  work:    { label: 'Работа',      on: ['today', 'plan', 'projects', 'people', 'shadow', 'notes', 'kb', 'learning', 'signals', 'chats'] },
  health:  { label: 'Здоровье',    on: ['today', 'plan', 'habits', 'journal', 'health', 'workouts', 'nutrition', 'sleep'] },
  full:    { label: 'Полный',      on: PAGES.map(p => p.id) },
  custom:  { label: 'Пользовательский', on: null },
};
export function applyPreset(key) {
  const pr = PRESETS[key]; if (!pr) return;
  if (!pr.on) { db.setSettings({ preset: 'custom' }); return; }
  const modules = {};
  for (const p of PAGES) if (p.id !== 'settings' && p.id !== 'today') modules[p.id] = pr.on.includes(p.id) ? 'on' : 'hidden';
  db.setSettings({ preset: key, modules });
}
const MODULE_STATES = [['on', 'В меню'], ['hidden', 'Скрыт из меню'], ['off', 'Выключен']];

function uiBlock(s) {
  const people = db.all('people');
  const modules = s.modules || {};
  return `<form class="form" id="uiform">
      ${formRow(
        field({ name: 'tone', label: 'Тон обращения', type: 'select', value: s.tone || 'neutral', options: [['neutral', 'Нейтральный'], ['support', 'Поддерживающий («чемпион», подбадривания)'], ['business', 'Деловой']] }),
        field({ name: 'eveningFrom', label: 'Вечерняя рефлексия с, часов', type: 'number', value: s.eveningFrom ?? 18, min: 12, max: 23, step: 1 }),
      )}
      ${field({ name: 'quotes', label: 'Показывать послания и цитаты (рекомендации CEO с пометкой «цитата»; в поддерживающем тоне — также встроенные)', type: 'checkbox', value: !!s.quotes })}
      ${field({ name: 'aiFab', label: 'Плавающая кнопка помощника (только когда задан ключ Claude)', type: 'checkbox', value: s.aiFab !== false })}
      <div class="divider"></div>
      <div class="label caps">Модули и навигация</div>
      ${formRow(
        field({ name: 'preset', label: 'Набор модулей', type: 'select', value: s.preset || 'full', options: Object.entries(PRESETS).map(([k, v]) => [k, v.label]) }),
        field({ name: 'mobileTab', label: 'Третья вкладка на телефоне', type: 'select', value: s.mobileTab || 'work', options: [['work', 'Работа (проекты · люди · Shadow)'], ...PAGES.filter(p => !['today', 'plan', 'settings'].includes(p.id)).map(p => [p.id, p.title])] }),
      )}
      ${people.length ? field({ name: 'ceoPersonId', label: 'Кого показывает Shadow', type: 'select', value: s.ceoPersonId || '', options: [['', 'Первый человек с типом «CEO / руководство»'], ...people.map(p => [p.id, p.name])] }) : ''}
      <div class="mod-list">${PAGES.filter(p => p.id !== 'settings' && p.id !== 'today').map(p => `<label class="mod-row"><span class="row" style="gap:8px">${icon(p.icon)} ${esc(p.title)}</span><select name="mod_${p.id}" class="input" style="width:auto;padding:6px 8px">${MODULE_STATES.map(([v, l]) => `<option value="${v}" ${(modules[p.id] || 'on') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`).join('')}</div>
      <p class="tiny faint" style="margin-top:8px">«Скрыт из меню» — раздел открывается по ссылке и из палитры ⌘K, но не занимает место. «Выключен» — не показывается и на главной. Изменения сохраняются сразу.</p>
    </form>`;
}

export const title = 'Настройки';


function installBlock() {
  if (isStandalone()) return `<p class="muted small">ULTIMATE открыт как установленное приложение и работает офлайн. Данные по-прежнему хранятся на этом устройстве.</p>`;
  if (canInstall()) return `<p class="muted small" style="margin-bottom:10px">Поставьте ULTIMATE на экран как обычное приложение: откроется без адресной строки и будет работать без интернета.</p><button class="btn" data-install>${icon('download')} Установить</button>`;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  return ios
    ? `<p class="muted small">На iPhone: нажмите кнопку «Поделиться» в Safari, затем «На экран Домой». Иконка ULTIMATE появится рядом с другими приложениями.</p>`
    : `<p class="muted small">В Chrome или Edge: иконка установки в адресной строке, либо меню браузера → «Установить ULTIMATE». В Safari на Mac: Файл → «Добавить в Dock».</p>`;
}

function fmtWhen(isoStr) {
  if (!isoStr) return 'ещё не было';
  const d = new Date(isoStr); const diff = Date.now() - d.getTime();
  if (diff < 60000) return 'только что';
  if (diff < 3600000) return `${Math.round(diff / 60000)} мин назад`;
  return `${fmtDate(isoStr.slice(0, 10))} в ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function syncBlock() {
  const st = syncStatus();
  if (!st.enabled) {
    return `<p class="muted small" style="margin-bottom:12px">Чтобы записи были одинаковыми на телефоне и компьютере, включите синхронизацию и задайте пароль. Данные шифруются этим паролем ещё на устройстве, в облаке лежит только нечитаемый набор символов.</p>
      <button class="btn" data-sync-enable>${icon('upload')} Включить синхронизацию</button>`;
  }
  return `<div class="stack tight" style="margin-bottom:12px">
      <div class="row" style="gap:8px"><span class="pill ${st.lastError ? 'bad' : 'good'}">${st.busy ? 'синхронизация…' : st.lastError ? 'ошибка' : 'включена'}</span><span class="small muted">последняя: ${esc(fmtWhen(st.lastSync))}</span></div>
      ${st.lastError ? `<div class="small bad">${esc(st.lastError)}</div>` : ''}
      <p class="muted tiny">На другом устройстве откройте этот же раздел и введите тот же пароль. Синхронизация идёт автоматически после каждого изменения и при открытии приложения.</p>
    </div>
    <div class="row wrap">
      <button class="btn secondary" data-sync-now ${st.busy ? 'disabled' : ''}>${icon('repeat')} Синхронизировать сейчас</button>
      <button class="btn ghost" data-sync-disable>Выключить</button>
    </div>`;
}

function openSyncModal() {
  modal({
    title: 'Пароль синхронизации',
    submitText: 'Включить',
    body: `<div class="form">
      <p class="small muted">Придумайте пароль. Его нужно будет ввести один раз на каждом устройстве. Если забыть пароль, облачную копию прочитать будет нельзя, поэтому запишите его в надёжном месте.</p>
      ${field({ name: 'password', label: 'Пароль', type: 'password', required: true, placeholder: 'не короче 8 символов', autofocus: true })}
      ${field({ name: 'password2', label: 'Ещё раз', type: 'password', required: true, placeholder: 'повторите пароль' })}
      <div class="tiny faint" data-sync-progress></div>
    </div>`,
    onSubmit: (d, form) => {
      if (d.password.length < 8) { alert('Пароль должен быть не короче 8 символов'); return false; }
      if (d.password !== d.password2) { alert('Пароли не совпадают'); return false; }
      const btn = form.querySelector('[data-submit]'); const prog = form.querySelector('[data-sync-progress]');
      btn.disabled = true; prog.textContent = 'Готовим ключ и подключаемся к облаку…';
      syncEnable(d.password).then((r) => {
        form.closest('.modal-backdrop')?.remove();
        const localCount = COLLECTIONS.reduce((n, c) => n + db.all(c).length, 0);
        if (r?.created && localCount < 3) {
          alert('В облаке пока нет данных с таким паролем — создано новое хранилище. Если вы уже включали синхронизацию на другом устройстве, скорее всего пароль введён иначе: выключите синхронизацию и попробуйте ещё раз.');
        } else if (r?.created) {
          toast('Синхронизация включена, данные отправлены в облако');
        } else {
          toast(r?.changedLocal ? 'Синхронизация включена, данные объединены' : 'Синхронизация включена');
        }
      }).catch((e) => {
        btn.disabled = false; prog.textContent = '';
        alert(e.message || String(e));
      });
      return false;
    },
  });
}

// Google Календарь по секретной iCal-ссылке: ссылка хранится в cal/config.json на Mac (serve.py), события приходят в базу.
function gcalBlock(s) {
  const st = gcalStatus();
  const local = !!(st && st.ok);
  const nHere = googleEvents().length;
  const toggles = `<div class="stack tight" style="margin-top:10px">
      <label class="row tiny" style="gap:6px"><input type="checkbox" data-gcal-set="calPrepAuto" ${s.calPrepAuto !== false ? 'checked' : ''}> Модель на Mac сама готовит памятку к встречам ближайших полутора суток</label>
      <label class="row tiny" style="gap:6px"><input type="checkbox" data-gcal-set="calRemind" ${s.calRemind !== false ? 'checked' : ''}> За 2 минуты до встречи предлагать «Записать»</label>
    </div>`;
  if (!local) return `<p class="muted small">Календарь подключается на Mac, где запущен start.command: там хранится секретная ссылка и оттуда читаются события. ${nHere ? `Сюда они уже приходят через синхронизацию: событий из Google — <b>${nHere}</b>.` : ''}</p>${toggles}`;
  const steps = `<ol class="small muted stack tight" style="padding-left:18px;margin-top:8px">
      <li>Откройте <b>calendar.google.com</b> с той почты. Слева в «Мои календари» наведите на нужный календарь → три точки → <b>«Настройки и общий доступ»</b>.</li>
      <li>Прокрутите до <b>«Интеграция календаря»</b> и скопируйте <b>«Секретный адрес в формате iCal»</b> (длинная ссылка, заканчивается на basic.ics).</li>
      <li>Вставьте её сюда. Ссылка остаётся только на этом Mac; события появятся в Плане и на главной, а через синхронизацию — на телефоне.</li>
    </ol>
    <form class="form" data-gcal-add style="margin-top:10px">
      ${formRow(field({ name: 'url', label: 'Секретный адрес iCal', type: 'password', placeholder: 'https://calendar.google.com/calendar/ical/…/basic.ics', required: true }), field({ name: 'name', label: 'Название', placeholder: 'Работа' }))}
      <button type="submit" class="btn">${icon('plus')} Подключить календарь</button>
    </form>`;
  const cals = st.calendars || [];
  const last = gcalLastSync() || st.syncedAt;
  const list = cals.length ? `<div class="list" style="margin:8px 0">${cals.map(c => `<div class="list-item"><div class="main"><div class="title small">${icon('calendar')} ${esc(c.name)}</div><div class="sub">${c.error ? `<span class="bad">${esc(c.error)}</span>` : `событий в ближайшие месяцы: ${c.events}`}</div></div><button type="button" class="icon-btn sm" data-gcal-remove="${esc(c.id)}" aria-label="Отключить календарь" data-tip="Отключить">${icon('trash')}</button></div>`).join('')}</div>
    <div class="row wrap" style="gap:8px;align-items:center"><button type="button" class="btn secondary" data-gcal-sync ${gcalSyncing() ? 'disabled' : ''}>${icon('refresh')} ${gcalSyncing() ? 'Обновляю…' : 'Обновить сейчас'}</button><span class="tiny muted">${last ? `обновлено ${esc(fmtDate(String(last).slice(0, 10)))} ${String(last).slice(11, 16)} · само каждые 15 минут, пока ULTIMATE открыт на Mac` : ''}</span></div>` : '';
  return `<p class="muted small" style="margin-bottom:8px">${cals.length ? 'Встречи из календаря видны в Плане и на главной; модель готовит к ним памятки и разбирает день и неделю; за 2 минуты до встречи приложение предлагает её записать.' : 'Подключите Google Календарь с другой почты: встречи появятся в Плане и на главной, модель будет готовить к ним памятки и разбирать неделю.'}</p>
    ${list}
    <details class="acc" ${cals.length ? '' : 'open'}><summary class="small">${cals.length ? 'Добавить ещё календарь' : 'Как подключить'}</summary>${steps}</details>
    ${toggles}`;
}

// Расшифровка записей на этом Mac: воркер voice/worker.py (Whisper на видеочипе Apple + локальная модель), статус с сервера
function voiceBlock() {
  const st = voiceWorkerStatus();
  if (!st) return `<p class="muted small">Записи разговоров расшифровывает Mac, где запущен start.command: там Whisper распознаёт речь, а локальная модель пишет итог и находит задачи. Здесь настраивать нечего, итоги приходят через синхронизацию.</p>`;
  const langSel = `<label class="row tiny" style="gap:6px;align-items:center">Язык речи <select data-voice-lang class="sm"><option value="ru" ${st.lang !== 'auto' && st.lang !== 'en' ? 'selected' : ''}>русский</option><option value="en" ${st.lang === 'en' ? 'selected' : ''}>английский</option><option value="auto" ${st.lang === 'auto' ? 'selected' : ''}>определять самому</option></select></label>`;
  if (!st.venv) return `<p class="muted small" style="margin-bottom:8px">Записи с телефона будут расшифровываться прямо на этом Mac: распознавание речи (Whisper) и итог от локальной модели, без других компьютеров.</p>
    <ol class="small muted stack tight" style="padding-left:18px"><li>Один раз запустите <b>voice/setup.command</b> в папке приложения (двойной клик): он поставит распознавание речи, примерно 2 ГБ, нужен интернет.</li><li>Вернитесь сюда и нажмите «Проверить».</li></ol>
    <button type="button" class="btn secondary" data-voice-refresh style="margin-top:8px">${icon('refresh')} Проверить</button>`;
  if (!st.configured) return `<p class="muted small" style="margin-bottom:8px">Распознавание установлено. Осталось передать воркеру ключ синхронизации: тот же, которым зашифрованы записи. Он берётся из этого окна и остаётся на Mac, пароль никуда не вводится.</p>
    ${canHandKey() ? '' : '<p class="small bad">Сначала включите синхронизацию выше: без неё записи не ходят.</p>'}
    <div class="row wrap" style="gap:10px;align-items:center">${langSel}<button type="button" class="btn" data-voice-hand ${canHandKey() ? '' : 'disabled'}>${icon('zap')} Передать ключ и запустить</button></div>
    <p class="tiny muted" style="margin-top:8px">Если расшифровка раньше шла на другом компьютере, выключите там воркер: иначе записи будут разбирать вдвоём.</p>`;
  const asr = st.asrReady ? '<span class="good">распознавание готово</span>' : st.asrError ? `<span class="bad">распознавание не загрузилось: ${esc(st.asrError)}</span>` : (st.alive ? 'загружает модель распознавания…' : '');
  const state = st.alive ? '<span class="good">Воркер работает</span>' : st.running ? 'Воркер запускается…' : '<span class="bad">Воркер не запущен</span>';
  const act = (st.active || []).length ? `<div class="tiny">Сейчас: ${st.active.map(a => `${a.id.startsWith('dict_') ? 'диктовка' : 'запись'} · ${a.status === 'processing' ? 'разбирает' : 'слушает'} · ${Math.round(a.seconds / 60)} мин · пунктов ${a.items}`).join('; ')}</div>` : '';
  return `<p class="small" style="margin-bottom:6px">${state}${asr ? ` · ${asr}` : ''} · разобрано записей: <b>${st.processed || 0}</b></p>
    ${st.error ? `<p class="small bad">${esc(st.error)}</p>` : ''}
    ${st.lastExit && !st.running ? `<p class="tiny bad">Воркер завершился (${esc(String(st.lastExit.error || st.lastExit.code))}) в ${esc(st.lastExit.at)}; сервер перезапустит его сам.</p>` : ''}
    ${act}
    <p class="tiny muted" style="margin:6px 0 8px">Whisper ${esc(String(st.model || '').split('/').pop())} на видеочипе Mac · итог и задачи: ${esc(st.llm || 'локальная модель')} · запись с телефона появится как заметка с 🎙, задачи с тегом «голос».</p>
    <div class="row wrap" style="gap:10px;align-items:center">${langSel}<button type="button" class="btn secondary" data-voice-refresh>${icon('refresh')} Обновить</button><button type="button" class="btn secondary" data-voice-forget>${icon('trash')} Отключить</button></div>
    ${(st.log || []).length ? `<details class="acc" style="margin-top:8px"><summary class="tiny muted">Журнал воркера</summary><pre class="tiny muted" style="white-space:pre-wrap;margin-top:6px">${esc(st.log.join('\n'))}</pre></details>` : ''}
    <p class="tiny muted" style="margin-top:8px">Если расшифровка раньше шла на другом компьютере, выключите там воркер: иначе записи будут разбирать вдвоём.</p>`;
}

function whoopBlock() {
  const st = whoopStatus();
  const local = st !== null;
  const steps = `<ol class="tg-steps">
      <li>Откройте <b>developer-dashboard.whoop.com</b>, войдите своим аккаунтом WHOOP, создайте команду и приложение (любое название). Отметьте все права на чтение и укажите адрес возврата: <code>${esc(st?.redirectUri || 'http://127.0.0.1:8765/__whoop/callback')}</code>.</li>
      <li>Скопируйте Client ID и Client Secret в поля ниже и нажмите «Сохранить ключи». Они остаются на этом Mac.</li>
      <li>Нажмите «Подключить WHOOP»: откроется страница WHOOP, разрешите доступ — и данные подтянутся.</li>
    </ol>
    <form class="form" data-whoop-config style="margin-top:10px">
      ${formRow(field({ name: 'client_id', label: 'Client ID', placeholder: 'из кабинета WHOOP', required: true }), field({ name: 'client_secret', label: 'Client Secret', type: 'password', placeholder: 'из кабинета WHOOP', required: true }))}
      <div class="row wrap" style="gap:8px"><button type="submit" class="btn">${icon('check')} Сохранить ключи</button><button type="button" class="btn secondary" data-whoop-check>${icon('refresh')} Проверить</button></div>
    </form>`;
  if (!local) return `<p class="muted small">WHOOP подключается на Mac, где запущен start.command: там хранятся ключи и оттуда забираются данные. ${whoopUsed() ? 'Данные уже приходят сюда через синхронизацию.' : ''}</p>`;
  if (!st?.configured) return `<p class="muted small" style="margin-bottom:8px">Сон, восстановление, нагрузка и тренировки из WHOOP будут попадать в «Сон и энергия», «Тренировки» и на главную.</p>${steps}`;
  if (!st?.connected) return `<p class="muted small" style="margin-bottom:8px">Ключи на месте. Осталось разрешить доступ в WHOOP.</p><div class="row wrap"><a class="btn" data-whoop-connect href="#">${icon('link')} Подключить WHOOP</a><button type="button" class="btn secondary" data-whoop-check>${icon('refresh')} Проверить</button></div>`;
  const last = whoopLastSync() || st.lastSync;
  return `<p class="small" style="margin-bottom:8px"><span class="good">WHOOP подключён</span>${st.profile?.first_name ? ` · ${esc(st.profile.first_name)}` : ''} · дней с данными: <b>${st.days || 0}</b>${last ? ` · обновлено ${esc(fmtDate(String(last).slice(0, 10)))} ${String(last).slice(11, 16)}` : ''}</p>
    <p class="tiny muted" style="margin-bottom:10px">Данные обновляются сами при запуске приложения на Mac, если прошло больше трёх часов.</p>
    <div class="row wrap">
      <button type="button" class="btn secondary" data-whoop-sync ${whoopSyncing() ? 'disabled' : ''}>${icon('refresh')} ${whoopSyncing() ? 'Обновляю…' : 'Обновить сейчас'}</button>
      <button type="button" class="btn secondary" data-whoop-sync="90" ${whoopSyncing() ? 'disabled' : ''}>За 90 дней</button>
      <button type="button" class="btn secondary" data-whoop-disconnect>Отключить</button>
    </div>`;
}

function aiBlock() {
  const c = aiConfig();
  const local = aiProvider() === 'ollama';
  const st = ollamaStatus();
  return `<p class="muted small" style="margin-bottom:12px">Помощник видит ваши данные, даёт советы по всем разделам и записывает задачи и заметки по просьбе. Думать он может локальной моделью на этом Mac (бесплатно, данные не покидают компьютер) или через Claude по ключу.</p>
    <form class="form" id="aiform">
      ${field({ name: 'provider', label: 'Чем думает помощник', type: 'select', value: local ? 'ollama' : 'claude', options: [['ollama', 'Локальная модель на этом Mac (Ollama)'], ['claude', 'Claude по ключу (платно, умнее)']] })}
      <div data-ai-local ${local ? '' : 'hidden'}>
        ${formRow(
          field({ name: 'ollamaModel', label: 'Модель', value: c.ollamaModel || 'qwen2.5:14b', list: 'ollamaModels', hint: st.models.length ? 'скачаны: ' + st.models.join(', ') : 'Ollama не отвечает: на Mac запустите ollama/autostart.command' }),
          field({ name: 'ollamaUrl', label: 'Адрес Ollama', value: c.ollamaUrl || 'http://127.0.0.1:11434', hint: 'обычно не меняется' }),
        )}
        <datalist id="ollamaModels">${st.models.map(m => `<option value="${esc(m)}">`).join('')}</datalist>
        <p class="tiny faint">Локальная модель отвечает только на этом Mac, пока он включён. На телефоне помощник доступен через Claude.</p>
      </div>
      <div data-ai-claude ${local ? 'hidden' : ''}>
        ${field({ name: 'apiKey', label: 'Ключ Claude', type: 'password', value: c.apiKey || '', placeholder: 'sk-ant-api03-…' })}
        ${formRow(
          field({ name: 'model', label: 'Модель', type: 'select', value: c.model || 'claude-opus-5-5', options: MODELS }),
          field({ name: 'workspaceId', label: 'Workspace ID (если ключ без привязки)', value: c.workspaceId || '', placeholder: 'обычно пусто' }),
        )}
      </div>
      <div class="row wrap" style="gap:8px">
        <button class="btn" type="submit">${icon('check')} Сохранить</button>
        <button class="btn secondary" type="button" data-ai-test>${icon('zap')} Проверить</button>
        <span class="tiny muted" data-ai-status>${local ? (st.ok ? (st.hasModel ? 'локальная модель готова' : 'Ollama работает, но модель не найдена') : 'Ollama не отвечает') : (aiReady() ? 'ключ сохранён' : 'ключ не задан')}</span>
      </div>
    </form>`;
}

export async function render(root) {
  const s = db.settings();
  const counts = COLLECTIONS.map(c => db.all(c).length).reduce((a, b) => a + b, 0);
  root.innerHTML = `
    <div class="page-head"><div><div class="eyebrow">Ресурсы</div><h1>Настройки</h1></div></div>
    <div class="grid-2" style="align-items:start">
      <form class="card form" id="sform">
        <h3>Профиль и нормы</h3>
        ${field({ name: 'name', label: 'Имя', value: s.name, placeholder: 'Как к вам обращаться' })}
        ${field({ name: 'theme', label: 'Тема', type: 'select', value: s.theme, options: [['space', 'Космос'], ['dark', 'Тёмная'], ['light', 'Светлая'], ['auto', 'Как в системе']] })}
        <div class="divider"></div>
        <div class="label caps">Питание (в день)</div>
        ${formRow(
          field({ name: 'kcalTarget', label: 'Калории', type: 'number', value: s.kcalTarget, min: 800, step: 10 }),
          field({ name: 'proteinTarget', label: 'Белок, г', type: 'number', value: s.proteinTarget, min: 0 }),
          field({ name: 'fatTarget', label: 'Жиры, г', type: 'number', value: s.fatTarget, min: 0 }),
          field({ name: 'carbsTarget', label: 'Углеводы, г', type: 'number', value: s.carbsTarget, min: 0 }),
        )}
        ${formRow(
          field({ name: 'waterTarget', label: 'Вода, мл', type: 'number', value: s.waterTarget, min: 0, step: 100 }),
          field({ name: 'stepsTarget', label: 'Шаги', type: 'number', value: s.stepsTarget, min: 0, step: 500 }),
        )}
        <div class="divider"></div>
        ${formRow(
          field({ name: 'sleepTarget', label: 'Сон, часов', type: 'number', value: s.sleepTarget, min: 4, max: 12, step: 0.5 }),
          field({ name: 'learningWeeklyMinutes', label: 'Обучение, мин/неделю', type: 'number', value: s.learningWeeklyMinutes, min: 0, step: 15 }),
          field({ name: 'currency', label: 'Валюта', value: s.currency }),
        )}
        <button class="btn" type="submit">${icon('check')} Сохранить</button>
      </form>
      <div class="stack">
        <div class="card">
          <h3>Данные</h3>
          <p class="muted small" style="margin-bottom:12px">Всё хранится локально в этом браузере (${esc(db.storageInfo().engine)}). Записей: <b>${fmtNum(counts)}</b>. Делайте резервную копию раз в неделю — файл можно импортировать на другом устройстве.</p>
          ${(() => { const st = db.storageInfo(); const bad = st.probeOk === false || (st.last && st.last.via !== 'idb' && st.engine === 'IndexedDB'); return `<p class="small ${bad ? 'bad' : 'muted'}" style="margin-bottom:12px">${bad ? `Браузер не даёт записывать в базу: данные держатся в запасном месте (${st.fallback} ${st.fallback === 1 ? 'раздел' : 'разделов'}), оно небольшое. Сделайте экспорт и перезапустите браузер.` : `Хранилище в порядке${st.last ? `, последняя запись ${esc(fmtDate(st.last.at.slice(0, 10)))} ${st.last.at.slice(11, 16)}` : ''}.`}</p>`; })()}
          <div class="row wrap">
            <button class="btn secondary" data-export>${icon('download')} Экспорт JSON</button>
            <button class="btn secondary" data-import>${icon('upload')} Импорт JSON</button>
            <input type="file" accept="application/json,.json" hidden id="importFile">
          </div>
          <label class="row tiny muted" style="margin-top:10px;gap:6px"><input type="checkbox" id="mergeImport"> При импорте объединять с текущими данными, а не заменять</label>
          <div class="row between wrap tiny muted" style="margin-top:12px;gap:8px"><span>Версия приложения: <b data-app-version>…</b></span><button type="button" class="link" data-check-update>проверить обновление</button></div>
        </div>
        <div class="card" id="whoopCard">
          <h3>WHOOP</h3>
          ${whoopBlock()}
        </div>
        <div class="card" id="gcalCard">
          <h3>Google Календарь</h3>
          ${gcalBlock(s)}
        </div>
        <div class="card" id="voiceCard">
          <h3>Расшифровка записей на этом Mac</h3>
          ${voiceBlock()}
        </div>
        <div class="card" id="uiCard">
          <h3>Интерфейс</h3>
          ${uiBlock(s)}
        </div>
        <div class="card" id="aiCard">
          <h3>Помощник (Claude)</h3>
          ${aiBlock()}
        </div>
        <div class="card" id="syncCard">
          <h3>Синхронизация между устройствами</h3>
          ${syncBlock()}
        </div>
        <div class="card" id="installCard">
          <h3>Приложение на телефоне</h3>
          ${installBlock()}
        </div>
        <div class="card">
          <h3>Горячие клавиши</h3>
          <div class="small muted stack tight">
            <div><span class="kbd">N</span> — записать (задача, событие, заметка, расход), <span class="kbd">⌘K</span> — команды, <span class="kbd">⌘J</span> — помощник</div>
            <div><span class="kbd">g</span> затем <span class="kbd">t</span> — Сегодня, <span class="kbd">g</span> <span class="kbd">p</span> — План, <span class="kbd">g</span> <span class="kbd">h</span> — Привычки</div>
            <div><span class="kbd">g</span> <span class="kbd">l</span> — Обучение, <span class="kbd">g</span> <span class="kbd">n</span> — Питание, <span class="kbd">g</span> <span class="kbd">w</span> — Тренировки, <span class="kbd">g</span> <span class="kbd">s</span> — Сон</div>
            <div><span class="kbd">Esc</span> — закрыть окно</div>
          </div>
        </div>
        <div class="card">
          <h3 class="bad">Опасная зона</h3>
          <p class="muted small" style="margin-bottom:10px">Удалить все данные приложения без возможности восстановления.</p>
          <button class="btn danger" data-wipe>${icon('trash')} Стереть всё</button>
        </div>
      </div>
    </div>`;

  root.querySelector('#sform').addEventListener('submit', (e) => {
    e.preventDefault();
    const d = formData(e.target);
    for (const k of Object.keys(d)) if (d[k] == null && typeof DEFAULT_SETTINGS[k] === 'number') d[k] = DEFAULT_SETTINGS[k];
    db.setSettings(d);
    toast('Настройки сохранены');
  });

  const uiForm = root.querySelector('#uiform');
  uiForm.addEventListener('change', (e) => {
    const el = e.target;
    if (el.name === 'preset') { applyPreset(el.value); toast('Набор модулей применён'); return; }
    if (el.name.startsWith('mod_')) { db.setSettings({ modules: { ...(db.settings().modules || {}), [el.name.slice(4)]: el.value }, preset: 'custom' }); return; }
    if (el.type === 'checkbox') { db.setSettings({ [el.name]: el.checked }); return; }
    if (el.name === 'eveningFrom') { db.setSettings({ eveningFrom: Number(el.value) || 18 }); return; }
    db.setSettings({ [el.name]: el.value || null });
  });

  const aiForm = root.querySelector('#aiform');
  aiForm.addEventListener('change', (e) => {
    if (e.target.name !== 'provider') return;
    const local = e.target.value === 'ollama';
    aiForm.querySelector('[data-ai-local]').hidden = !local;
    aiForm.querySelector('[data-ai-claude]').hidden = local;
  });
  aiForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = formData(e.target);
    setAiConfig({ provider: d.provider === 'claude' ? 'claude' : 'ollama', apiKey: String(d.apiKey || '').trim(), model: d.model || 'claude-opus-5-5', workspaceId: String(d.workspaceId || '').trim(), ollamaModel: String(d.ollamaModel || 'qwen2.5:14b').trim(), ollamaUrl: String(d.ollamaUrl || 'http://127.0.0.1:11434').trim() });
    toast('Настройки помощника сохранены');
  });
  on(root, 'click', '[data-ai-test]', async (e, el) => {
    el.disabled = true; const st = root.querySelector('[data-ai-status]'); st.textContent = 'проверяю…';
    try {
      if (aiProvider() === 'ollama') {
        const r = await probeOllama();
        const has = ollamaStatus().hasModel;
        st.textContent = !r.ok ? 'Ollama не отвечает: запустите ollama/autostart.command на Mac' : has ? 'локальная модель готова ✓' : `Ollama работает, модели «${aiConfig().ollamaModel}» нет; скачаны: ${r.models.join(', ') || 'ничего'}`;
      } else { await testKey(); st.textContent = 'ключ работает ✓'; toast('Ключ работает'); }
    }
    catch (err) { st.textContent = 'ошибка: ' + (err.message || err); }
    finally { el.disabled = false; }
  });

  on(root, 'click', '[data-sync-enable]', () => openSyncModal());
  on(root, 'click', '[data-sync-now]', async () => { const r = await syncNow(); toast(r.ok ? (r.changedLocal ? 'Получены изменения с другого устройства' : 'Всё синхронизировано') : (r.reason === 'busy' ? 'Уже идёт' : 'Не удалось: ' + r.reason)); });
  on(root, 'click', '[data-sync-disable]', () => { if (confirm('Выключить синхронизацию на этом устройстве? Данные останутся и здесь, и в облаке.')) { syncDisable(); toast('Синхронизация выключена'); } });
  const offSync = onSyncChange(() => {
    const c = root.querySelector('#syncCard');
    if (c) c.innerHTML = `<h3>Синхронизация между устройствами</h3>${syncBlock()}`;
  });

  appVersion().then(v => { const el = root.querySelector('[data-app-version]'); if (el) el.textContent = v || 'без офлайн-копии'; });
  on(root, 'click', '[data-check-update]', async (e, el) => { el.textContent = 'проверяю…'; const found = await checkUpdate().catch(() => false); el.textContent = found ? 'обновление найдено, перезагружаю…' : 'у вас последняя версия'; if (!found) setTimeout(() => { el.textContent = 'проверить обновление'; }, 3000); });

  // Расшифровка записей: статус воркера с локального сервера, передача ключа, отключение
  const paintVoice = () => { const c = root.querySelector('#voiceCard'); if (c) c.innerHTML = `<h3>Расшифровка записей на этом Mac</h3>${voiceBlock()}`; };
  window.addEventListener('ultimate:voiceworker', paintVoice);
  refreshVoiceWorker();
  const voiceTimer = setInterval(() => { if (voiceWorkerStatus()) refreshVoiceWorker(); }, 15000);
  on(root, 'click', '[data-voice-refresh]', async (e, el) => { el.disabled = true; await refreshVoiceWorker(); });
  on(root, 'click', '[data-voice-hand]', async (e, el) => {
    el.disabled = true;
    try { await voiceHandKey({ lang: root.querySelector('[data-voice-lang]')?.value || 'ru' }); toast('Ключ передан, воркер запускается'); }
    catch (err) { toast(String(err.message || err), 6000); el.disabled = false; }
  });
  on(root, 'change', '[data-voice-lang]', async (e, el) => { if (!voiceWorkerStatus()?.configured) return; try { await voiceHandKey({ lang: el.value }); toast('Язык сохранён, воркер перезапущен'); } catch (err) { toast(String(err.message || err), 5000); } });
  on(root, 'click', '[data-voice-forget]', async () => {
    if (!confirm('Отключить расшифровку на этом Mac? Ключ будет удалён с Mac, воркер остановлен. Записи с телефона останутся ждать в облаке.')) return;
    try { await voiceForgetKey(); toast('Расшифровка на Mac отключена'); } catch (err) { toast(String(err.message || err), 5000); }
  });

  // Google Календарь: статус с локального сервера, подключение по ссылке, обновление, отключение
  const paintGcal = () => { const c = root.querySelector('#gcalCard'); if (c) c.innerHTML = `<h3>Google Календарь</h3>${gcalBlock(db.settings())}`; };
  window.addEventListener('ultimate:gcal', paintGcal);
  gcalRefresh().catch(() => {}).then(paintGcal);
  on(root, 'submit', '[data-gcal-add]', async (e, form) => {
    e.preventDefault();
    const d = formData(form); const btn = form.querySelector('button[type=submit]');
    btn.disabled = true; btn.textContent = 'Проверяю ссылку и загружаю события…';
    try { const r = await gcalAdd(String(d.url || '').trim(), String(d.name || '').trim()); toast(r.exists ? 'Этот календарь уже подключён' : `Календарь подключён: событий ${r.events ?? 0}`, 4000); }
    catch (err) { toast(String(err.message || err), 7000); }
    paintGcal();
  });
  on(root, 'click', '[data-gcal-remove]', async (e, el) => {
    if (!confirm('Отключить этот календарь? Его события исчезнут из приложения (на телефоне — после синхронизации).')) return;
    try { await gcalRemove(el.dataset.gcalRemove); toast('Календарь отключён'); } catch (err) { toast(String(err.message || err), 5000); }
    paintGcal();
  });
  on(root, 'click', '[data-gcal-sync]', async () => { try { const r = await gcalSync(); toast(r ? `Календарь обновлён: событий ${r.events}` : 'Уже обновляется'); } catch (err) { toast(String(err.message || err), 5000); } });
  on(root, 'change', '[data-gcal-set]', (e, el) => { db.setSettings({ [el.dataset.gcalSet]: el.checked }); });

  // WHOOP: статус с локального сервера, подключение, обновление, отключение
  const paintWhoop = () => { const c = root.querySelector('#whoopCard'); if (c) c.innerHTML = `<h3>WHOOP</h3>${whoopBlock()}`; };
  window.addEventListener('ultimate:whoop', paintWhoop);
  whoopRefresh().catch(() => {}).then(paintWhoop);
  {
    const m = location.hash.match(/[?&]whoop=([^&]*)/);
    if (m) {
      const v = decodeURIComponent(m[1]);
      if (v === 'ok') { toast('WHOOP подключён, данные загружаются…', 4000); whoopSync({ days: 30 }).then(r => toast(r ? `WHOOP: дней с данными — ${r.days}` : 'WHOOP: уже обновляется')).catch(e => toast(String(e.message || e), 5000)); }
      else toast('WHOOP: ' + v.replace(/^err:/, ''), 6000);
      history.replaceState(null, '', location.pathname + '#/settings');
    }
  }
  on(root, 'submit', '[data-whoop-config]', async (e, form) => {
    e.preventDefault();
    const d = formData(form);
    try { await whoopSaveConfig(d.client_id, d.client_secret); toast('Ключи сохранены. Теперь «Подключить WHOOP»'); }
    catch (err) { toast(String(err.message || err), 5000); }
    paintWhoop();
  });
  on(root, 'click', '[data-whoop-check]', async (e, el) => { el.disabled = true; try { await whoopRefresh(); } catch (err) { toast(String(err.message || err), 4000); } paintWhoop(); });
  on(root, 'click', '[data-whoop-connect]', async (e) => { e.preventDefault(); const u = await whoopConnectUrl(); if (u) location.href = u; else toast('Откройте ULTIMATE через start.command на Mac'); });
  on(root, 'click', '[data-whoop-sync]', async (e, el) => { try { const r = await whoopSync({ days: Number(el.dataset.whoopSync) || 7 }); toast(r ? `WHOOP обновлён: дней с данными ${r.days}` : 'Уже обновляется'); } catch (err) { toast(String(err.message || err), 5000); } });
  on(root, 'click', '[data-whoop-disconnect]', async () => { if (!confirm('Отключить WHOOP? Уже загруженные данные останутся.')) return; await whoopDisconnect(); toast('WHOOP отключён'); });

  on(root, 'click', '[data-install]', async () => { await promptInstall(); });
  const offInstall = onInstallChange(() => {
    const c = root.querySelector('#installCard');
    if (c) c.innerHTML = `<h3>Приложение на телефоне</h3>${installBlock()}`;
  });

  on(root, 'click', '[data-export]', () => {
    const blob = new Blob([JSON.stringify(db.exportJSON(), null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ultimate-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    localStorage.setItem('lifeos_lastExport', String(Date.now()));
    toast('Файл резервной копии сохранён');
  });
  const fileInput = root.querySelector('#importFile');
  on(root, 'click', '[data-import]', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files[0]; if (!f) return;
    try {
      const obj = JSON.parse(await f.text());
      if (obj._app !== 'lifeos') throw new Error('Это не файл ULTIMATE (LifeOS)');
      const merge = root.querySelector('#mergeImport').checked;
      if (!merge && !confirm('Заменить все текущие данные данными из файла?')) return;
      await db.importJSON(obj, { merge });
      const { runMigrations } = await import('../migrate.js');
      const r = runMigrations();
      const moved = r ? (r.ceoTasks + r.commitments + r.ceoNotes + r.ideas + r.contacts) : 0;
      toast(moved ? `Данные импортированы, перенесено в единые модели: ${moved}` : 'Данные импортированы');
    } catch (e) { alert('Не удалось импортировать: ' + e.message); }
  });
  on(root, 'click', '[data-wipe]', async () => {
    if (!confirm('Точно стереть ВСЕ данные? Сначала сделайте экспорт.')) return;
    if (prompt('Введите СТЕРЕТЬ для подтверждения') !== 'СТЕРЕТЬ') return;
    await db.clearAll();
    toast('Все данные удалены');
  });
  return () => { offInstall(); offSync(); clearInterval(voiceTimer); window.removeEventListener('ultimate:voiceworker', paintVoice); window.removeEventListener('ultimate:whoop', paintWhoop); window.removeEventListener('ultimate:gcal', paintGcal); };
}
