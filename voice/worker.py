#!/usr/bin/env python3
"""Расшифровка записей разговоров на этом Mac: Whisper (mlx, на видеочипе Apple) + локальная модель Ollama.

Что делает (тот же протокол, что у прежнего воркера на Windows, см. README «Запись разговора»):
  • раз в пару секунд смотрит в таблицу voice_chunks того же Supabase, что и синхронизация, забирает новые куски
    своей полки (vault_id), расшифровывает их ключом синхронизации и распознаёт речь;
  • по словам «запиши», «напомни», «зафиксируй»… сразу делает задачу; примерно раз в минуту просит локальную
    модель вытащить договорённости, решения и факты; по кусочку kind 'stop' — итог (название, суть, следующие шаги);
  • задачи (тег «голос») и заметку типа meeting с итогом и полной расшифровкой пишет прямо в полку синхронизации
    (таблица vaults: скачать → расшифровать → дописать → зашифровать → отправить с проверкой версии);
  • статус для телефона кладёт в voice_sessions (зашифрованный JSON: status, transcript, items, summary, error, asr);
  • сессии dict_… (диктовка в поле) — только транскрипт, без задач и заметок;
  • куски разобранной записи удаляет из облака (звук там не нужен), статус остаётся.

Ключ берётся из voice/config.json: его туда кладёт приложение ULTIMATE, открытое на этом Mac (Настройки → «Расшифровка
на этом Mac» → «Передать ключ»). Пароль синхронизации никуда не вводится и не хранится: только выведенный из него
ключ AES-GCM и идентификатор полки, как в localStorage браузера. Файл в репозиторий не попадает (.gitignore).

Запускается сам из serve.py, пока открыт ULTIMATE на Mac (start.command); можно и руками: voice/worker.command.
"""
import base64
import gzip
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
import wave
from datetime import datetime, timezone, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
CFG_FILE = os.path.join(HERE, 'config.json')
STATE_FILE = os.path.join(HERE, 'state.json')
SUPABASE_URL = 'https://alsiycuvfpbcafbqmxbc.supabase.co'
SUPABASE_KEY = 'sb_publishable_Jva5ty_BFTaFAZmcOvouTw_FEa35EiD'
WHISPER_MODEL = os.environ.get('ULTIMATE_WHISPER', 'mlx-community/whisper-large-v3-turbo')
POLL_SEC = 2.5
ASR_WINDOW_SEC = 16          # живую запись распознаём порциями по ~16 с (куски по 8 с слишком короткие для контекста); диктовку — по каждому куску
EXTRACT_EVERY_SEC = 60       # как часто просить модель вытащить пункты из нового текста
LOOKBACK_DAYS = 3            # сессии старше не трогаем
# «запиши/напомни/поставь задачу» → задача сразу; «зафиксируй/запомни» → факт (без задачи)
TRIG_TASK = r'(?:запиши(?:те)?|напомни(?:те)?|поставь(?:те)? задачу|сделай(?:те)? задачу|задача[:\s])'
TRIG_FACT = r'(?:зафиксируй(?:те)?|зафиксируем|запомни(?:те)?)'

def log(*a):
    print(time.strftime('%H:%M:%S'), *a, flush=True)

def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')

def uid():
    """Как uid() в src/db.js: время в base36 + 6 случайных знаков."""
    import random, string
    n = int(time.time() * 1000); digits = '0123456789abcdefghijklmnopqrstuvwxyz'; out = ''
    while n:
        out = digits[n % 36] + out; n //= 36
    return out + ''.join(random.choice(string.ascii_lowercase + string.digits) for _ in range(6))


# ---------- шифрование: тот же формат, что в src/sync.js ("p1|g1.<base64 iv>.<base64 ct>") ----------
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

