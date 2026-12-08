#!/usr/bin/env python3
"""Локальный сервер ULTIMATE.

Отдаёт файлы приложения (как `python3 -m http.server`) и, вдобавок, умеет загружать
чужие страницы и RSS-ленты для раздела «Сигналы»: браузер сам не может читать
другие сайты (правило CORS), а этот сервер — может.

  GET /__ping             -> {"ok": true}
  GET /__fetch/<метка>?url=...  -> тело страницы по адресу (только http/https, до 3 МБ); метка любая, чтобы браузер не кэшировал
  GET /__cal/status|sync|data, POST /__cal/config|remove -> календари по секретным iCal-ссылкам (cal/config.json, cal/data.json)
  GET /__voice/status, POST /__voice/key|remove -> расшифровка записей на этом Mac (voice/worker.py; ключ в voice/config.json)

Запускается из start.command; слушает только 127.0.0.1, наружу недоступен.
"""
import atexit
import gzip
import json
import os
import signal
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
ROOT = os.path.dirname(os.path.abspath(__file__))
MAX_BYTES = 12 * 1024 * 1024   # ленты маленькие, но PDF исследований бывают крупнее
UA = 'Mozilla/5.0 (Macintosh) ULTIMATE-Signals/1.0 (personal RSS reader)'
TG_LOCK = threading.Lock()   # один сбор Telegram за раз
# Защита Cloudflare перед WHOOP отвергает стандартную подпись Python (ошибка 1010), поэтому запросы к WHOOP идут с подписью браузера
WHOOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 ULTIMATE/1.0'


# Сбор Telegram по расписанию, пока запущен сервер: раз в TG_AUTO_MIN минут (0 — выключить: ULTIMATE_TG_AUTO=0).
# Сам collect.py дополнительно не запускается чаще раза в 10 минут и держит паузы между запросами к Telegram.
TG_AUTO_MIN = int(os.environ.get('ULTIMATE_TG_AUTO', '45') or 0)
TG_AUTO = {'last': None, 'error': None}


def tg_collect(timeout=300):
    """Запустить tg/collect.py (один сбор за раз). Возвращает словарь ответа."""
    tg_dir = os.path.join(ROOT, 'tg')
    py = os.path.join(tg_dir, '.venv', 'bin', 'python')
    if not os.path.exists(py):
        return {'ok': False, 'error': 'Сначала запустите tg/login.command'}
    if not TG_LOCK.acquire(blocking=False):
        return {'ok': False, 'error': 'Сбор уже идёт', 'busy': True}
    try:
        r = subprocess.run([py, os.path.join(tg_dir, 'collect.py')], capture_output=True, text=True, timeout=timeout, cwd=tg_dir)
        line = (r.stdout.strip().splitlines() or ['{}'])[-1]
        try:
            return json.loads(line)
        except Exception:
            return {'ok': False, 'error': (r.stderr.strip().splitlines() or [line or 'нет ответа'])[-1][:300]}
    except subprocess.TimeoutExpired:
        return {'ok': False, 'error': 'Сбор занял больше 5 минут и был остановлен'}
    finally:
        TG_LOCK.release()


