// Голосовой ввод везде: у каждого поля для текста (textarea и input с data-mic) появляется кнопка микрофона.
// Распознавание — Web Speech API браузера (ru-RU); текст дописывается в поле, события input/change отправляются,
// чтобы сработали автосохранение и подсказки. Окно «Записать» и панель помощника имеют свои кнопки (data-no-mic).
import { toast } from './ui.js';

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
export const voiceSupported = () => !!SR;
let active = null;   // { rec, btn } — одновременно слушает только одно поле

export function attachMic(el) {
  if (!SR || el.dataset.micDone || el.type === 'hidden') return;
  el.dataset.micDone = '1';
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'mic-btn'; btn.setAttribute('aria-label', 'Надиктовать'); btn.title = 'Надиктовать';
  btn.innerHTML = '<span class="mic-dot"></span>';
  el.insertAdjacentElement('afterend', btn);
  btn.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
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
  if (!SR) return;
  const SEL = 'textarea:not([data-no-mic]):not([data-mic-done]), input[data-mic]:not([data-mic-done])';
  const enhance = (root) => { if (root.matches?.(SEL)) attachMic(root); root.querySelectorAll?.(SEL).forEach(attachMic); };
  enhance(document.body);
  new MutationObserver((muts) => { for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1) enhance(n); }).observe(document.body, { childList: true, subtree: true });
}
