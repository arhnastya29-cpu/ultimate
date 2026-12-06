// Блоки заметок: локальная модель на Mac постоянно раскладывает заметки по блокам («Работа», «Личное», «Задачи»,
// «Справка»… и свои), чтобы лента не была кашей. Блоки лежат в коллекции noteFolders (синхронизируется), у заметки —
// folderId; что разложила модель, помечено folderBy 'ai', что переложил пользователь — 'me' (модель больше не трогает).
//   noteFolders: { id, name, icon (эмодзи), hint (что сюда относится — это читает модель), order, builtin? }
//   notes: + folderId (string|null), folderBy 'ai'|'me', folderAt, folderTries
import { db } from './db.js';
import { askPlain, aiReady } from './ai.js';

export const DEFAULT_FOLDERS = [
  { key: 'work', name: 'Работа', icon: '💼', hint: 'рабочие дела, проекты, встречи и созвоны, решения по работе, команда, клиенты, маркетинг, найм' },
  { key: 'tasks', name: 'Задачи', icon: '✅', hint: 'конкретные поручения и дела, что нужно сделать, напоминания, списки дел' },
  { key: 'personal', name: 'Личное', icon: '🌿', hint: 'здоровье, сон, спорт, семья, друзья, отношения, быт, покупки, путешествия, самочувствие' },
  { key: 'rules', name: 'Правила и наставления', icon: '📌', hint: 'правила, принципы, наставления и критика от наставника, как себя вести и говорить, цитаты' },
  { key: 'ideas', name: 'Идеи', icon: '💡', hint: 'идеи, мысли на потом, что можно попробовать' },
  { key: 'info', name: 'Справка', icon: '📎', hint: 'общая информация, факты, инструкции, ссылки, конспекты книг и статей, учебные заметки — просто знать' },
];
const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const parseJson = (raw) => { const m = String(raw || '').match(/\{[\s\S]*\}/); if (!m) return null; try { return JSON.parse(m[0]); } catch { return null; } };
const emit = () => window.dispatchEvent(new Event('ultimate:notesort'));
const BATCH = 12;
const MAX_TRIES = 3;

export const folders = () => [...db.all('noteFolders')].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.createdAt).localeCompare(String(b.createdAt)));
export const folderById = (id) => (id && db.get('noteFolders', id)) || null;
let seeded = false;
export function ensureFolders() {
  if (seeded) return folders();
  seeded = true;
  if (db.all('noteFolders').length) return folders();
  DEFAULT_FOLDERS.forEach((f, i) => db.add('noteFolders', { name: f.name, icon: f.icon, hint: f.hint, order: i, builtin: f.key }));
  return folders();
}
export function addFolder({ name, icon = '📁', hint = '' }) {
  name = cut(name, 40); if (!name) return null;
  const have = folders().find(f => f.name.toLowerCase() === name.toLowerCase()); if (have) return have;
  const rec = db.add('noteFolders', { name, icon: cut(icon, 4) || '📁', hint: cut(hint, 200), order: folders().length });
  emit(); return rec;
}
export function updateFolder(id, patch) { db.update('noteFolders', id, patch); emit(); }
export function removeFolder(id) {
  for (const n of db.all('notes')) if (n.folderId === id) db.update('notes', n.id, { folderId: null, folderBy: null, folderTries: 0 });
  db.remove('noteFolders', id); emit();
}
// Переложить руками: модель больше не трогает эту заметку.
export function setFolder(noteId, folderId) { db.update('notes', noteId, { folderId: folderId || null, folderBy: 'me', folderAt: new Date().toISOString() }); emit(); }
// Разложить заново то, что раскладывала модель (свои переносы остаются).
export function resetAiFolders() { for (const n of db.all('notes')) if (n.folderBy !== 'me' && n.folderId) db.update('notes', n.id, { folderId: null, folderBy: null, folderTries: 0 }); emit(); }

// Что ещё не разложено (сырые посты из Telegram без разбора не трогаем — они и в ленте скрыты).
export const unsorted = () => db.all('notes').filter(n => !n.folderId && !(n.tgPost && !n.aiReviewedAt && !n.pinned) && (n.folderTries || 0) < MAX_TRIES);
export const unsortedCount = () => unsorted().length;