def tg_auto_loop():
    """Фоновый сбор: ждёт, пока выполнен вход, и собирает новые сообщения каждые TG_AUTO_MIN минут."""
    tg_dir = os.path.join(ROOT, 'tg')
    data_file = os.path.join(tg_dir, 'data', 'messages.json')
    time.sleep(90)   # дать приложению открыться и, если нужно, запустить сбор самому
    while True:
        try:
            ready = os.path.exists(os.path.join(tg_dir, 'ultimate.session')) and os.path.exists(os.path.join(tg_dir, '.venv', 'bin', 'python'))
            if ready:
                age = None
                try:
                    with open(data_file, encoding='utf-8') as f:
                        synced = json.load(f).get('syncedAt')
                    if synced:
                        from datetime import datetime, timezone
                        age = (datetime.now(timezone.utc) - datetime.fromisoformat(synced)).total_seconds() / 60
                except Exception:
                    age = None
                if age is None or age >= TG_AUTO_MIN:
                    r = tg_collect()
                    TG_AUTO['last'] = time.strftime('%Y-%m-%dT%H:%M:%S')
                    TG_AUTO['error'] = None if r.get('ok') else (r.get('error') or 'ошибка')[:200]
        except Exception as e:
            TG_AUTO['error'] = f'{e.__class__.__name__}: {e}'[:200]
        time.sleep(60)


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def log_message(self, fmt, *args):  # тише в консоли
        pass

    def end_headers(self):
        # Файлы приложения браузер каждый раз перепроверяет (no-cache), но service worker может класть их в свой кэш
        # (no-store ему это запрещает и ломает установку новой версии).
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()

    def _cors(self):
        # Мостом может пользоваться и сайт ULTIMATE (https://…github.io), не только приложение с 127.0.0.1
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Expose-Headers', 'X-Final-Url')

    def _json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self._cors()
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urllib.parse.urlsplit(self.path)
        if path.path == '/__ping':
            return self._json(200, {'ok': True, 'app': 'ultimate'})
        if path.path == '/__fetch' or path.path.startswith('/__fetch/'):
            return self._fetch(urllib.parse.parse_qs(path.query).get('url', [''])[0])
        if path.path.startswith('/__tg/'):
            return self._tg(path.path[len('/__tg/'):].split('/')[0])
        if path.path.startswith('/__whoop/'):
            return self._whoop(path.path[len('/__whoop/'):].split('/')[0], urllib.parse.parse_qs(path.query))
        if path.path.startswith('/__cal/'):
            return self._cal(path.path[len('/__cal/'):].split('/')[0], urllib.parse.parse_qs(path.query))
        if path.path == '/__voice/status':
            return self._json(200, VOICE.status())
        return super().do_GET()

    # ---- Google Календарь: секретные iCal-ссылки лежат в cal/config.json (не в репозитории), события — cal/data.json ----
    def _cal(self, action, q):
        c = Cal(os.path.join(ROOT, 'cal'))
        if action == 'status':
            return self._json(200, c.status())
        if action == 'sync':
            try:
                return self._json(200, c.sync())
            except Exception as e:
                return self._json(200, {'ok': False, 'error': f'{e.__class__.__name__}: {e}'[:300]})
        if action == 'data':
            return self._json(200, c.load_data())
        return self._json(404, {'error': 'нет такого действия'})

    # ---- WHOOP: вход через OAuth и сбор сна/восстановления/нагрузки. Ключи и токены — в whoop/ (не в репозитории) ----
    def _whoop(self, action, q):
        w = Whoop(os.path.join(ROOT, 'whoop'))
        if action == 'status':
            return self._json(200, w.status())
        if action == 'connect':
            if not w.configured():
                return self._json(200, {'ok': False, 'error': 'Нет whoop/config.json с client_id и client_secret'})
            self.send_response(302)
            self.send_header('Location', w.auth_url())
            self.end_headers()
            return None
        if action == 'callback':
            code = q.get('code', [''])[0]
            state = q.get('state', [''])[0]
            err = q.get('error', [''])[0]
            try:
                if err:
                    raise RuntimeError(q.get('error_description', [err])[0])
                w.exchange(code, state)
                result = w.sync(days=30)
                msg = 'ok'
            except Exception as e:
                msg = 'err:' + str(e)[:200]
                result = None
            self.send_response(302)
            self.send_header('Location', '/#/settings?whoop=' + urllib.parse.quote(msg))
            self.end_headers()
            return None
        if action == 'sync':
            if not w.connected():
                return self._json(200, {'ok': False, 'error': 'WHOOP не подключён'})
            try:
                days = int(q.get('days', ['7'])[0])
                return self._json(200, w.sync(days=max(1, min(days, 90))))
            except Exception as e:
                return self._json(200, {'ok': False, 'error': f'{e.__class__.__name__}: {e}'[:300]})
        if action == 'data':
            return self._json(200, w.load_data())
        if action == 'disconnect':
            w.disconnect()
            return self._json(200, {'ok': True})
        return self._json(404, {'error': 'нет такого действия'})

    # ---- Telegram: раздел «Чаты». Сбор делает tg/collect.py, данные лежат в tg/data/messages.json ----
    def _tg(self, action):
        tg_dir = os.path.join(ROOT, 'tg')
        py = os.path.join(tg_dir, '.venv', 'bin', 'python')
        data_file = os.path.join(tg_dir, 'data', 'messages.json')
        if action == 'status':
            info = {'ok': True, 'configured': os.path.exists(os.path.join(tg_dir, 'config.json')),
                    'session': os.path.exists(os.path.join(tg_dir, 'ultimate.session')), 'env': os.path.exists(py),
                    'syncedAt': None, 'chats': 0, 'messages': 0, 'busy': TG_LOCK.locked(),
                    'auto': TG_AUTO_MIN if TG_AUTO_MIN else None, 'autoLast': TG_AUTO['last'], 'autoError': TG_AUTO['error']}
            try:
                with open(data_file, encoding='utf-8') as f:
                    d = json.load(f)
                info.update({'syncedAt': d.get('syncedAt'), 'chats': len(d.get('chats', {})), 'messages': len(d.get('messages', []))})
            except Exception:
                pass
            return self._json(200, info)
        if action == 'data':
            try:
                with open(data_file, 'rb') as f:
                    raw = f.read()
            except Exception:
                raw = b'{"chats":{},"messages":[],"syncedAt":null}'
            self.send_response(200)
            self._cors()
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(raw)))
            self.end_headers()
            return self.wfile.write(raw)
        if action == 'channel':
            # Посты из чатов-заметок (tg/channel.py) + сводка, сделанная ассистентом (tg/data/channel_digest.json)
            try:
                with open(os.path.join(tg_dir, 'data', 'channel.json'), encoding='utf-8') as f:
                    d = json.load(f)
            except Exception:
                d = {'channels': {}, 'posts': [], 'syncedAt': None}
            try:
                with open(os.path.join(tg_dir, 'data', 'channel_digest.json'), encoding='utf-8') as f:
                    d['digests'] = json.load(f)
            except Exception:
                d['digests'] = []
            return self._json(200, d)
        if action == 'sync':
            if not os.path.exists(py):
                return self._json(200, {'ok': False, 'error': 'Сначала запустите tg/login.command'})
            return self._json(200, tg_collect())
        return self._json(404, {'error': 'нет такого действия'})

    def do_POST(self):
        path = urllib.parse.urlsplit(self.path)
        if path.path in ('/__cal/config', '/__cal/remove'):
            # Секретная iCal-ссылка календаря из формы в Настройках: хранится только в cal/config.json на этом Mac
            try:
                n = int(self.headers.get('Content-Length') or 0)
                body = json.loads(self.rfile.read(n).decode('utf-8') or '{}')
                c = Cal(os.path.join(ROOT, 'cal'))
                if path.path == '/__cal/remove':
                    c.remove(str(body.get('id', '')))
                    return self._json(200, {'ok': True, **c.status()})
                r = c.add(str(body.get('url', '')).strip(), str(body.get('name', '')).strip())
                return self._json(200 if r.get('ok') else 400, r)
            except Exception as e:
                return self._json(400, {'ok': False, 'error': str(e)[:200]})
        if path.path in ('/__voice/key', '/__voice/remove'):
            # Ключ синхронизации для воркера расшифровки: приложение на этом Mac передаёт его из своего localStorage.
            # Пароль не передаётся и не хранится; файл voice/config.json не попадает в репозиторий и наружу не отдаётся.
            try:
                n = int(self.headers.get('Content-Length') or 0)
                body = json.loads(self.rfile.read(n).decode('utf-8') or '{}')
                if path.path == '/__voice/remove':
                    VOICE.remove()
                    return self._json(200, {'ok': True, **VOICE.status()})
                r = VOICE.set_key(body)
                return self._json(200 if r.get('ok') else 400, {**r, **VOICE.status()})
            except Exception as e:
                return self._json(400, {'ok': False, 'error': str(e)[:200]})
        if path.path == '/__whoop/config':
            # Ключи приложения WHOOP из формы в Настройках: сохраняются только в whoop/config.json на этом Mac
            try:
                n = int(self.headers.get('Content-Length') or 0)
                body = json.loads(self.rfile.read(n).decode('utf-8') or '{}')
                cid = str(body.get('client_id', '')).strip()
                sec = str(body.get('client_secret', '')).strip()
                if not cid or not sec:
                    return self._json(400, {'ok': False, 'error': 'Нужны оба ключа: Client ID и Client Secret'})
                w = Whoop(os.path.join(ROOT, 'whoop'))
                w._write(w.cfg_file, {'client_id': cid, 'client_secret': sec})
                return self._json(200, {'ok': True})
            except Exception as e:
                return self._json(400, {'ok': False, 'error': str(e)[:200]})
        self.send_response(404)
        self._cors()
        self.end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.end_headers()

    def _fetch(self, url):
        u = urllib.parse.urlsplit(url)
        if u.scheme not in ('http', 'https') or not u.netloc:
            return self._json(400, {'error': 'Нужен адрес, начинающийся с http:// или https://'})
        req = urllib.request.Request(url, headers={
            'User-Agent': UA,
            'Accept': 'application/rss+xml, application/atom+xml, application/feed+json, application/json, text/html, application/xml;q=0.9, */*;q=0.8',
            'Accept-Language': 'ru,en;q=0.8',
            'Accept-Encoding': 'gzip',
        })
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                raw = r.read(MAX_BYTES + 1)
                if r.headers.get('Content-Encoding', '').lower() == 'gzip':
                    try:
                        raw = gzip.decompress(raw)
                    except Exception:
                        pass
                ctype = r.headers.get('Content-Type', 'application/octet-stream')
                final = r.geturl()
        except urllib.error.HTTPError as e:
            return self._json(502, {'error': f'Сайт ответил ошибкой {e.code}'})
        except Exception as e:
            return self._json(502, {'error': f'Не удалось загрузить: {e.__class__.__name__}'})
        if len(raw) > MAX_BYTES:
            raw = raw[:MAX_BYTES]
        self.send_response(200)
        self._cors()
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(raw)))
        self.send_header('X-Final-Url', final)
        self.end_headers()
        self.wfile.write(raw)


