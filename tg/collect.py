#!/usr/bin/env python3
"""Сбор сообщений из Telegram для раздела «Чаты» в ULTIMATE.

Читает личные чаты и группы (каналы и ботов пропускает) от имени пользователя через
официальный клиентский API Telegram (библиотека Telethon). Всё остаётся на этом Mac:
ключи — в tg/config.json, вход — в tg/ultimate.session, сообщения — в tg/data/messages.json.

  python3 collect.py            — дособрать новые сообщения (первый раз: за последние 7 дней; не чаще раза в 10 минут)
  python3 collect.py --force    — то же без ограничения по времени
  python3 collect.py --status   — только проверить, выполнен ли вход
  python3 collect.py --login    — интерактивный вход (номер телефона, код из Telegram)
"""
import asyncio
import json
import os
import random
import sys
import time
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG = os.path.join(HERE, 'config.json')
SESSION = os.path.join(HERE, 'ultimate')
DATA_DIR = os.path.join(HERE, 'data')
DATA = os.path.join(DATA_DIR, 'messages.json')
KEEP_DAYS = 14          # сколько дней держим сообщения
FIRST_DAYS = 7          # глубина первого сбора
MAX_PER_CHAT = 200      # не больше сообщений на чат за один сбор
MAX_TOTAL = 1500        # и не больше сообщений за один сбор вообще (остальное дочитается в следующий раз)
MAX_CHATS = 150         # самые свежие диалоги
MIN_INTERVAL_MIN = 10   # чаще этого сбор не запускается (кроме --force)
# Бережный режим, чтобы Telegram не счёл активность подозрительной: между запросами пауза 3–6.5 с вразброс,
# при flood wait ждём столько, сколько просит Telegram (до 5 минут), один сбор за раз.
PAUSE = (3.0, 6.5)
FLOOD_MAX_WAIT = 300


async def nap():
    await asyncio.sleep(random.uniform(*PAUSE))


def out(obj):
    print(json.dumps(obj, ensure_ascii=False))


def load_config():
    try:
        with open(CONFIG, encoding='utf-8') as f:
            c = json.load(f)
        return int(c['api_id']), str(c['api_hash'])
    except Exception:
        return None, None