let running = false;
export const isSorting = () => running;

// Одна партия: до BATCH заметок → модель выбирает блок для каждой.
async function sortBatch(list) {
  const fs = folders(); if (!fs.length) return 0;
  const byIndex = fs.map((f, i) => `${i + 1}. ${f.name}${f.hint ? ` — ${f.hint}` : ''}`).join('\n');
  const items = list.map((n, i) => {
    const meta = [n.type === 'idea' ? 'идея' : n.type === 'meeting' ? 'встреча' : n.type === 'recommendation' ? 'рекомендация' : n.type === 'insight' ? 'инсайт' : n.type === 'project-log' ? 'журнал проекта' : '', n.tgPost ? 'пост из Telegram-чата «Задачи»' : '', n.sourceTitle ? `источник: ${cut(n.sourceTitle, 40)}` : '', n.projectId ? 'связана с проектом' : '', (n.tags || []).length ? `теги: ${n.tags.slice(0, 5).join(', ')}` : ''].filter(Boolean).join('; ');
    return `${i + 1}) ${cut(n.title || '', 90)}${meta ? ` [${meta}]` : ''}\n${cut(String(n.body || '').replace(/\*\*|^#+\s*/gm, ''), 320)}`;
  }).join('\n\n');
  const raw = await askPlain(`Ты раскладываешь заметки пользователя по блокам. Блоки (номер, название, что сюда относится):
${byIndex}

Для каждой заметки выбери ОДИН самый подходящий блок по смыслу. Если заметка про работу, но это конкретное поручение — блок «Задачи»; если это правило или наставление — блок правил; конспект книги или общая информация — справка. Если совсем не подходит ничего — ближайший по смыслу, пустых ответов не оставляй.
Верни СТРОГО JSON: {"items":[{"n":1,"folder":<номер блока>}, …]} — по одному элементу на каждую заметку, n — номер заметки.

Заметки:
${items}`, { json: true, maxTokens: 400 + list.length * 20 });
  const j = parseJson(raw);
  const got = new Map();
  for (const it of (Array.isArray(j?.items) ? j.items : [])) { const n = Number(it?.n), f = Number(it?.folder); if (n >= 1 && n <= list.length && f >= 1 && f <= fs.length) got.set(n, fs[f - 1].id); }
  let done = 0;
  const at = new Date().toISOString();
  list.forEach((n, i) => {
    const fid = got.get(i + 1);
    if (fid) { db.update('notes', n.id, { folderId: fid, folderBy: 'ai', folderAt: at }); done++; }
    else db.update('notes', n.id, { folderTries: (n.folderTries || 0) + 1 });
  });
  return done;
}

// Разложить всё, что ждёт (партиями). Возвращает число разложенных.
export async function sortPending({ max = 20 } = {}) {
  if (running || !aiReady()) return 0;
  ensureFolders();
  running = true; emit();
  let total = 0, batches = 0;
  try {
    while (batches++ < max) {
      const list = unsorted().slice(0, BATCH);
      if (!list.length) break;
      try { total += await sortBatch(list); }
      catch (e) { console.warn('note sort', e); for (const n of list) db.update('notes', n.id, { folderTries: (n.folderTries || 0) + 1 }); }
      emit();
    }
  } finally { running = false; emit(); }
  return total;
}

// Наблюдатель на устройстве с моделью: новые заметки раскладываются через ~10 с, остальное — раз в 5 минут.
let watch = false;
export function startNoteSortWatch() {
  if (watch) return; watch = true;
  const auto = () => { if (db.settings().noteSortAuto !== false) sortPending(); };
  let tm = null;
  db.subscribe((col) => { if (col === 'notes' || col === 'noteFolders' || col === '*') { clearTimeout(tm); tm = setTimeout(auto, 10000); } });
  setTimeout(auto, 25000);
  setInterval(auto, 5 * 60 * 1000);
  window.addEventListener('ultimate:ai', () => { if (aiReady()) setTimeout(auto, 4000); });
}