class Voice:
    """Воркер расшифровки записей (voice/worker.py) как дочерний процесс сервера: запускается, когда есть ключ
    (voice/config.json) и окружение (voice/.venv от voice/setup.command), перезапускается при падении, умирает вместе
    с сервером. Состояние воркер пишет в voice/state.json; ключ наружу не отдаётся никогда."""

    def __init__(self, folder):
        self.dir = folder
        self.cfg_file = os.path.join(folder, 'config.json')
        self.state_file = os.path.join(folder, 'state.json')
        self.log_file = os.path.join(folder, 'worker.log')
        self.py = os.path.join(folder, '.venv', 'bin', 'python')
        self.proc = None
        self.lock = threading.Lock()
        self.last_exit = None

    def _read(self, f, default):
        try:
            with open(f, encoding='utf-8') as h:
                return json.load(h)
        except Exception:
            return default

    def configured(self):
        c = self._read(self.cfg_file, {})
        return bool(c.get('vaultId') and (c.get('keyJwk') or {}).get('k'))

    def running(self):
        return self.proc is not None and self.proc.poll() is None

    def set_key(self, body):
        jwk = body.get('keyJwk') or {}
        vid = str(body.get('vaultId', '')).strip()
        if not vid or not isinstance(jwk, dict) or not jwk.get('k'):
            return {'ok': False, 'error': 'Сначала включите синхронизацию в этом же окне: ключ берётся из неё'}
        cfg = {'vaultId': vid, 'keyJwk': {'kty': jwk.get('kty', 'oct'), 'k': jwk['k'], 'alg': jwk.get('alg', 'A256GCM')},
               'ollamaUrl': str(body.get('ollamaUrl') or 'http://127.0.0.1:11434'), 'ollamaModel': str(body.get('ollamaModel') or 'qwen2.5:14b'),
               'lang': str(body.get('lang') or 'ru'), 'at': time.strftime('%Y-%m-%dT%H:%M:%S')}
        os.makedirs(self.dir, exist_ok=True)
        tmp = self.cfg_file + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as h:
            json.dump(cfg, h, ensure_ascii=False)
        os.chmod(tmp, 0o600)
        os.replace(tmp, self.cfg_file)
        self.stop()
        self.ensure()
        return {'ok': True}

    def remove(self):
        self.stop()
        for f in (self.cfg_file, self.state_file):
            try:
                os.remove(f)
            except Exception:
                pass

    def stop(self):
        with self.lock:
            if self.running():
                try:
                    self.proc.terminate()
                    self.proc.wait(timeout=5)
                except Exception:
                    try:
                        self.proc.kill()
                    except Exception:
                        pass
            self.proc = None

    def ensure(self):
        """Запустить воркер, если должен работать и не работает."""
        with self.lock:
            if self.running():
                return
            if self.proc is not None:
                self.last_exit = {'code': self.proc.returncode, 'at': time.strftime('%H:%M:%S')}
                self.proc = None
            if not self.configured() or not os.path.exists(self.py):
                return
            env = {**os.environ, 'ULTIMATE_CHILD': '1', 'PYTHONUNBUFFERED': '1'}
            try:
                if os.path.exists(self.log_file) and os.path.getsize(self.log_file) > 2_000_000:
                    os.replace(self.log_file, self.log_file + '.1')
                out = open(self.log_file, 'a', encoding='utf-8')
                self.proc = subprocess.Popen([self.py, os.path.join(self.dir, 'worker.py')], cwd=self.dir, stdout=out, stderr=subprocess.STDOUT, env=env)
            except Exception as e:
                self.last_exit = {'code': None, 'error': str(e)[:200], 'at': time.strftime('%H:%M:%S')}

    def loop(self):
        time.sleep(3)
        while True:
            try:
                self.ensure()
            except Exception:
                pass
            time.sleep(10)

    def log_tail(self, n=6):
        try:
            with open(self.log_file, encoding='utf-8', errors='ignore') as h:
                lines = h.read().splitlines()
            return lines[-n:]
        except Exception:
            return []

    def status(self):
        st = self._read(self.state_file, {})
        fresh = False
        try:
            fresh = (time.time() - os.path.getmtime(self.state_file)) < 45
        except Exception:
            pass
        return {'ok': True, 'configured': self.configured(), 'venv': os.path.exists(self.py), 'running': self.running(),
                'alive': self.running() and fresh, 'asrReady': bool(st.get('asrReady')), 'asrError': st.get('asrError'),
                'error': st.get('error'), 'processed': st.get('processed', 0), 'active': st.get('active', []), 'model': st.get('model'),
                'llm': st.get('llm'), 'at': st.get('at'), 'lastExit': self.last_exit, 'log': self.log_tail(),
                'lang': self._read(self.cfg_file, {}).get('lang', 'ru')}


VOICE = Voice(os.path.join(ROOT, 'voice'))


