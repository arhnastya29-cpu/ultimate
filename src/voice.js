// Голосовой ввод везде: у каждого поля для текста (textarea и input с data-mic) появляется кнопка микрофона.
// Распознавание — Web Speech API браузера (ru-RU); текст дописывается в поле, события input/change отправляются,
// чтобы сработали автосохранение и подсказки. Окно «Записать» и панель помощника имеют свои кнопки (data-no-mic).
import { toast } from './ui.js';

import * as VR from './voice-rec.js';

const noSR = (() => { try { return localStorage.getItem('ultimate_no_sr') === '1'; } catch { return false; } })();   // отладка: как iPhone без распознавания
const SR = noSR ? null : (window.SpeechRecognition || window.webkitSpeechRecognition);
export const voiceSupported = () => !!SR || VR.dictationSupported();
let active = null;   // { rec, btn } — одновременно слушает только одно поле

// Без распознавания в браузере (PWA на iPhone): звук уходит на компьютер пользователя, текст возвращается в поле.
export async function dictateInto(el, btn, { onDone } = {}) {
  if (VR.dictationActive()) { await VR.dictationStop(); return; }
  const base = el.value ? el.value.replace(/\s+$/, '') + (el.value.trim() ? ' ' : '') : '';
  const setText = (t) => { el.value = base + t; el.dispatchEvent(new Event('input', { bubbles: true })); };
  try {
    await VR.dictationStart({
      onText: (t) => setText(t),
      onState: (st, msg) => {
        btn.classList.toggle('rec', st === 'rec'); btn.classList.toggle('wait', st === 'wait');
        if (st === 'silent') toast('Компьютер с распознаванием не отвечает. Запись идёт, текст появится, когда он включится', 5000);
        if (st === 'error') toast('Облако недоступно: ' + msg, 4000);
        if (st === 'done' || st === 'timeout') { btn.classList.remove('rec', 'wait'); el.dispatchEvent(new Event('change', { bubbles: true })); if (st === 'timeout') toast('Компьютер не ответил, текст не получен', 5000); else onDone?.(el.value); }
      },
    });
    toast('Говорите. Нажмите микрофон ещё раз, чтобы закончить: текст придёт с компьютера', 3500);
  } catch (e) { btn.classList.remove('rec', 'wait'); toast(String(e.message || e), 5000); }
}

export function attachMic(el) {
  if (el.dataset.micDone || el.type === 'hidden' || (el.tagName === 'INPUT' && el.offsetWidth && el.offsetWidth < 160)) return;   // узкие поля (даты, числа) — без кнопки
  if (!SR && !VR.dictationSupported()) return;
  el.dataset.micDone = '1';
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'mic-btn'; btn.setAttribute('aria-label', 'Надиктовать'); btn.title = 'Надиктовать';
  btn.innerHTML = '<span class="mic-dot"></span>';
  el.insertAdjacentElement('afterend', btn);
  if (!SR) btn.title = 'Надиктовать: звук распознаёт ваш компьютер, текст появится в поле';
  btn.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    if (!SR) { dictateInto(el, btn); return; }
    if (active?.btn === btn) { active.rec.stop(); return; }
    if (active) { try { active.rec.stop(); } catch {} }
    const rec = new SR(); rec.lang = 'ru-RU'; rec.interimResults = true; rec.continuous = true;
    const base = el.value ? el.value.replace(/\s+$/, '') + (el.tagName === 'TEXTAREA' && el.value.trim() ? ' ' : '') : '';
    let finalText = '';
    active = { rec, btn }; btn.classList.add('rec');
    rec.onresult = (ev) => {
      let interim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) { const r = ev.results[i]; if (r.isFinal) finalText += r[0].transcript + ' '; else interim += r[0].transcript; }
      el.value = (base + finalText + interim).replace(/\s+$/, '') ;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    rec.onerror = (ev) => { if (ev.error === 'not-allowed') toast('Нет доступа к микрофону: разрешите его в настройках браузера'); else if (ev.error !== 'no-speech' && ev.error !== 'aborted') toast('Микрофон недоступен'); };
    rec.onend = () => { btn.classList.remove('rec'); if (active?.rec === rec) active = null; el.dispatchEvent(new Event('change', { bubbles: true })); el.focus(); };
    try { rec.start(); } catch { btn.classList.remove('rec'); active = null; }
  });
}

export function initVoice() {
  if (!SR && !VR.dictationSupported()) return;
  // Все многострочные поля, а также обычные текстовые поля в формах (.field): название, главное событие, заметка…
  const SEL = 'textarea:not([data-no-mic]):not([data-mic-done]), input[data-mic]:not([data-mic-done]), .field input:not([type]):not([data-no-mic]):not([data-mic-done]), .field input[type=text]:not([data-no-mic]):not([data-mic-done])';
  const enhance = (root) => { if (root.matches?.(SEL)) attachMic(root); root.querySelectorAll?.(SEL).forEach(attachMic); };
  enhance(document.body);
  new MutationObserver((muts) => { for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1) enhance(n); }).observe(document.body, { childList: true, subtree: true });
}
