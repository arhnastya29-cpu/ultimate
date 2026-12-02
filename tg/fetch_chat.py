#!/usr/bin/env python3
"""Выгрузить ПОЛНУЮ историю одного чата в tg/data/chat_<id>.json (только на этом Mac).

  .venv/bin/python fetch_chat.py <chat_id>
"""
import asyncio, json, os, sys
from collect import SESSION, DATA_DIR, load_config, nap

async def main(chat_id):
    api_id, api_hash = load_config()
    from telethon import TelegramClient
    from telethon.tl.types import MessageMediaDocument, MessageMediaPhoto
    client = TelegramClient(SESSION, api_id, api_hash)
    await client.connect()
    if not await client.is_user_authorized():
        print('not authorized'); return
    ent = await client.get_entity(chat_id)
    title = getattr(ent, 'title', None) or getattr(ent, 'first_name', '')
    people = {}
    try:
        async for u in client.iter_participants(ent):
            people[u.id] = {'name': f'{u.first_name or ""} {u.last_name or ""}'.strip(), 'username': u.username}
    except Exception as e:
        people = {'error': str(e)}
    out = []
    async for m in client.iter_messages(ent, reverse=True):
        s = m.sender
        name = (f'{getattr(s,"first_name","") or ""} {getattr(s,"last_name","") or ""}'.strip() or getattr(s,'title','')) if s else ''
        media = None
        if m.media:
            if isinstance(m.media, MessageMediaPhoto): media = 'photo'
            elif isinstance(m.media, MessageMediaDocument):
                fn = next((a.file_name for a in m.media.document.attributes if hasattr(a, 'file_name')), None)
                media = f'file:{fn}' if fn else f'doc:{m.media.document.mime_type}'
            else: media = type(m.media).__name__
        out.append({'id': m.id, 'date': m.date.isoformat(), 'from': name, 'from_id': getattr(s,'id',None),
                    'text': m.message or '', 'media': media, 'replyTo': m.reply_to.reply_to_msg_id if m.reply_to else None,
                    'pinned': bool(m.pinned), 'edited': m.edit_date.isoformat() if m.edit_date else None,
                    'fwd': bool(m.fwd_from), 'action': type(m.action).__name__ if m.action else None})
    os.makedirs(DATA_DIR, exist_ok=True)
    p = os.path.join(DATA_DIR, f'chat_{chat_id}.json')
    json.dump({'id': chat_id, 'title': title, 'participants': people, 'messages': out}, open(p, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print(p, len(out), 'messages;', title)
    await client.disconnect()

asyncio.run(main(int(sys.argv[1])))