def load_data():
    try:
        with open(DATA, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return {'chats': {}, 'messages': [], 'syncedAt': None, 'me': None}


def save_data(d):
    os.makedirs(DATA_DIR, exist_ok=True)
    tmp = DATA + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(d, f, ensure_ascii=False)
    os.replace(tmp, DATA)


async def main(mode):
    api_id, api_hash = load_config()
    if not api_id:
        out({'ok': False, 'error': 'Нет tg/config.json с api_id и api_hash', 'configured': False})
        return
    from telethon import TelegramClient
    from telethon.tl.types import User, Chat, Channel

    client = TelegramClient(SESSION, api_id, api_hash, flood_sleep_threshold=FLOOD_MAX_WAIT)
    if mode == 'login':
        await client.start()          # спросит номер, код и пароль двухэтапной защиты прямо в Терминале
        me = await client.get_me()
        out({'ok': True, 'me': f'{me.first_name or ""} {me.last_name or ""}'.strip()})
        await client.disconnect()
        return

    await client.connect()
    if not await client.is_user_authorized():
        out({'ok': False, 'error': 'Вход в Telegram не выполнен: запустите tg/login.command', 'configured': True, 'authorized': False})
        await client.disconnect()
        return
    if mode == 'status':
        me = await client.get_me()
        out({'ok': True, 'configured': True, 'authorized': True, 'me': f'{me.first_name or ""} {me.last_name or ""}'.strip()})
        await client.disconnect()
        return

    data = load_data()
    if mode != 'force' and data.get('syncedAt'):
        try:
            last = datetime.fromisoformat(data['syncedAt'])
            if datetime.now(timezone.utc) - last < timedelta(minutes=MIN_INTERVAL_MIN):
                out({'ok': True, 'added': 0, 'skipped': True, 'chats': len(data.get('chats', {})), 'messages': len(data.get('messages', [])), 'syncedAt': data['syncedAt']})
                await client.disconnect()
                return
        except Exception:
            pass
    me = await client.get_me()
    data['me'] = {'id': me.id, 'name': f'{me.first_name or ""} {me.last_name or ""}'.strip()}
    now = datetime.now(timezone.utc)
    first_edge = now - timedelta(days=FIRST_DAYS)
    keep_edge = now - timedelta(days=KEEP_DAYS)
    known = {(m['chat'], m['id']) for m in data['messages']}
    last_id = {}
    for m in data['messages']:
        last_id[m['chat']] = max(last_id.get(m['chat'], 0), m['id'])

    try:
        with open(CONFIG, encoding='utf-8') as f:
            notes_titles = [str(t).strip().lower() for t in (json.load(f).get('notes_channels') or []) if str(t).strip()]
    except Exception:
        notes_titles = []
    added = 0
    chats_seen = 0
    seen = set()                                # чаты из списка диалогов в этом сборе
    names = {}                                  # имена собеседников из списка диалогов — без лишних запросов
    dialogs = []
    async for dlg in client.iter_dialogs(limit=MAX_CHATS):
        dialogs.append(dlg)
        if isinstance(dlg.entity, User):
            names[dlg.entity.id] = f'{dlg.entity.first_name or ""} {dlg.entity.last_name or ""}'.strip() or dlg.entity.username or ''
    for dlg in dialogs:
        if added >= MAX_TOTAL:
            break
        ent = dlg.entity
        if isinstance(ent, User):
            if ent.bot or ent.deleted or ent.is_self:
                continue
            kind = 'user'
            name = f'{ent.first_name or ""} {ent.last_name or ""}'.strip() or ent.username or str(ent.id)
        elif isinstance(ent, Chat):
            kind = 'group'
            name = ent.title
        elif isinstance(ent, Channel):
            if not ent.megagroup:
                continue               # каналы-рассылки — это «Сигналы», не переписка
            kind = 'group'
            name = ent.title
        else:
            continue
        if name.strip().lower() in notes_titles:
            continue                   # чат-заметки читает channel.py целиком
        cid = str(dlg.id)
        chats_seen += 1
        seen.add(cid)
        chat = data['chats'].get(cid, {})
        chat.update({'id': cid, 'name': name, 'kind': kind, 'unread': dlg.unread_count or 0,
                     'lastAt': dlg.date.isoformat() if dlg.date else None,
                     'username': getattr(ent, 'username', None) or None})
        data['chats'][cid] = chat
        if dlg.date and dlg.date < keep_edge:
            continue                   # давно молчащий чат: имя и дату запомнили (для «давно не общались»), сообщения не читаем
        min_id = last_id.get(cid, 0)
        if min_id and dlg.message and dlg.message.id <= min_id:
            continue                   # в этом чате ничего нового — запрос не нужен
        await nap()
        try:
            async for msg in client.iter_messages(ent, limit=min(MAX_PER_CHAT, MAX_TOTAL - added), min_id=min_id, wait_time=random.uniform(*PAUSE)):
                if not msg.date or msg.date < first_edge and not min_id:
                    break
                text = msg.message or ''
                if not text:
                    if msg.media:
                        text = '[вложение]'
                    else:
                        continue
                sender_name = ''
                is_me = bool(msg.out)
                if not is_me:
                    s = msg.sender            # уже пришёл вместе с сообщениями; отдельный запрос не делаем
                    if s is not None:
                        sender_name = (f'{getattr(s, "first_name", "") or ""} {getattr(s, "last_name", "") or ""}'.strip()
                                       or getattr(s, 'title', '') or getattr(s, 'username', '') or '')
                    if not sender_name:
                        sender_name = names.get(msg.sender_id, '') or (name if kind == 'user' else '')
                key = (cid, msg.id)
                if key in known:
                    continue
                known.add(key)
                data['messages'].append({
                    'id': msg.id, 'chat': cid, 'me': is_me, 'from': sender_name if not is_me else data['me']['name'],
                    'text': text[:2000], 'date': msg.date.isoformat(),
                    'replyTo': msg.reply_to_msg_id if msg.reply_to else None,
                })
                added += 1
        except Exception as e:  # один проблемный чат не должен ломать весь сбор
            chat['error'] = e.__class__.__name__
            if 'FloodWait' in e.__class__.__name__:
                break                  # Telegram просит подождать дольше лимита — остальное дочитаем в следующий раз

    # Чистка: старые сообщения и чаты, которых больше нет в списке
    data['messages'] = [m for m in data['messages'] if m['date'] >= keep_edge.isoformat()]
    live = {m['chat'] for m in data['messages']} | seen
    data['chats'] = {k: v for k, v in data['chats'].items() if k in live}
    data['messages'].sort(key=lambda m: m['date'])
    data['syncedAt'] = now.isoformat()
    save_data(data)
    channel = None
    if notes_titles:
        try:
            from channel import collect_channels
            channel = await collect_channels(client, notes_titles)
        except Exception as e:
            channel = {'error': f'{e.__class__.__name__}: {e}'[:200]}
    await client.disconnect()
    out({'ok': True, 'added': added, 'chats': len(data['chats']), 'messages': len(data['messages']), 'syncedAt': data['syncedAt'], 'channel': channel})


if __name__ == '__main__':
    mode = 'collect'
    if '--status' in sys.argv:
        mode = 'status'
    elif '--login' in sys.argv:
        mode = 'login'
    elif '--force' in sys.argv:
        mode = 'force'
    try:
        asyncio.run(main(mode))
    except KeyboardInterrupt:
        pass
    except Exception as e:
        out({'ok': False, 'error': f'{e.__class__.__name__}: {e}'})