class Crypto:
    def __init__(self, key_bytes):
        self.aead = AESGCM(key_bytes)

    def decrypt(self, blob):
        tag, iv_b, ct_b = str(blob).split('.', 2)
        plain = self.aead.decrypt(base64.b64decode(iv_b), base64.b64decode(ct_b), None)
        if tag == 'g1':
            plain = gzip.decompress(plain)
        return plain

    def decrypt_json(self, blob):
        return json.loads(self.decrypt(blob).decode('utf-8'))

    def encrypt(self, data, gz=False):
        if gz:
            data = gzip.compress(data)
        iv = os.urandom(12)
        ct = self.aead.encrypt(iv, data, None)
        return f"{'g1' if gz else 'p1'}.{base64.b64encode(iv).decode()}.{base64.b64encode(ct).decode()}"

    def encrypt_json(self, obj, gz=False):
        return self.encrypt(json.dumps(obj, ensure_ascii=False, separators=(',', ':')).encode('utf-8'), gz)


def jwk_key(jwk):
    k = str(jwk.get('k', ''))
    k += '=' * (-len(k) % 4)
    raw = base64.urlsafe_b64decode(k)
    if len(raw) not in (16, 24, 32):
        raise ValueError('bad key length')
    return raw


# ---------- Supabase REST ----------
def supa(path, method='GET', body=None, prefer=None, timeout=30):
    headers = {'apikey': SUPABASE_KEY, 'Authorization': f'Bearer {SUPABASE_KEY}', 'Content-Type': 'application/json'}
    if prefer:
        headers['Prefer'] = prefer
    data = None if body is None else json.dumps(body, ensure_ascii=False).encode('utf-8')
    req = urllib.request.Request(f'{SUPABASE_URL}/rest/v1/{path}', data=data, method=method, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        raw = r.read()
        if not raw:
            return None
        try:
            return json.loads(raw.decode('utf-8'))
        except Exception:
            return None


# ---------- звук: любой формат → PCM 16 кГц моно (afconvert из macOS, запасной вариант — ffmpeg из imageio) ----------
import numpy as np

EXT = {'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav',
       'audio/x-wav': 'wav', 'audio/ogg': 'ogg', 'audio/webm': 'webm', 'audio/x-caf': 'caf', 'video/mp4': 'mp4', 'audio/flac': 'flac'}

def _ffmpeg():
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None

def decode_audio(data, mime):
    """bytes → float32 numpy 16 кГц. Пустой массив, если звука нет."""
    ext = EXT.get((mime or '').split(';')[0].strip().lower(), 'm4a')
    with tempfile.TemporaryDirectory() as d:
        src = os.path.join(d, f'in.{ext}')
        dst = os.path.join(d, 'out.wav')
        with open(src, 'wb') as f:
            f.write(data)
        ok = False
        if ext not in ('webm', 'ogg', 'flac'):
            r = subprocess.run(['/usr/bin/afconvert', '-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', src, dst], capture_output=True)
            ok = r.returncode == 0 and os.path.exists(dst)
        if not ok:
            ff = _ffmpeg()
            if not ff:
                raise RuntimeError(f'не удалось раскодировать звук ({mime or "формат неизвестен"})')
            r = subprocess.run([ff, '-v', 'error', '-y', '-i', src, '-ac', '1', '-ar', '16000', '-f', 'wav', dst], capture_output=True)
            if r.returncode != 0 or not os.path.exists(dst):
                raise RuntimeError(f'не удалось раскодировать звук ({mime or "формат неизвестен"}): {r.stderr.decode(errors="ignore")[-120:]}')
        with wave.open(dst, 'rb') as w:
            frames = w.readframes(w.getnframes())
            rate = w.getframerate()
        pcm = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
        if rate != 16000 and len(pcm):
            idx = np.linspace(0, len(pcm) - 1, int(len(pcm) * 16000 / rate)).astype(np.int64)
            pcm = pcm[idx]
        return pcm


# ---------- распознавание ----------
class ASR:
    def __init__(self, lang):
        self.lang = lang or 'ru'
        self.ready = False
        self.error = None
        self.lock = threading.Lock()

    def warm(self):
        try:
            import mlx_whisper  # noqa
            from huggingface_hub import snapshot_download
            snapshot_download(WHISPER_MODEL)
            self.transcribe(np.zeros(16000, dtype=np.float32))
            self.ready = True
            log('whisper готов:', WHISPER_MODEL)
        except Exception as e:
            self.error = f'{e.__class__.__name__}: {e}'[:200]
            log('whisper не загрузился:', self.error)

    def transcribe(self, pcm, prompt=''):
        import mlx_whisper
        if len(pcm) < 1600:
            return ''
        kw = {'path_or_hf_repo': WHISPER_MODEL, 'verbose': None, 'condition_on_previous_text': False, 'no_speech_threshold': 0.6,
              'compression_ratio_threshold': 2.4, 'temperature': (0.0, 0.2, 0.4)}
        if self.lang != 'auto':
            kw['language'] = self.lang
        if prompt:
            kw['initial_prompt'] = prompt[-200:]
        with self.lock:
            r = mlx_whisper.transcribe(pcm, **kw)
        segs = r.get('segments') or []
        parts = []
        for s in segs:
            t = (s.get('text') or '').strip()
            if not t or s.get('no_speech_prob', 0) > 0.8:
                continue
            parts.append(t)
        return clean_text(' '.join(parts))


def _words(t):
    return {w for w in re.findall(r'[а-яёa-z0-9%]+', str(t).lower()) if len(w) > 2}

def similar(a, b):
    """Один и тот же пункт, записанный чуть иначе: совпадают почти все значимые слова."""
    wa, wb = _words(a), _words(b)
    if not wa or not wb:
        return str(a).strip().lower() == str(b).strip().lower()
    inter = len(wa & wb)
    return inter / min(len(wa), len(wb)) >= 0.75 and inter / len(wa | wb) >= 0.5


HALLUC = re.compile(r'^(?:субтитры.*|продолжение следует\.?|редактор субтитров.*|спасибо за просмотр\.?|dimatorzok|корректор.*)$', re.I)

def clean_text(t):
    t = re.sub(r'\s+', ' ', t or '').strip()
    if not t or HALLUC.match(t):
        return ''
    if re.search(r'[一-鿿぀-ヿ]', t):   # китайские/японские символы — ложное распознавание
        t = re.sub(r'[一-鿿぀-ヿ]+', '', t).strip()
    # повтор одной фразы много раз подряд — тоже галлюцинация
    words = t.split(' ')
    if len(words) >= 12 and len(set(words)) <= max(3, len(words) // 6):
        return ''
    return t


# ---------- локальная модель ----------
class LLM:
    def __init__(self, url, model):
        self.url = (url or 'http://127.0.0.1:11434').rstrip('/')
        self.model = model or 'qwen2.5:14b'

    def ask(self, system, user, json_mode=True, timeout=180, num_predict=900):
        body = {'model': self.model, 'stream': False, 'options': {'temperature': 0.2, 'num_predict': num_predict, 'num_ctx': 16384},
                'messages': [{'role': 'system', 'content': system}, {'role': 'user', 'content': user}]}
        if json_mode:
            body['format'] = 'json'
        req = urllib.request.Request(self.url + '/api/chat', data=json.dumps(body).encode('utf-8'), headers={'Content-Type': 'application/json'})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            j = json.loads(r.read().decode('utf-8'))
        text = (j.get('message') or {}).get('content') or ''
        if not json_mode:
            return text
        try:
            return json.loads(text)
        except Exception:
            m = re.search(r'\{.*\}', text, re.S)
            return json.loads(m.group(0)) if m else {}

EXTRACT_SYS = ('Ты помощник, который разбирает расшифровку рабочего разговора на русском языке. Отвечай только по-русски и только JSON вида '
               '{"items":[{"kind":"task|agreement|decision|fact","title":"..."}]}. '
               'task — конкретное действие, которое нужно сделать (кто-то обещал, попросил, договорились сделать); '
               'agreement — о чём договорились; decision — принятое решение; fact — важный факт или цифра, которую стоит запомнить. '
               'Каждый пункт — одна короткая фраза (до 120 символов), без воды. Не выдумывай: только то, что есть в тексте. '
               'Если в тексте нет ничего существенного — {"items":[]}.')
SUMMARY_SYS = ('Ты помощник, который пишет итог рабочего разговора по расшифровке. Отвечай только по-русски, только JSON вида '
               '{"title":"короткое название разговора (до 60 символов, без кавычек и эмодзи)","summary":"суть в 3–8 предложениях: о чём говорили, к чему пришли","next":["следующий шаг 1","..."]}. '
               'В next — только реальные следующие шаги из разговора (0–6 штук). Текст расшифровки может быть с ошибками распознавания: восстанавливай смысл, не выдумывай.')


# ---------- полка синхронизации (таблица vaults) ----------
class Vault:
    def __init__(self, vault_id, crypto):
        self.id = vault_id
        self.crypto = crypto

    def pull(self):
        rows = supa(f'vaults?id=eq.{self.id}&select=blob,version')
        return rows[0] if rows else None

    def modify(self, fn):
        """fn(state) правит состояние на месте и возвращает True, если что-то изменилось. Повтор при гонке версий."""
        for _ in range(6):
            row = self.pull()
            if not row:
                raise RuntimeError('полка синхронизации пуста: включите синхронизацию в приложении')
            state = self.crypto.decrypt_json(row['blob'])
            state.setdefault('collections', {})
            if not fn(state):
                return False
            blob = self.crypto.encrypt_json(state, gz=True)
            headers = {'apikey': SUPABASE_KEY, 'Authorization': f'Bearer {SUPABASE_KEY}', 'Content-Type': 'application/json', 'Prefer': 'return=representation'}
            body = json.dumps({'blob': blob, 'version': row['version'] + 1, 'updated_at': now_iso()}).encode('utf-8')
            req = urllib.request.Request(f'{SUPABASE_URL}/rest/v1/vaults?id=eq.{self.id}&version=eq.{row["version"]}', data=body, method='PATCH', headers=headers)
            with urllib.request.urlopen(req, timeout=60) as r:
                out = json.loads(r.read().decode('utf-8') or '[]')
            if out:
                return True
            time.sleep(1.5)
        raise RuntimeError('облако занято, не удалось записать')

    def add(self, col, rec):
        t = now_iso()
        rec = {'id': uid(), 'createdAt': t, 'updatedAt': t, **rec}
        def fn(state):
            state['collections'].setdefault(col, []).append(rec)
            return True
        self.modify(fn)
        return rec['id']

    def update(self, col, rec_id, patch):
        def fn(state):
            for r in state['collections'].get(col, []):
                if r.get('id') == rec_id:
                    r.update(patch); r['updatedAt'] = now_iso()
                    return True
            return False
        return self.modify(fn)


def new_task(**p):
    base = {'title': '', 'notes': '', 'date': None, 'time': '', 'priority': 2, 'done': False, 'doneAt': None, 'projectId': None, 'streamId': None,
            'goalId': None, 'personId': None, 'source': 'meeting', 'direction': 'mine', 'tags': ['голос'], 'estimateMin': None, 'recurring': None,
            'checklist': [], 'timeless': False}
    base.update(p); return base

def new_note(**p):
    base = {'type': 'meeting', 'title': '', 'body': '', 'date': datetime.now().strftime('%Y-%m-%d'), 'tags': ['голос', 'запись'], 'personId': None,
            'projectId': None, 'goalId': None, 'learningItemId': None, 'pinned': False, 'quote': False, 'sourceType': 'thought', 'sourceTitle': '',
            'sourceAuthor': '', 'sourceUrl': '', 'meetingKind': 'meeting', 'next': ''}
    base.update(p); return base


# ---------- одна запись ----------
class Session:
    def __init__(self, sid, worker):
        self.id = sid
        self.w = worker
        self.dict = sid.startswith('dict_')
        self.seq_done = -1          # последний обработанный seq
        self.buf = np.zeros(0, dtype=np.float32)
        self.buf_sec = 0.0
        self.seconds = 0.0
        self.transcript = ''
        self.extracted_upto = 0     # сколько символов транскрипта уже видела модель
        self.items = []
        self.summary = None
        self.note_id = None
        self.error = None
        self.status = 'listening'
        self.started = time.time()
        self.first_chunk_at = None
        self.last_chunk_at = time.time()
        self.last_extract = time.time()
        self.stop_seen = False
        self.pushed = None
        self.mime = ''

    # --- статус в облако ---
    def push_status(self, force=False):
        st = {'status': self.status, 'transcript': self.transcript, 'items': self.items, 'summary': self.summary, 'noteId': self.note_id,
              'error': self.error, 'asr': 'mlx', 'worker': 'mac', 'seconds': round(self.seconds), 'at': now_iso()}
        sig = json.dumps({k: v for k, v in st.items() if k != 'at'}, ensure_ascii=False, sort_keys=True)
        if not force and sig == self.pushed:
            return
        blob = self.w.crypto.encrypt_json(st)
        supa('voice_sessions', 'POST', {'id': self.id, 'vault_id': self.w.vault_id, 'blob': blob, 'updated_at': now_iso()}, prefer='resolution=merge-duplicates,return=minimal')
        self.pushed = sig

    # --- куски ---
    def feed(self, chunk):
        """chunk: строка voice_chunks с blob. Возвращает True, если это был stop."""
        self.last_chunk_at = time.time()
        if chunk.get('kind') == 'stop':
            self.stop_seen = True
            return True
        if self.first_chunk_at is None:
            try:
                self.first_chunk_at = datetime.fromisoformat(chunk['created_at'].replace('Z', '+00:00')).astimezone()
            except Exception:
                self.first_chunk_at = datetime.now().astimezone()
        self.mime = chunk.get('mime') or self.mime
        try:
            data = self.w.crypto.decrypt(chunk['blob'])
            pcm = decode_audio(data, chunk.get('mime'))
        except Exception as e:
            log(self.id, 'кусок', chunk.get('seq'), 'не раскодировался:', e)
            if chunk.get('seq') == 0 and (chunk.get('seconds') or 0) > 30:
                self.error = f'Не удалось раскодировать запись: {str(e)[:120]}'
            return False
        self.buf = np.concatenate([self.buf, pcm]) if len(self.buf) else pcm
        self.buf_sec += len(pcm) / 16000
        self.seconds += (chunk.get('seconds') or len(pcm) / 16000) if chunk.get('kind') == 'audio' else 0
        return False

    def flush_asr(self, final=False):
        window = 1 if self.dict else ASR_WINDOW_SEC
        if self.buf_sec <= 0 or (not final and self.buf_sec < window):
            return
        pcm, self.buf, self.buf_sec = self.buf, np.zeros(0, dtype=np.float32), 0.0
        if self.status == 'listening' and final:
            self.status = 'processing'
        # длинный файл (Диктофон): одним вызовом, Whisper сам режет на 30-секундные окна
        text = self.w.asr.transcribe(pcm, prompt=self.transcript)
        if text:
            self.transcript = (self.transcript + ' ' + text).strip()
            if not self.dict:
                self.quick_tasks(text)

    # --- задачи по словам-триггерам ---
    def quick_tasks(self, text):
        for trig, kind in ((TRIG_TASK, 'task'), (TRIG_FACT, 'fact')):
            for m in re.finditer(trig + r'\s*[,:\-—]?\s*([^.!?]{6,160})', text, re.I):
                title = m.group(1).strip().rstrip(',;')
                title = re.sub(r'^(что|чтобы|пожалуйста)\s+', '', title, flags=re.I).strip()
                if len(title) < 6:
                    continue
                self.add_item(kind, title[0].upper() + title[1:], make_task=(kind == 'task'))

    def add_item(self, kind, title, make_task=False):
        title = re.sub(r'\s+', ' ', str(title or '')).strip().strip('"«»')
        if not title:
            return
        if any(similar(it['title'], title) for it in self.items):
            return
        it = {'kind': kind, 'title': title[:160], 'at': now_iso()}
        if make_task or kind == 'task':
            try:
                when = self.first_chunk_at or datetime.now().astimezone()
                it['recId'] = self.w.vault.add('tasks', new_task(title=title[:160], date=datetime.now().strftime('%Y-%m-%d'),
                    notes=f'Из записи разговора {when.strftime("%d.%m.%Y %H:%M")}', link={'kind': 'voice', 'sessionId': self.id}))
            except Exception as e:
                log(self.id, 'задача не записалась:', e)
        self.items.append(it)

    # --- модель: пункты и итог ---
    def extract(self, final=False):
        if self.dict:
            return
        new = self.transcript[self.extracted_upto:]
        if len(new.strip()) < 40:
            return
        # модели не показываем уже найденное (с таким списком она склонна отвечать «ничего нового»); повторы режем сами
        ctx = self.transcript[max(0, self.extracted_upto - 400):self.extracted_upto]
        user = f'Предыдущий текст (для контекста, пункты из него не нужны):\n{ctx}\n\nНовый текст разговора:\n{new}' if ctx.strip() else f'Текст разговора:\n{new}'
        try:
            r = self.w.llm.ask(EXTRACT_SYS, user)
        except Exception as e:
            log(self.id, 'модель (пункты):', e)
            return
        self.extracted_upto = len(self.transcript)
        self.last_extract = time.time()
        for it in (r.get('items') or [])[:12]:
            kind = str(it.get('kind', 'fact')).lower()
            if kind not in ('task', 'agreement', 'decision', 'fact'):
                kind = 'fact'
            self.add_item(kind, it.get('title', ''), make_task=(kind == 'task'))

    def summarize(self):
        if self.dict or len(self.transcript.strip()) < 30:
            return
        try:
            r = self.w.llm.ask(SUMMARY_SYS, f'Расшифровка разговора:\n{self.transcript[-24000:]}', num_predict=1200)
        except Exception as e:
            log(self.id, 'модель (итог):', e)
            r = {}
        title = re.sub(r'\s+', ' ', str(r.get('title') or '')).strip().strip('"«»') or f'Разговор {(self.first_chunk_at or datetime.now()).strftime("%d.%m %H:%M")}'
        nxt = [str(x).strip() for x in (r.get('next') or []) if str(x).strip()][:6]
        self.summary = {'title': title[:80], 'summary': str(r.get('summary') or '').strip(), 'next': nxt}

    def write_note(self):
        if self.dict or not self.transcript.strip():
            return
        when = self.first_chunk_at or datetime.now().astimezone()
        mins, secs = divmod(int(round(self.seconds)), 60)
        s = self.summary or {}
        lines = [f'Записано {when.strftime("%d.%m.%Y %H:%M")} · длительность {mins} мин {secs} с', '']
        if s.get('summary'):
            lines += [s['summary'], '']
        by_kind = {'task': 'Задачи', 'agreement': 'Договорённости', 'decision': 'Решения', 'fact': 'Факты'}
        for k, label in by_kind.items():
            xs = [it for it in self.items if it['kind'] == k]
            if xs:
                lines.append(f'**{label}**')
                lines += [f'- {it["title"]}' for it in xs]
                lines.append('')
        if s.get('next'):
            lines.append('**Следующие шаги**')
            lines += [f'- {x}' for x in s['next']]
            lines.append('')
        lines += ['## Расшифровка', self.transcript]
        note = new_note(title=f'🎙 {s.get("title") or "Разговор"}'[:100], body='\n'.join(lines), date=when.strftime('%Y-%m-%d'),
                        next='\n'.join(s.get('next') or []), link={'kind': 'voice', 'sessionId': self.id, 'seconds': int(round(self.seconds))})
        self.note_id = self.w.vault.add('notes', note)

    def finish(self):
        self.status = 'processing'
        self.push_status(force=True)
        try:
            self.flush_asr(final=True)
            if not self.transcript.strip():
                if not self.error:
                    self.error = 'Речь не распознана: запись тихая или пустая' if self.seconds > 2 else 'Запись слишком короткая'
            else:
                self.extract(final=True)
                self.summarize()
                self.write_note()
        except Exception as e:
            log(self.id, 'ошибка при завершении:', traceback.format_exc())
            self.error = f'Ошибка на компьютере: {str(e)[:140]}'
        self.status = 'done'
        self.push_status(force=True)


# ---------- главный цикл ----------
class Worker:
    def __init__(self, cfg):
        self.vault_id = cfg['vaultId']
        self.crypto = Crypto(jwk_key(cfg['keyJwk']))
        self.vault = Vault(self.vault_id, self.crypto)
        self.asr = ASR(cfg.get('lang') or 'ru')
        self.llm = LLM(cfg.get('ollamaUrl'), cfg.get('ollamaModel'))
        self.sessions = {}
        self.state = self._load_state()
        self.cfg_mtime = os.path.getmtime(CFG_FILE)

    def _load_state(self):
        try:
            with open(STATE_FILE, encoding='utf-8') as f:
                return json.load(f)
        except Exception:
            return {'done': {}, 'processed': 0}

    def save_state(self, **extra):
        st = {**self.state, **extra, 'at': now_iso(), 'pid': os.getpid(), 'model': WHISPER_MODEL, 'asrReady': self.asr.ready, 'asrError': self.asr.error,
              'active': [{'id': s.id, 'status': s.status, 'seconds': round(s.seconds), 'items': len(s.items)} for s in self.sessions.values()],
              'llm': self.llm.model}
        done = st.get('done') or {}
        cutoff = (datetime.now(timezone.utc) - timedelta(days=14)).isoformat()
        st['done'] = {k: v for k, v in done.items() if str(v.get('at', '')) >= cutoff}
        self.state = st
        tmp = STATE_FILE + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(st, f, ensure_ascii=False)
        os.replace(tmp, STATE_FILE)

    def list_new(self):
        since = (datetime.now(timezone.utc) - timedelta(days=LOOKBACK_DAYS)).isoformat()
        rows = supa(f'voice_chunks?vault_id=eq.{self.vault_id}&created_at=gte.{urllib.parse.quote(since)}&select=id,session_id,seq,kind,created_at&order=created_at.asc&limit=2000') or []
        by = {}
        for r in rows:
            by.setdefault(r['session_id'], []).append(r)
        return by

    def claim_ok(self, sid):
        """Чужой работающий воркер (например, старый на Windows) уже ведёт эту сессию — не мешаем."""
        try:
            rows = supa(f'voice_sessions?id=eq.{urllib.parse.quote(sid)}&select=blob,updated_at')
        except Exception:
            return True
        if not rows:
            return True
        try:
            st = self.crypto.decrypt_json(rows[0]['blob'])
        except Exception:
            return True
        if st.get('status') == 'done':
            self.state.setdefault('done', {})[sid] = {'at': now_iso(), 'by': st.get('worker') or 'other'}
            return False
        if st.get('worker') not in (None, 'mac'):
            upd = rows[0].get('updated_at') or ''
            try:
                age = (datetime.now(timezone.utc) - datetime.fromisoformat(upd.replace('Z', '+00:00'))).total_seconds()
            except Exception:
                age = 999
            if age < 90:
                return False
        return True

    def cleanup(self, sid):
        try:
            supa(f'voice_chunks?session_id=eq.{urllib.parse.quote(sid)}', 'DELETE', prefer='return=minimal')
        except Exception as e:
            log(sid, 'куски не удалились:', e)

    def tick(self):
        by = self.list_new()
        done = self.state.setdefault('done', {})
        for sid, metas in by.items():
            if sid in done:
                continue
            s = self.sessions.get(sid)
            if not s:
                if not self.claim_ok(sid):
                    if sid not in done:
                        done[sid] = {'at': now_iso(), 'by': 'other'}
                    continue
                s = self.sessions[sid] = Session(sid, self)
                log('новая запись', sid, 'диктовка' if s.dict else '')
            new = [m for m in metas if m['seq'] > s.seq_done]
            if not new:
                continue
            new.sort(key=lambda m: m['seq'])
            # идём по порядку; пропуск в нумерации — ждём досылки, но не дольше 40 с
            for m in new:
                if m['seq'] != s.seq_done + 1:
                    if time.time() - s.last_chunk_at < 40:
                        break
                    log(sid, f'пропущен кусок {s.seq_done + 1}, идём дальше')
                full = supa(f'voice_chunks?id=eq.{urllib.parse.quote(m["id"])}&select=id,seq,kind,mime,seconds,blob,created_at')
                if not full:
                    break
                stop = s.feed(full[0])
                s.seq_done = m['seq']
                if stop:
                    break
            s.flush_asr(final=s.stop_seen)
            if not s.stop_seen and time.time() - s.last_extract > EXTRACT_EVERY_SEC:
                s.extract()
            s.push_status()
        # завершение и зависшие сессии
        for sid, s in list(self.sessions.items()):
            if s.stop_seen:
                log(sid, 'стоп, разбираю')
                s.finish()
                done[sid] = {'at': now_iso(), 'by': 'mac', 'noteId': s.note_id}
                self.cleanup(sid)
                del self.sessions[sid]
                self.state['processed'] = self.state.get('processed', 0) + 1
                log(sid, 'готово:', (s.summary or {}).get('title') or s.error or 'без итога')
            elif time.time() - s.last_chunk_at > 20 * 60:
                log(sid, 'куски перестали приходить, завершаю без стопа')
                s.stop_seen = True

    def run(self):
        threading.Thread(target=self.asr.warm, daemon=True).start()
        self.save_state(started=now_iso())
        while True:
            if os.environ.get('ULTIMATE_CHILD') and os.getppid() == 1:
                log('сервер ULTIMATE остановлен, выходим')
                os._exit(0)
            if os.path.getmtime(CFG_FILE) != self.cfg_mtime:
                log('config.json изменился, перезапуск')
                os._exit(3)
            if not self.asr.ready:
                if self.asr.error:
                    self.save_state(error=self.asr.error)
                    time.sleep(10)
                    continue
                time.sleep(1)
                self.save_state()
                continue
            try:
                self.tick()
                self.save_state(error=None)
            except urllib.error.HTTPError as e:
                log('облако ответило', e.code, e.read()[:200])
                self.save_state(error=f'облако ответило {e.code}')
                time.sleep(5)
            except Exception as e:
                log('ошибка цикла:', traceback.format_exc())
                self.save_state(error=f'{e.__class__.__name__}: {e}'[:200])
                time.sleep(5)
            time.sleep(POLL_SEC)


if __name__ == '__main__':
    try:
        with open(CFG_FILE, encoding='utf-8') as f:
            cfg = json.load(f)
        assert cfg.get('vaultId') and cfg.get('keyJwk', {}).get('k')
    except Exception:
        print('voice/config.json нет или он неполный: в ULTIMATE на этом Mac откройте Настройки → «Расшифровка на этом Mac» → «Передать ключ»')
        sys.exit(2)
    Worker(cfg).run()
