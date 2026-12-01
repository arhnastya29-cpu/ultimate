#!/usr/bin/env python3
"""Сбор постов из личных каналов-заметок пользователя (например, канал «Задачи», где он один участник).

Такие каналы — записная книжка: ULTIMATE забирает оттуда посты и превращает их в заметки, из которых локальная
модель достаёт задачи, рекомендации и мысли. Всё остаётся на этом Mac: посты — в tg/data/channel.json.

Какие чаты читаем: только названные в tg/config.json → "notes_channels": ["Задачи"] (канал или группа,
где пользователь пишет сам себе). Первый раз читается вся история (до 3000 постов на чат), дальше — только новое. Вызывается из collect.py после обычного сбора; можно и отдельно:

  python3 channel.py            — дособрать новые посты
  python3 channel.py --list     — показать, какие каналы попали бы в сбор
"""
import asyncio
import json
import os
import random
import sys
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG = os.path.join(HERE, 'config.json')
SESSION = os.path.join(HERE, 'ultimate')
DATA_DIR = os.path.join(HERE, 'data')
DATA = os.path.join(DATA_DIR, 'channel.json')
FIRST_LIMIT = 3000      # глубина первого чтения канала
PER_RUN = 500           # новых постов за один сбор на канал (остальное дочитается в следующий раз)
PAUSE = (3.0, 6.5)
FLOOD_MAX_WAIT = 300


def out(obj):
    print(json.dumps(obj, ensure_ascii=False))


def load_config():
    try:
        with open(CONFIG, encoding='utf-8') as f:
            c = json.load(f)
        titles = [str(t).strip().lower() for t in (c.get('notes_channels') or []) if str(t).strip()]
        return int(c['api_id']), str(c['api_hash']), titles
    except Exception:
        return None, None, []


def load_data():
    try:
        with open(DATA, encoding='utf-8') as f:
            d = json.load(f)
        d.setdefault('channels', {}); d.setdefault('posts', [])
        return d
    except Exception:
        return {'channels': {}, 'posts': [], 'syncedAt': None}


def save_data(d):
    os.makedirs(DATA_DIR, exist_ok=True)
    tmp = DATA + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(d, f, ensure_ascii=False)
    os.replace(tmp, DATA)


def wanted(ent, titles):
    """Чат-заметки: канал или группа, чьё название есть в config.json → notes_channels."""
    from telethon.tl.types import Channel, Chat
    if not isinstance(ent, (Channel, Chat)):
        return False
    return (getattr(ent, 'title', '') or '').strip().lower() in titles


async def resolve(client, titles, data):
    """Найти чаты-заметки: известные — по id (без просмотра всех диалогов), новые названия — проходом по диалогам."""
    found = {}
    for cid, ch in list(data['channels'].items()):
        if (ch.get('name') or '').lower() in titles:
            try:
                found[cid] = await client.get_input_entity(int(cid))
            except Exception:
                pass
    missing = [t for t in titles if t not in {(ch.get('name') or '').lower() for ch in data['channels'].values()}]
    if missing:
        async for dlg in client.iter_dialogs():
            ent = dlg.entity
            if wanted(ent, missing):
                cid = str(dlg.id)
                data['channels'][cid] = {'id': cid, 'name': ent.title, 'username': getattr(ent, 'username', None) or None,
                                         'lastAt': dlg.date.isoformat() if dlg.date else None}
                found[cid] = ent
    return found


async def collect_channels(client, titles):
    """Прочитать новые посты из чатов-заметок. Возвращает сводку для ответа сборщика."""
    data = load_data()
    if not titles:
        return {'channels': 0, 'posts': len(data['posts']), 'added': 0, 'names': []}
    known = {(p['chat'], p['id']) for p in data['posts']}
    last_id = {}
    for p in data['posts']:
        last_id[p['chat']] = max(last_id.get(p['chat'], 0), p['id'])
    added = 0
    found = await resolve(client, titles, data)
    for cid, ent in found.items():
        ch = data['channels'][cid]
        min_id = last_id.get(cid, 0)
        await asyncio.sleep(random.uniform(*PAUSE))
        limit = PER_RUN if min_id else FIRST_LIMIT
        try:
            async for msg in client.iter_messages(ent, limit=limit, min_id=min_id, wait_time=random.uniform(*PAUSE)):
                text = msg.message or ''
                if not text:
                    continue
                key = (cid, msg.id)
                if key in known:
                    continue
                known.add(key)
                data['posts'].append({'id': msg.id, 'chat': cid, 'text': text[:6000], 'date': msg.date.isoformat(),
                                      'editedAt': msg.edit_date.isoformat() if msg.edit_date else None,
                                      'pinned': bool(getattr(msg, 'pinned', False))})
                added += 1
                if msg.date:
                    ch['lastAt'] = max(ch.get('lastAt') or '', msg.date.isoformat())
            ch.pop('error', None)
        except Exception as e:
            ch['error'] = e.__class__.__name__
            if 'FloodWait' in e.__class__.__name__:
                break
    data['posts'].sort(key=lambda p: (p['date'], p['id']))
    data['syncedAt'] = datetime.now(timezone.utc).isoformat()
    save_data(data)
    return {'channels': len(found), 'posts': len(data['posts']), 'added': added, 'names': [data['channels'][c]['name'] for c in found]}


async def main(mode):
    api_id, api_hash, titles = load_config()
    if not api_id:
        out({'ok': False, 'error': 'Нет tg/config.json с api_id и api_hash'})
        return
    from telethon import TelegramClient
    client = TelegramClient(SESSION, api_id, api_hash, flood_sleep_threshold=FLOOD_MAX_WAIT)
    await client.connect()
    if not await client.is_user_authorized():
        out({'ok': False, 'error': 'Вход в Telegram не выполнен: запустите tg/login.command'})
        await client.disconnect()
        return
    if mode == 'list':
        data = load_data()
        found = await resolve(client, titles, data)
        out({'ok': True, 'channels': [{'id': c, 'name': data['channels'][c]['name']} for c in found]})
    else:
        r = await collect_channels(client, titles)
        out({'ok': True, **r})
    await client.disconnect()


if __name__ == '__main__':
    asyncio.run(main('list' if '--list' in sys.argv else 'collect'))
