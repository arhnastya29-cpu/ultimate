// Чат-заметки из Telegram (например, группа «Задачи», где пользователь пишет сам себе).
// На Mac: сборщик tg/channel.py держит всю историю в tg/data/channel.json; этот модуль превращает каждый пост в
// заметку (id tg_post_<chat>_<msgId>, источник «Telegram · <название>»), новые посты помечает aiPending — их
// разбирает локальная модель (note-ai.js: итог, задачи, решения, идеи). Заметки синхронизируются на телефон.
// Сводка по всему чату, сделанная ассистентом (tg/data/channel_digest.json), становится закреплённой заметкой.
import { db } from './db.js';
import * as tg from './tg.js';

const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const dayOf = (iso) => { const d = new Date(iso); return isNaN(d) ? new Date().toISOString().slice(0, 10) : new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const titleOf = (text) => cut(String(text || '').split('\n').map(x => x.trim()).find(Boolean) || 'Пост', 90);
export const postNoteId = (chat, id) => `tg_post_${String(chat).replace('-', 'm')}_${id}`;
export const digestNoteId = (chat) => `tg_channel_digest_${String(chat).replace('-', 'm')}`;

let last = null;    // последний ответ /__tg/channel (для статуса)
export const channelInfo = () => last;
export const channelNotes = () => db.all('notes').filter(n => n.tgPost);

// Импорт новых постов. Первый раз: вся история становится заметками, разбор моделью — только для постов за
// последние recentDays дней (старые задачи, скорее всего, уже сделаны). Дальше — каждый новый пост.
export async function importChannelPosts({ recentDays = 7 } = {}) {
  const d = await tg.loadChannel();
  if (!d) return null;
  last = d;
  const posts = Array.isArray(d.posts) ? d.posts : [];
  const chans = d.channels || {};
  const firstRun = !db.settings().tgNotesImportedAt;
  const edge = Date.now() - recentDays * 86400000;
  let added = 0, updated = 0;
  for (const p of posts) {
    const id = postNoteId(p.chat, p.id);
    const name = chans[p.chat]?.name || 'Telegram';
    const cur = db.get('notes', id);
    const link = chans[p.chat]?.username ? `https://t.me/${chans[p.chat].username}/${p.id}` : '';
    if (!cur) {
      const fresh = !firstRun || new Date(p.date).getTime() >= edge;
      db.upsert('notes', {
        id, type: 'note', title: titleOf(p.text), body: p.text, rawText: p.text, date: dayOf(p.date),
        tags: ['telegram', String(name).toLowerCase()], personId: null, projectId: null, goalId: null, pinned: !!p.pinned, quote: false,
        sourceType: 'other', sourceTitle: `Telegram · ${name}`, sourceAuthor: '', sourceUrl: link, kind: 'idea',
        aiPending: fresh, tgPost: { chat: p.chat, id: p.id, editedAt: p.editedAt || null, at: p.date },
        createdAt: p.date,
      });
      added++;
    } else if ((p.editedAt || null) !== (cur.tgPost?.editedAt || null)) {
      // пост отредактирован: обновляем текст; если модель уже разбирала — разберёт заново
      db.update('notes', id, { rawText: p.text, body: cur.aiReviewedAt ? cur.body : p.text, title: cur.aiReviewedAt ? cur.title : titleOf(p.text), aiPending: true, tgPost: { ...cur.tgPost, editedAt: p.editedAt || null } });
      updated++;
    }
  }
  for (const g of Array.isArray(d.digests) ? d.digests : []) {
    if (!g || !g.chat || !g.body) continue;
    const id = digestNoteId(g.chat);
    const cur = db.get('notes', id);
    if (cur && cur.digestAt === g.at) continue;
    const name = chans[g.chat]?.name || 'Telegram';
    db.upsert('notes', {
      ...(cur || {}), id, type: 'insight', title: g.title || `Главное из «${name}»`, body: g.body, date: dayOf(g.at || new Date().toISOString()),
      tags: ['telegram', String(name).toLowerCase(), 'главное'], pinned: true, quote: false,
      sourceType: 'other', sourceTitle: `Telegram · ${name}`, sourceAuthor: '', sourceUrl: '', kind: 'summary',
      digestAt: g.at, tgDigest: { chat: g.chat }, createdAt: cur?.createdAt || g.at,
    });
    updated++;
  }
  if (added || updated || firstRun) db.setSettings({ tgNotesImportedAt: new Date().toISOString() });
  if (added || updated) window.dispatchEvent(new Event('ultimate:tg'));
  return { added, updated, posts: posts.length, channels: Object.values(chans).map(c => c.name) };
}