class Cal:
    """Календари по секретным iCal-ссылкам (Google: «Настройки календаря → Секретный адрес в формате iCal»).
    Ссылка равносильна паролю на чтение календаря, поэтому хранится только в cal/config.json на этом Mac
    и наружу не отдаётся (приложение видит имя календаря и число событий). sync() скачивает каждый .ics,
    разворачивает повторы (RRULE/EXDATE/RECURRENCE-ID) в окне −45…+120 дней, переводит время в часовой пояс
    Mac и пишет cal/data.json; приложение забирает его через /__cal/data и кладёт события в свою базу."""
    WINDOW_BACK, WINDOW_AHEAD = 45, 120

    def __init__(self, folder):
        self.dir = folder
        self.cfg_file = os.path.join(folder, 'config.json')
        self.data_file = os.path.join(folder, 'data.json')

    def _read(self, f, default):
        try:
            with open(f, encoding='utf-8') as h:
                return json.load(h)
        except Exception:
            return default

    def _write(self, f, obj):
        os.makedirs(self.dir, exist_ok=True)
        tmp = f + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as h:
            json.dump(obj, h, ensure_ascii=False)
        os.replace(tmp, f)

    def calendars(self):
        return [c for c in self._read(self.cfg_file, {}).get('calendars', []) if c.get('url')]

    def load_data(self):
        return self._read(self.data_file, {'events': [], 'calendars': [], 'syncedAt': None, 'window': None})

    @staticmethod
    def _cal_id(url):
        import hashlib
        return hashlib.sha1(url.encode('utf-8')).hexdigest()[:10]

    def status(self):
        d = self.load_data()
        by = {c.get('id'): c for c in d.get('calendars', [])}
        cals = []
        for c in self.calendars():
            cid = self._cal_id(c['url'])
            host = urllib.parse.urlsplit(c['url']).netloc
            cals.append({'id': cid, 'name': c.get('name') or by.get(cid, {}).get('name') or host, 'host': host,
                         'events': by.get(cid, {}).get('events', 0), 'error': by.get(cid, {}).get('error')})
        return {'ok': True, 'configured': bool(cals), 'calendars': cals, 'syncedAt': d.get('syncedAt'), 'events': len(d.get('events', []))}

    def add(self, url, name=''):
        url = url.strip()
        if url.startswith('webcal://'):
            url = 'https://' + url[len('webcal://'):]
        u = urllib.parse.urlsplit(url)
        if u.scheme not in ('http', 'https') or not u.netloc:
            return {'ok': False, 'error': 'Нужна ссылка, начинающаяся с https:// (секретный адрес в формате iCal)'}
        cfg = self._read(self.cfg_file, {})
        cals = [c for c in cfg.get('calendars', []) if c.get('url')]
        if any(c['url'] == url for c in cals):
            return {'ok': True, 'exists': True, **self.status()}
        # проверяем, что по ссылке действительно календарь
        try:
            raw = self._fetch(url)
        except Exception as e:
            return {'ok': False, 'error': f'Не удалось загрузить календарь: {e}'[:300]}
        if b'BEGIN:VCALENDAR' not in raw[:4000]:
            return {'ok': False, 'error': 'По этой ссылке не календарь (.ics). Нужен «Секретный адрес в формате iCal» из настроек календаря Google'}
        cal_name = ''
        for line in raw[:20000].decode('utf-8', 'ignore').splitlines():
            if line.startswith('X-WR-CALNAME:'):
                cal_name = line.split(':', 1)[1].strip()
                break
        cals.append({'url': url, 'name': name or cal_name or u.netloc, 'addedAt': time.strftime('%Y-%m-%dT%H:%M:%S')})
        cfg['calendars'] = cals
        self._write(self.cfg_file, cfg)
        r = self.sync()
        return {'ok': True, **r}

    def remove(self, cid):
        cfg = self._read(self.cfg_file, {})
        cfg['calendars'] = [c for c in cfg.get('calendars', []) if c.get('url') and self._cal_id(c['url']) != cid]
        self._write(self.cfg_file, cfg)
        d = self.load_data()
        d['events'] = [e for e in d.get('events', []) if e.get('calendarId') != cid]
        d['calendars'] = [c for c in d.get('calendars', []) if c.get('id') != cid]
        self._write(self.data_file, d)

    @staticmethod
    def _fetch(url):
        req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': 'text/calendar, */*;q=0.8', 'Accept-Encoding': 'gzip'})
        with urllib.request.urlopen(req, timeout=40) as r:
            raw = r.read(MAX_BYTES)
            if r.headers.get('Content-Encoding', '').lower() == 'gzip':
                try:
                    raw = gzip.decompress(raw)
                except Exception:
                    pass
        return raw

    def sync(self):
        from datetime import date, timedelta
        today = date.today()
        w0, w1 = today - timedelta(days=self.WINDOW_BACK), today + timedelta(days=self.WINDOW_AHEAD)
        out, cals = [], []
        for c in self.calendars():
            cid = self._cal_id(c['url'])
            info = {'id': cid, 'name': c.get('name') or '', 'events': 0, 'error': None}
            try:
                raw = self._fetch(c['url'])
                evs, cal_name = ics_events(raw.decode('utf-8', 'ignore'), w0, w1)
                if not info['name']:
                    info['name'] = cal_name or urllib.parse.urlsplit(c['url']).netloc
                for e in evs:
                    e['calendarId'] = cid
                    e['calendar'] = info['name']
                out.extend(evs)
                info['events'] = len(evs)
            except Exception as e:
                info['error'] = f'{e.__class__.__name__}: {e}'[:200]
                # календарь не загрузился — оставляем прошлые события, чтобы они не исчезли из приложения
                out.extend([e for e in self.load_data().get('events', []) if e.get('calendarId') == cid])
            cals.append(info)
        from datetime import datetime, timezone
        data = {'events': out, 'calendars': cals, 'syncedAt': datetime.now(timezone.utc).isoformat(),
                'window': {'from': w0.isoformat(), 'to': w1.isoformat()}}
        self._write(self.data_file, data)
        return {'ok': True, 'events': len(out), 'calendars': cals, 'syncedAt': data['syncedAt'], 'window': data['window']}


# ---- разбор iCalendar без сторонних библиотек ----
def _ics_unfold(text):
    lines = []
    for raw in text.replace('\r\n', '\n').replace('\r', '\n').split('\n'):
        if raw[:1] in (' ', '\t') and lines:
            lines[-1] += raw[1:]
        else:
            lines.append(raw)
    return lines


def _ics_prop(line):
    """'DTSTART;TZID=Europe/Moscow:20260101T100000' -> ('DTSTART', {'TZID': 'Europe/Moscow'}, '20260101T100000')"""
    i, n, in_q = 0, len(line), False
    while i < n:
        ch = line[i]
        if ch == '"':
            in_q = not in_q
        elif ch == ':' and not in_q:
            break
        i += 1
    head, value = line[:i], line[i + 1:]
    parts = head.split(';')
    params = {}
    for p in parts[1:]:
        if '=' in p:
            k, v = p.split('=', 1)
            params[k.upper()] = v.strip('"')
    return parts[0].upper(), params, value


def _ics_unescape(v):
    return v.replace('\\n', '\n').replace('\\N', '\n').replace('\\,', ',').replace('\\;', ';').replace('\\\\', '\\')


def _ics_tz(name):
    from datetime import timezone
    if not name:
        return None
    try:
        from zoneinfo import ZoneInfo
        return ZoneInfo(name)
    except Exception:
        pass
    # Outlook-стиль ("(UTC+03:00) Moscow…") и другие неизвестные имена: берём смещение, если оно есть
    import re as _re
    m = _re.search(r'UTC([+-])(\d{2}):?(\d{2})', name)
    if m:
        from datetime import timedelta
        sign = 1 if m.group(1) == '+' else -1
        return timezone(sign * timedelta(hours=int(m.group(2)), minutes=int(m.group(3))))
    return None


def _ics_dt(value, params):
    """Значение DTSTART/DTEND/EXDATE -> (datetime с tz или date, all_day)."""
    from datetime import datetime, date, timezone
    v = value.strip()
    if params.get('VALUE') == 'DATE' or (len(v) == 8 and v.isdigit()):
        return date(int(v[:4]), int(v[4:6]), int(v[6:8])), True
    utc = v.endswith('Z')
    v = v.rstrip('Z')
    try:
        t = datetime.strptime(v, '%Y%m%dT%H%M%S')
    except ValueError:
        t = datetime.strptime(v[:13], '%Y%m%dT%H%M')
    if utc:
        return t.replace(tzinfo=timezone.utc), False
    tz = _ics_tz(params.get('TZID'))
    return (t.replace(tzinfo=tz) if tz else t.astimezone()), False   # без TZID — считаем местным временем


def _ics_rrule(rule):
    out = {}
    for part in rule.split(';'):
        if '=' in part:
            k, v = part.split('=', 1)
            out[k.upper()] = v
    return out


_WD = {'MO': 0, 'TU': 1, 'WE': 2, 'TH': 3, 'FR': 4, 'SA': 5, 'SU': 6}


def _byday(spec):
    """'2TU' -> (2, 1); '-1FR' -> (-1, 4); 'MO' -> (0, 0)"""
    import re as _re
    m = _re.match(r'^([+-]?\d+)?([A-Z]{2})$', spec.strip())
    if not m or m.group(2) not in _WD:
        return None
    return (int(m.group(1) or 0), _WD[m.group(2)])


def _month_days(y, m, wd, n):
    """Дни месяца с данным днём недели: n>0 — n-й, n<0 — с конца, n==0 — все."""
    import calendar as _c
    days = [d for d in range(1, _c.monthrange(y, m)[1] + 1) if _c.weekday(y, m, d) == wd]
    if n == 0:
        return days
    try:
        return [days[n - 1] if n > 0 else days[n]]
    except IndexError:
        return []


def _expand(start, rr, until_limit, exdates, limit=3000):
    """Моменты повторов (того же типа, что start: date или datetime) до until_limit включительно."""
    from datetime import timedelta, datetime, date
    freq = rr.get('FREQ', 'DAILY')
    interval = max(1, int(rr.get('INTERVAL', '1') or 1))
    count = int(rr['COUNT']) if rr.get('COUNT') else None
    until = None
    if rr.get('UNTIL'):
        u, _ = _ics_dt(rr['UNTIL'], {})
        if isinstance(start, datetime):
            if isinstance(u, date) and not isinstance(u, datetime):
                u = datetime(u.year, u.month, u.day, 23, 59, 59, tzinfo=start.tzinfo)
            elif u.tzinfo is None:
                u = u.replace(tzinfo=start.tzinfo)
        else:
            if isinstance(u, datetime):
                u = u.date()
        until = u
    is_dt = isinstance(start, datetime)
    bydays = [b for b in (_byday(x) for x in rr.get('BYDAY', '').split(',') if x) if b]
    bymonthday = [int(x) for x in rr.get('BYMONTHDAY', '').split(',') if x.strip().lstrip('-').isdigit()]
    bymonth = [int(x) for x in rr.get('BYMONTH', '').split(',') if x.strip().isdigit()]
    stop = until_limit if until is None else min(until, until_limit)
    out, produced, guard = [], 0, 0
    s_date = start.date() if is_dt else start
    tod = (start.hour, start.minute, start.second) if is_dt else None

    def mk(d):
        if not is_dt:
            return d
        return datetime(d.year, d.month, d.day, *tod, tzinfo=start.tzinfo)

    def emit(d):
        nonlocal produced
        if d < s_date:
            return True
        m = mk(d)
        if m > stop:
            return False
        if m not in exdates:
            out.append(m)
        produced += 1
        return count is None or produced < count

    if freq == 'DAILY':
        d = s_date
        while guard < limit:
            guard += 1
            if bydays and d.weekday() not in [w for _, w in bydays]:
                pass
            elif not emit(d):
                break
            d += timedelta(days=interval)
            if mk(d) > stop:
                break
    elif freq == 'WEEKLY':
        wds = sorted({w for _, w in bydays}) or [s_date.weekday()]
        week0 = s_date - timedelta(days=s_date.weekday())
        k = 0
        while guard < limit:
            guard += 1
            base = week0 + timedelta(days=7 * interval * k)
            if mk(base) > stop:
                break
            go = True
            for w in wds:
                if not emit(base + timedelta(days=w)):
                    go = False
                    break
            if not go:
                break
            k += 1
    elif freq == 'MONTHLY':
        y, m = s_date.year, s_date.month
        while guard < limit:
            guard += 1
            days = []
            if bydays:
                for n, w in bydays:
                    days += _month_days(y, m, w, n)
            elif bymonthday:
                import calendar as _c
                last = _c.monthrange(y, m)[1]
                days = [d if d > 0 else last + 1 + d for d in bymonthday if 0 < (d if d > 0 else last + 1 + d) <= last]
            else:
                import calendar as _c
                if s_date.day <= _c.monthrange(y, m)[1]:
                    days = [s_date.day]
            go = True
            for d in sorted(set(days)):
                if not emit(date(y, m, d)):
                    go = False
                    break
            if not go:
                break
            m += interval
            while m > 12:
                m -= 12
                y += 1
            if date(y, m, 1) > (stop.date() if is_dt else stop):
                break
    elif freq == 'YEARLY':
        y = s_date.year
        while guard < limit:
            guard += 1
            months = bymonth or [s_date.month]
            go = True
            for m in months:
                import calendar as _c
                if bydays:
                    days = []
                    for n, w in bydays:
                        days += _month_days(y, m, w, n)
                else:
                    dd = bymonthday[0] if bymonthday else s_date.day
                    days = [dd] if dd <= _c.monthrange(y, m)[1] else []
                for d in sorted(set(days)):
                    if not emit(date(y, m, d)):
                        go = False
                        break
                if not go:
                    break
            if not go:
                break
            y += interval
            if date(y, 1, 1) > (stop.date() if is_dt else stop):
                break
    return out


def _person(value, params):
    import re as _re
    email = _re.sub(r'^mailto:', '', value.strip(), flags=_re.I)
    name = params.get('CN', '') or email.split('@')[0]
    st = params.get('PARTSTAT', '')
    return {'name': name, 'email': email if '@' in email else '', 'status': {'ACCEPTED': 'да', 'DECLINED': 'нет', 'TENTATIVE': 'может быть', 'NEEDS-ACTION': ''}.get(st, '')}


def ics_events(text, w0, w1):
    """Все экземпляры событий календаря в окне дат [w0, w1] (date), время — местное (Mac). Возвращает (events, calendar_name)."""
    import hashlib
    import re as _re
    from datetime import datetime, date, timedelta
    cal_name = ''
    raw_events, cur = [], None
    for line in _ics_unfold(text):
        if line == 'BEGIN:VEVENT':
            cur = {'ATTENDEE': [], 'EXDATE': []}
            continue
        if line == 'END:VEVENT':
            if cur is not None:
                raw_events.append(cur)
            cur = None
            continue
        if cur is None:
            if line.startswith('X-WR-CALNAME:'):
                cal_name = _ics_unescape(line.split(':', 1)[1].strip())
            continue
        name, params, value = _ics_prop(line)
        if name == 'ATTENDEE':
            cur['ATTENDEE'].append(_person(value, params))
        elif name == 'EXDATE':
            for v in value.split(','):
                try:
                    cur['EXDATE'].append(_ics_dt(v, params)[0])
                except Exception:
                    pass
        elif name in ('DTSTART', 'DTEND', 'RECURRENCE-ID', 'DUE'):
            try:
                cur[name] = _ics_dt(value, params)
            except Exception:
                pass
        elif name == 'ORGANIZER':
            cur['ORGANIZER'] = _person(value, params)
        else:
            cur[name] = value

    def local(x):
        if isinstance(x, datetime):
            return x.astimezone()
        return x

    def key_of(x):
        x = local(x)
        return x.strftime('%Y%m%dT%H%M') if isinstance(x, datetime) else x.strftime('%Y%m%d')

    # переопределённые экземпляры повторов (RECURRENCE-ID): по UID + момент
    overrides = {}
    for e in raw_events:
        if e.get('RECURRENCE-ID') and e.get('UID'):
            overrides[(e['UID'], key_of(e['RECURRENCE-ID'][0]))] = e

    meet_re = _re.compile(r'https?://(?:meet\.google\.com|[\w.-]*zoom\.us|teams\.microsoft\.com|[\w.-]*webex\.com|telemost\.yandex\.ru|[\w.-]*ktalk\.ru|salutejazz\.ru|jazz\.sber\.ru|meet\.jit\.si|[\w.-]*whereby\.com)/\S+', _re.I)
    url_re = _re.compile(r'https?://\S+')
    out = []

    def push(e, start, end, all_day, recurring, inst_key):
        if (e.get('STATUS') or '').upper() == 'CANCELLED':
            return
        title = _ics_unescape(e.get('SUMMARY', '')).strip() or 'Без названия'
        desc = _ics_unescape(e.get('DESCRIPTION', '')).strip()
        place = _ics_unescape(e.get('LOCATION', '')).strip()
        meet = e.get('X-GOOGLE-CONFERENCE', '').strip()
        if not meet:
            m = meet_re.search(desc) or meet_re.search(place) or meet_re.search(e.get('URL', ''))
            if m:
                meet = m.group(0).rstrip('.,;)>')
        if not meet and url_re.match(place):
            meet = place
        uid = e.get('UID', '') or title
        key = hashlib.sha1(f'{uid}|{inst_key}'.encode('utf-8')).hexdigest()[:16]
        s, en = local(start), local(end) if end else None
        if all_day:
            # многодневное событие без времени — по одной записи на каждый день (не больше 14)
            days = max(1, min(14, ((en - s).days if en else 1)))
            for i in range(days):
                d = s + timedelta(days=i)
                if d < w0 or d > w1:
                    continue
                out.append({'key': key if i == 0 else hashlib.sha1(f'{uid}|{inst_key}|{i}'.encode('utf-8')).hexdigest()[:16],
                            'uid': uid, 'title': title, 'date': d.isoformat(), 'time': '', 'endTime': '', 'allDay': True,
                            'place': place, 'description': desc[:2000], 'meetUrl': meet, 'status': (e.get('STATUS') or '').lower(),
                            'organizer': e.get('ORGANIZER'), 'attendees': e.get('ATTENDEE', [])[:40], 'recurring': recurring,
                            'modified': e.get('LAST-MODIFIED', '')})
            return
        if s.date() < w0 or s.date() > w1:
            return
        out.append({'key': key, 'uid': uid, 'title': title, 'date': s.strftime('%Y-%m-%d'), 'time': s.strftime('%H:%M'),
                    'endTime': en.strftime('%H:%M') if en and en.date() == s.date() else (en.strftime('%H:%M') if en else ''),
                    'allDay': False, 'place': place, 'description': desc[:2000], 'meetUrl': meet, 'status': (e.get('STATUS') or '').lower(),
                    'organizer': e.get('ORGANIZER'), 'attendees': e.get('ATTENDEE', [])[:40], 'recurring': recurring,
                    'modified': e.get('LAST-MODIFIED', '')})

    for e in raw_events:
        if not e.get('DTSTART') or e.get('RECURRENCE-ID'):
            continue
        start, all_day = e['DTSTART']
        end = e['DTEND'][0] if e.get('DTEND') else None
        if end is None and e.get('DURATION'):
            m = _re.match(r'^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$', e['DURATION'])
            if m:
                d_, h_, mi_, s_ = [int(x or 0) for x in m.groups()]
                end = start + timedelta(days=d_, hours=h_, minutes=mi_, seconds=s_)
        dur = (end - start) if end else None
        if not e.get('RRULE'):
            push(e, start, end, all_day, False, key_of(start))
            continue
        rr = _ics_rrule(e['RRULE'])
        # до какого момента разворачивать: конец окна (в типе start)
        if isinstance(start, datetime):
            limit = datetime(w1.year, w1.month, w1.day, 23, 59, 59, tzinfo=start.tzinfo)
        else:
            limit = w1
        exset = set()
        for x in e.get('EXDATE', []):
            if isinstance(start, datetime) and isinstance(x, datetime):
                exset.add(x.astimezone(start.tzinfo).replace(microsecond=0))
            elif isinstance(start, datetime) and isinstance(x, date):
                exset.add(datetime(x.year, x.month, x.day, start.hour, start.minute, start.second, tzinfo=start.tzinfo))
            elif isinstance(x, datetime):
                exset.add(x.date())
            else:
                exset.add(x)
        try:
            moments = _expand(start, rr, limit, exset)
        except Exception:
            moments = [start]
        for mnt in moments:
            k = key_of(mnt)
            ov = overrides.get((e.get('UID', ''), k))
            if ov is not None:
                o_start, o_all = ov['DTSTART'] if ov.get('DTSTART') else (mnt, all_day)
                o_end = ov['DTEND'][0] if ov.get('DTEND') else ((o_start + dur) if dur else None)
                merged = {**e, **{k2: v2 for k2, v2 in ov.items() if k2 not in ('EXDATE',) and not (k2 == 'ATTENDEE' and not v2)}}
                push(merged, o_start, o_end, o_all, True, k)
            else:
                push(e, mnt, (mnt + dur) if dur else None, all_day, True, k)
    # переопределения, чей исходный момент вне развёрнутых (перенесённые в окно встречи)
    seen = {(x['uid'], x['key']) for x in out}
    for (uid, k), ov in overrides.items():
        base = next((e for e in raw_events if e.get('UID') == uid and not e.get('RECURRENCE-ID')), None)
        if base is None or not ov.get('DTSTART'):
            continue
        key = hashlib.sha1(f'{uid}|{k}'.encode('utf-8')).hexdigest()[:16]
        if any(x['key'] == key for x in out):
            continue
        o_start, o_all = ov['DTSTART']
        o_end = ov['DTEND'][0] if ov.get('DTEND') else None
        merged = {**base, **{k2: v2 for k2, v2 in ov.items() if k2 not in ('EXDATE',) and not (k2 == 'ATTENDEE' and not v2)}}
        push(merged, o_start, o_end, o_all, True, k)
    out.sort(key=lambda x: (x['date'], x['time']))
    return out, cal_name


class Whoop:
    """Вход через WHOOP (OAuth 2.0) и сбор данных API v2. Всё хранится в папке whoop/: config.json
    (client_id, client_secret — вводит пользователь), tokens.json (вход), data.json (собранные данные)."""
    AUTH = 'https://api.prod.whoop.com/oauth/oauth2/auth'
    TOKEN = 'https://api.prod.whoop.com/oauth/oauth2/token'
    API = 'https://api.prod.whoop.com/developer'
    SCOPES = 'offline read:recovery read:cycles read:sleep read:workout read:profile read:body_measurement'

    def __init__(self, folder):
        self.dir = folder
        self.cfg_file = os.path.join(folder, 'config.json')
        self.tok_file = os.path.join(folder, 'tokens.json')
        self.data_file = os.path.join(folder, 'data.json')
        self.state_file = os.path.join(folder, 'state.txt')

    def _read(self, f, default):
        try:
            with open(f, encoding='utf-8') as h:
                return json.load(h)
        except Exception:
            return default

    def _write(self, f, obj):
        os.makedirs(self.dir, exist_ok=True)
        tmp = f + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as h:
            json.dump(obj, h, ensure_ascii=False)
        os.replace(tmp, f)

    def config(self):
        c = self._read(self.cfg_file, {})
        return (str(c.get('client_id', '')).strip(), str(c.get('client_secret', '')).strip())

    def configured(self):
        cid, sec = self.config()
        return bool(cid and sec)

    def connected(self):
        return bool(self._read(self.tok_file, {}).get('refresh_token'))

    def redirect_uri(self):
        return f'http://127.0.0.1:{PORT}/__whoop/callback'

    def status(self):
        d = self._read(self.data_file, {})
        return {'ok': True, 'configured': self.configured(), 'connected': self.connected(), 'redirectUri': self.redirect_uri(),
                'lastSync': d.get('syncedAt'), 'days': len(d.get('days', {})), 'workouts': len(d.get('workouts', [])), 'profile': d.get('profile')}

    def auth_url(self):
        import secrets
        state = secrets.token_hex(4)          # ровно 8 символов, как требует WHOOP
        os.makedirs(self.dir, exist_ok=True)
        with open(self.state_file, 'w') as h:
            h.write(state)
        cid, _ = self.config()
        q = urllib.parse.urlencode({'client_id': cid, 'redirect_uri': self.redirect_uri(), 'response_type': 'code', 'scope': self.SCOPES, 'state': state})
        return f'{self.AUTH}?{q}'

    def _token_request(self, fields):
        body = urllib.parse.urlencode(fields).encode()
        req = urllib.request.Request(self.TOKEN, data=body, headers={'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json', 'User-Agent': WHOOP_UA})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                tok = json.loads(r.read().decode('utf-8'))
        except urllib.error.HTTPError as e:
            raise RuntimeError(f'WHOOP отклонил запрос ({e.code}): {e.read().decode("utf-8", "ignore")[:200]}')
        tok['obtained_at'] = time.time()
        self._write(self.tok_file, tok)
        return tok

    def exchange(self, code, state):
        try:
            with open(self.state_file) as h:
                expected = h.read().strip()
        except Exception:
            expected = ''
        if not code or not state or state != expected:
            raise RuntimeError('Неверный ответ от WHOOP (state не совпал). Попробуйте подключить ещё раз.')
        cid, sec = self.config()
        return self._token_request({'grant_type': 'authorization_code', 'code': code, 'client_id': cid, 'client_secret': sec, 'redirect_uri': self.redirect_uri()})

    def access_token(self):
        tok = self._read(self.tok_file, {})
        if not tok.get('refresh_token'):
            raise RuntimeError('WHOOP не подключён')
        if time.time() - float(tok.get('obtained_at', 0)) > float(tok.get('expires_in', 3600)) - 120:
            cid, sec = self.config()
            tok = self._token_request({'grant_type': 'refresh_token', 'refresh_token': tok['refresh_token'], 'client_id': cid, 'client_secret': sec, 'scope': 'offline'})
        return tok['access_token']

    def disconnect(self):
        for f in (self.tok_file, self.state_file):
            try:
                os.remove(f)
            except Exception:
                pass

    def _get(self, path, params=None):
        url = f'{self.API}{path}' + (('?' + urllib.parse.urlencode(params)) if params else '')
        req = urllib.request.Request(url, headers={'Authorization': 'Bearer ' + self.access_token(), 'Accept': 'application/json', 'User-Agent': WHOOP_UA})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.loads(r.read().decode('utf-8'))
        except urllib.error.HTTPError as e:
            if e.code == 429:
                raise RuntimeError('WHOOP: слишком много запросов, подождите минуту')
            raise RuntimeError(f'WHOOP ответил {e.code} на {path}')

    def _collection(self, path, start):
        out, token = [], None
        for _ in range(40):                     # не больше 1000 записей за раз
            params = {'limit': 25, 'start': start}
            if token:
                params['nextToken'] = token
            page = self._get(path, params)
            out.extend(page.get('records', []))
            token = page.get('next_token')
            if not token:
                break
        return out

    def load_data(self):
        return self._read(self.data_file, {'days': {}, 'workouts': [], 'profile': None, 'body': None, 'syncedAt': None})

    @staticmethod
    def _local_date(iso, offset):
        """Дата в часовом поясе записи: iso — время в UTC, offset — '+03:00' / 'Z'."""
        from datetime import datetime, timedelta, timezone
        t = datetime.fromisoformat(iso.replace('Z', '+00:00'))
        if offset and offset != 'Z':
            sign = 1 if offset[0] == '+' else -1
            hh, mm = offset[1:].split(':')
            t = t.astimezone(timezone(sign * timedelta(hours=int(hh), minutes=int(mm))))
        return t.strftime('%Y-%m-%d'), t.strftime('%H:%M')

    def sync(self, days=7):
        from datetime import datetime, timedelta, timezone
        start = (datetime.now(timezone.utc) - timedelta(days=days)).strftime('%Y-%m-%dT%H:%M:%S.000Z')
        data = self.load_data()
        daysd = data.setdefault('days', {})
        sleeps = self._collection('/v2/activity/sleep', start)
        recov = self._collection('/v2/recovery', start)
        cycles = self._collection('/v2/cycle', start)
        workouts = self._collection('/v2/activity/workout', start)
        by_sleep_id = {}
        for s in sleeps:
            if s.get('nap') or s.get('score_state') != 'SCORED' or not s.get('end'):
                continue
            sc = s.get('score') or {}
            st = sc.get('stage_summary') or {}
            date, wake = self._local_date(s['end'], s.get('timezone_offset'))
            _, bed = self._local_date(s['start'], s.get('timezone_offset'))
            asleep_ms = (st.get('total_in_bed_time_milli') or 0) - (st.get('total_awake_time_milli') or 0)
            rec = daysd.setdefault(date, {'date': date})
            rec.update({
                'sleepId': s.get('id'), 'cycleId': s.get('cycle_id'), 'bedTime': bed, 'wakeTime': wake,
                'hours': round(asleep_ms / 3600000, 2), 'inBedHours': round((st.get('total_in_bed_time_milli') or 0) / 3600000, 2),
                'remMin': round((st.get('total_rem_sleep_time_milli') or 0) / 60000), 'deepMin': round((st.get('total_slow_wave_sleep_time_milli') or 0) / 60000),
                'lightMin': round((st.get('total_light_sleep_time_milli') or 0) / 60000), 'awakeMin': round((st.get('total_awake_time_milli') or 0) / 60000),
                'disturbances': st.get('disturbance_count'), 'sleepCycles': st.get('sleep_cycle_count'),
                'performance': sc.get('sleep_performance_percentage'), 'efficiency': sc.get('sleep_efficiency_percentage'),
                'consistency': sc.get('sleep_consistency_percentage'), 'respiratoryRate': sc.get('respiratory_rate'),
                'sleepNeededHours': round(sum((sc.get('sleep_needed') or {}).get(k) or 0 for k in ('baseline_milli', 'need_from_sleep_debt_milli', 'need_from_recent_strain_milli', 'need_from_recent_nap_milli')) / 3600000, 2),
            })
            by_sleep_id[s.get('id')] = date
        for r in recov:
            if r.get('score_state') != 'SCORED':
                continue
            date = by_sleep_id.get(r.get('sleep_id'))
            if not date:
                continue
            sc = r.get('score') or {}
            daysd.setdefault(date, {'date': date}).update({
                'recovery': sc.get('recovery_score'), 'hrv': sc.get('hrv_rmssd_milli'), 'rhr': sc.get('resting_heart_rate'),
                'spo2': sc.get('spo2_percentage'), 'skinTemp': sc.get('skin_temp_celsius'), 'calibrating': sc.get('user_calibrating'),
            })
        for c in cycles:
            if c.get('score_state') != 'SCORED' or not c.get('start'):
                continue
            date, _ = self._local_date(c['start'], c.get('timezone_offset'))
            sc = c.get('score') or {}
            daysd.setdefault(date, {'date': date}).update({
                'strain': sc.get('strain'), 'kcal': round((sc.get('kilojoule') or 0) / 4.184), 'avgHr': sc.get('average_heart_rate'),
                'maxHr': sc.get('max_heart_rate'), 'steps': c.get('step_count'),
            })
        known = {w['id'] for w in data.get('workouts', [])}
        for w in workouts:
            if w.get('score_state') != 'SCORED' or w.get('id') in known or not w.get('start') or not w.get('end'):
                continue
            sc = w.get('score') or {}
            date, t0 = self._local_date(w['start'], w.get('timezone_offset'))
            dur = (datetime.fromisoformat(w['end'].replace('Z', '+00:00')) - datetime.fromisoformat(w['start'].replace('Z', '+00:00'))).total_seconds() / 60
            data.setdefault('workouts', []).append({
                'id': w['id'], 'date': date, 'time': t0, 'sport': w.get('sport_name') or 'Тренировка', 'durationMin': round(dur),
                'strain': sc.get('strain'), 'avgHr': sc.get('average_heart_rate'), 'maxHr': sc.get('max_heart_rate'),
                'kcal': round((sc.get('kilojoule') or 0) / 4.184), 'distanceM': sc.get('distance_meter'),
            })
        try:
            data['profile'] = self._get('/v2/user/profile/basic')
            data['body'] = self._get('/v2/user/measurement/body')
        except Exception:
            pass
        # держим 400 дней
        edge = (datetime.now(timezone.utc) - timedelta(days=400)).strftime('%Y-%m-%d')
        data['days'] = {k: v for k, v in daysd.items() if k >= edge}
        data['workouts'] = [w for w in data.get('workouts', []) if w['date'] >= edge]
        data['syncedAt'] = datetime.now(timezone.utc).isoformat()
        self._write(self.data_file, data)
        return {'ok': True, 'days': len(data['days']), 'workouts': len(data['workouts']), 'syncedAt': data['syncedAt']}


if __name__ == '__main__':
    srv = ThreadingHTTPServer(('127.0.0.1', PORT), Handler)
    print(f'ULTIMATE: http://127.0.0.1:{PORT}/')
    if TG_AUTO_MIN > 0:
        threading.Thread(target=tg_auto_loop, daemon=True).start()
    # Воркер расшифровки живёт и умирает вместе с сервером (start.command убивает сервер по порту — SIGTERM)
    threading.Thread(target=VOICE.loop, daemon=True).start()
    atexit.register(VOICE.stop)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
