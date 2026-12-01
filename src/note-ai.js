// Разбор быстрых и голосовых заметок локальной моделью: итог в 2–4 предложения, задачи (с датами, если названы),
// решения и идеи. Заметка создаётся сразу (из окна «Записать», тип «Голос + разбор»), помечается aiPending и
// разбирается там, где есть модель: на Mac — сразу или фоновым наблюдателем (заметки с телефона приходят синхронизацией).
import { db } from './db.js';
import { askPlain, aiReady } from './ai.js';
import { addTask } from './model.js';
import { today } from './ui.js';

const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const parseJson = (raw) => { const m = String(raw || '').match(/\{[\s\S]*\}/); if (!m) return null; try { return JSON.parse(m[0]); } catch { return null; } };
const WD = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
const busy = new Set();
export const isReviewing = (id) => busy.has(id);
export const pendingNotes = () => db.all('notes').filter(n => n.aiPending);

export async function reviewNote(id) {
  const n = db.get('notes', id);
  if (!n || busy.has(id)) return null;
  if (!aiReady()) return null;
  const text = String(n.rawText || n.body || n.title || '').trim();
  if (!text) { db.update('notes', id, { aiPending: false }); return null; }
  busy.add(id); window.dispatchEvent(new Event('ultimate:noteai'));
  try {
    const people = db.all('people').map(p => p.name).slice(0, 30);
    const raw = await askPlain(`Ты — ассистент. Сегодня ${today()} (${WD[new Date().getDay()]}). Ниже — ${n.tgPost ? 'пост пользователя из его личного Telegram-чата для заметок и задач (пишет сам себе)' : 'быстрая заметка пользователя (надиктована или написана на ходу)'}. Разбери её и верни СТРОГО JSON:
{
  "title": "короткое название заметки, 3–7 слов",
  "summary": "итог: о чём заметка, 2–4 предложения по делу (если это одна мысль — перескажи её чётче)",
  "tasks": [{"title": "что сделать, в повелительной форме", "date": "YYYY-MM-DD, если срок назван или вычисляется (завтра, в пятницу), иначе null", "who": "кому обещано или с кем связано, если есть имя, иначе null", "important": false}],
  "decisions": ["решения и договорённости, если есть"],
  "ideas": ["идеи, если есть"]
}
Правила: задачи — только реальные действия из текста, без выдумок; пустые списки оставляй пустыми; только по-русски.${people.length ? `\nЛюди пользователя (для поля who): ${people.join(', ')}.` : ''}

Заметка:
${text.slice(0, 6000)}`, { json: true, maxTokens: 1200 });
    const j = parseJson(raw); if (!j) throw new Error('Модель ответила не по форме');
    const tasks = (Array.isArray(j.tasks) ? j.tasks : []).filter(t => t && t.title).slice(0, 10);
    const made = [];
    for (const t of tasks) {
      const who = t.who ? db.all('people').find(p => p.name.toLowerCase().startsWith(String(t.who).toLowerCase().slice(0, 4))) : null;
      const rec = addTask({ title: cut(t.title, 140), date: /^\d{4}-\d{2}-\d{2}$/.test(String(t.date || '')) ? t.date : null, priority: t.important ? 1 : 2, personId: who?.id || null, source: who ? 'promise' : 'manual', tags: [n.tgPost ? 'telegram' : 'голос'], notes: `Из заметки «${cut(j.title || n.title, 60)}»`, link: { kind: 'note', noteId: n.id, label: cut(j.title || n.title, 60) } });
      if (rec) made.push(rec);
    }
    const body = [
      j.summary ? `**Итог**\n${String(j.summary).trim()}` : '',
      made.length ? `**Задачи**\n${made.map(t => `- ${t.title}${t.date ? ` — ${t.date}` : ''}`).join('\n')}` : '',
      (Array.isArray(j.decisions) && j.decisions.length) ? `**Решения**\n${j.decisions.slice(0, 6).map(x => `- ${cut(x, 200)}`).join('\n')}` : '',
      (Array.isArray(j.ideas) && j.ideas.length) ? `**Идеи**\n${j.ideas.slice(0, 6).map(x => `- ${cut(x, 200)}`).join('\n')}` : '',
      `**Расшифровка**\n${text}`,
    ].filter(Boolean).join('\n\n');
    db.update('notes', id, { title: cut(j.title || n.title, 100), body, rawText: text, aiPending: false, aiReviewedAt: new Date().toISOString(), aiTasks: made.length });
    return { tasks: made, summary: j.summary || '' };
  } catch (e) {
    db.update('notes', id, { aiError: String(e.message || e).slice(0, 120), aiTries: (n.aiTries || 0) + 1, ...((n.aiTries || 0) >= 2 ? { aiPending: false } : {}) });
    throw e;
  } finally { busy.delete(id); window.dispatchEvent(new Event('ultimate:noteai')); }
}

// Фоновый разбор на устройстве с моделью: ждущие заметки (в том числе пришедшие с телефона) — по одной.
let watch = false, running = false;
export async function processPending() {
  if (running || !aiReady()) return;
  running = true;
  try { for (const n of pendingNotes().slice(0, 5)) { try { await reviewNote(n.id); } catch (e) { console.warn('note review', e); } } }
  finally { running = false; }
}
export function startNotesWatch() {
  if (watch) return; watch = true;
  let tm = null;
  db.subscribe((col) => { if (col === 'notes' || col === '*') { clearTimeout(tm); tm = setTimeout(processPending, 8000); } });
  setTimeout(processPending, 15000);
  setInterval(processPending, 5 * 60 * 1000);
  window.addEventListener('ultimate:ai', () => { if (aiReady()) setTimeout(processPending, 3000); });
}
