// Разбор переписки моделью: по кнопке и сам (на Mac после каждого сбора). Итоги (без переписки) сохраняются
// через tg.saveSummary → при включённой настройке попадают в базу и синхронизируются на телефон.
import { db } from './db.js';
import { askPlain, aiReady, aiProvider } from './ai.js';
import { today } from './ui.js';
import * as tg from './tg.js';

const parseJson = (raw) => { const m = String(raw || '').match(/\{[\s\S]*\}/); if (!m) return null; try { return JSON.parse(m[0]); } catch { return null; } };
let busy = false;
export const isReviewing = () => busy;
export const cloudBlocked = () => aiProvider() === 'claude' && !tg.prefs().allowCloud;

export async function review({ hours = tg.prefs().hours } = {}) {
  if (busy) return null;
  if (!aiReady()) throw new Error('Помощник не подключён');
  if (cloudBlocked()) throw new Error('Разрешите отправку в Claude (вкладка «Разбор») или переключитесь на локальную модель');
  const tr = tg.transcript({ hours });
  if (!tr.messages) throw new Error('Нет сообщений за выбранный период');
  busy = true; window.dispatchEvent(new Event('ultimate:tg'));
  try {
    const raw = await askPlain(tg.analysisPrompt(tr.text, { name: db.settings().name || '' }), { json: true, maxTokens: 2200 });
    const result = parseJson(raw);
    if (!result) throw new Error('Модель ответила не по форме. Попробуйте ещё раз.');
    tg.saveSummary({ date: today(), result, chats: tr.chats, messages: tr.messages, syncedAt: tg.tgData()?.syncedAt || null });
    return result;
  } finally { busy = false; window.dispatchEvent(new Event('ultimate:tg')); }
}

export async function reviewGroup(chatId) {
  if (busy) return null;
  if (!aiReady()) throw new Error('Помощник не подключён');
  if (cloudBlocked()) throw new Error('Разрешите отправку в Claude или переключитесь на локальную модель');
  const tr = tg.groupTranscript(chatId);
  if (!tr.messages) throw new Error('В группе нет сообщений');
  busy = true; window.dispatchEvent(new Event('ultimate:tg'));
  try {
    const raw = await askPlain(tg.groupPrompt(chatId, tr.text, { name: db.settings().name || '' }), { json: true, maxTokens: 1800 });
    const result = parseJson(raw);
    if (!result) throw new Error('Модель ответила не по форме. Попробуйте ещё раз.');
    tg.saveGroupSummary(chatId, { result, messages: tr.messages });
    return result;
  } finally { busy = false; window.dispatchEvent(new Event('ultimate:tg')); }
}

// Разбор одного личного чата целиком (последние 120 сообщений, до 11 тыс. знаков)
export async function reviewPerson(chatId) {
  if (busy) return null;
  if (!aiReady()) throw new Error('Помощник не подключён');
  if (cloudBlocked()) throw new Error('Разрешите отправку в Claude или переключитесь на локальную модель');
  const tr = tg.groupTranscript(chatId, { maxChars: 11000, limit: 120 });
  if (!tr.messages) throw new Error('В чате нет сообщений за две недели');
  busy = true; window.dispatchEvent(new Event('ultimate:tg'));
  try {
    const raw = await askPlain(tg.personChatPrompt(chatId, tr.text, { name: db.settings().name || '' }), { json: true, maxTokens: 2200 });
    const result = parseJson(raw);
    if (!result) throw new Error('Модель ответила не по форме. Попробуйте ещё раз.');
    tg.savePersonSummary(chatId, { result, messages: tr.messages });
    return result;
  } finally { busy = false; window.dispatchEvent(new Event('ultimate:tg')); }
}

// Авторазбор на Mac: когда после последнего разбора пришли новые сообщения (сбор новее итога) и прошло ≥ 2 ч,
// либо разбора за сегодня ещё нет. Только локальная модель или Claude с разрешением.
export async function autoReview() {
  const s = db.settings();
  if (s.chatsAutoReview === false || busy || !aiReady() || cloudBlocked()) return null;
  const data = tg.tgData(); if (!data?.messages?.length) return null;
  const last = tg.lastSummary();
  const fresh = last && last.date === today();
  const newer = data.syncedAt && (!last?.syncedAt || data.syncedAt > last.syncedAt);
  const old = !last || Date.now() - new Date(last.at).getTime() > 2 * 3600 * 1000;
  if (fresh && !(newer && old)) return null;
  if (!tg.messagesSince(tg.prefs().hours || 24).length) return null;
  try { return await review(); } catch (e) { console.warn('autoReview', e); return null; }
}

// Важные чаты разбираются сами по одному: когда в чате появились сообщения новее последнего разбора
// (не чаще раза в 2 часа на чат, до 4 чатов за проход, чтобы не занимать модель надолго).
export async function autoReviewImportant() {
  const s = db.settings();
  if (s.chatsAutoReview === false || busy || !aiReady() || cloudBlocked()) return 0;
  const data = tg.tgData(); if (!data?.messages?.length) return 0;
  const persons = tg.personSummaries(), groups = tg.groupSummaries();
  let n = 0;
  for (const id of tg.vipIds()) {
    if (n >= 4) break;
    const chat = data.chats[id]; if (!chat) continue;
    const last = chat.kind === 'group' ? groups[id] : persons[id];
    const newest = tg.lastMessageAt(id); if (!newest) continue;
    if (last && (last.at >= newest || Date.now() - new Date(last.at).getTime() < 2 * 3600 * 1000)) continue;
    try { if (chat.kind === 'group') await reviewGroup(id); else await reviewPerson(id); n++; } catch (e) { console.warn('autoReviewImportant', chat.name, e); }
  }
  return n;
}

// Пока приложение открыто на Mac: раз в 20 минут подтянуть свежий сбор с диска (сервер собирает сам) и разобрать.
let watch = false;
// Посты из чатов-заметок → заметки (на Mac, вместе с подгрузкой переписки)
async function importNotes() { try { const m = await import('./tg-notes.js'); return await m.importChannelPosts(); } catch (e) { console.warn('tg notes', e); return null; } }
export function startChatsWatch() {
  if (watch) return; watch = true;
  const tick = async () => { try { if (await tg.autoLoad()) { if (tg.tgStatus()?.session) await tg.load(); await importNotes(); await autoReview(); await autoReviewImportant(); } } catch (e) { console.warn('chats watch', e); } };
  setTimeout(tick, 20000);
  setInterval(tick, 20 * 60 * 1000);
}
