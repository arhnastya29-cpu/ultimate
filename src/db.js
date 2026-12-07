// Слой хранения: все коллекции держатся в памяти и сохраняются в IndexedDB
// (с резервом на localStorage). Любая мутация уведомляет подписчиков.
//
// API:
//   await db.ready
//   db.all(col)                 -> массив (копия ссылки, не мутировать)
//   db.get(col, id)             -> запись или undefined
//   db.where(col, predicate)    -> отфильтрованный массив
//   db.add(col, obj)            -> запись с id и createdAt
//   db.update(col, id, patch)   -> обновлённая запись (patch может быть функцией)
//   db.upsert(col, obj)         -> по obj.id
//   db.remove(col, id)
//   db.settings()               -> объект настроек; db.setSettings(patch)
//   db.subscribe(fn)            -> отписка; fn(colName)
//   db.exportJSON() / db.importJSON(obj, {merge})
//   db.clearAll()

export const COLLECTIONS = [
  'learningAreas', 'learningItems', 'studySessions', 'flashcards',
  'goals', 'tasks', 'projects', 'streams', 'visionItems',
  'shadowTasks', 'shadowNotes',
  'people', 'commitments', 'contacts',
  'kbSections', 'kbPages', 'ideas', 'events', 'noteFolders', 'calReviews',
  'checkins', 'labTests', 'healthTodos', 'medications', 'medLogs',
  'workouts', 'workoutTemplates',
  'foods', 'meals', 'dayLogs',
  'habits', 'habitLogs',
  'sleepLogs',
  'books', 'notes',
  'transactions', 'budgets', 'financeGoals',
  'journal', 'weeklyReviews',
  'signalSources', 'signalItems', 'signalDigests',
  'whoopDays',
  'chatDigests',
  'learnTopics', 'learnExplore',
  'retros',
];

export const DEFAULT_SETTINGS = {
  name: '',
  theme: 'space',          // space | dark | light | auto — по умолчанию «Космос» (редизайн 1.12.2026)
  themeV: 3,
  visionStatement: '',     // текст «картины будущего» на вкладке Визуализация               // версия темы: при смене оформления один раз переключаем на тёмную
  kcalTarget: 2000,
  proteinTarget: 120,
  fatTarget: 70,
  carbsTarget: 220,
  waterTarget: 2000,       // мл
  sleepTarget: 8,          // часов
  stepsTarget: 8000,
  currency: '₽',
  weekStartsMonday: true,
  learningWeeklyMinutes: 300,
  // --- тон и шум ---
  tone: 'neutral',          // neutral | support | business — обращение и стиль сообщений
  quotes: false,            // показывать послания/цитаты (рекомендации CEO с пометкой или встроенные)
  eveningFrom: 18,          // час, с которого на главной появляется вечерняя рефлексия
  noteSortAuto: true,       // модель на Mac сама раскладывает заметки по блокам (note-sort.js)
  calPrepAuto: true,        // модель на Mac сама готовит памятки к встречам ближайших полутора суток (cal-ai.js)
  calRemind: true,          // за 2 минуты до встречи предлагать «Записать»
  // --- модули и навигация ---
  preset: 'full',           // minimal | work | health | full | custom
  modules: {},              // { pageId: 'on' | 'off' | 'hidden' } — off: раздел выключен; hidden: скрыт из меню
  mobileTab: 'work',        // третий слот нижней панели: 'work' (хаб «Работа») или id раздела
  aiFab: true,              // плавающая кнопка помощника (только при настроенном ключе)
  ceoPersonId: null,        // человек, которого показывает Shadow (по умолчанию первый type: 'ceo')
  unifyV: 0,                // версия миграции данных (см. migrate.js)
  todayLayoutV: 0,          // версия раскладки главной (2 — редизайн «Космос»: цитата, событие, фокус, привычки, самочувствие, ссылки)
  // --- сигналы (новости) ---
  signalsProxy: 'auto',     // как загружать ленты: auto | local | direct | шаблон адреса с {url}
  signalsFocus: '',         // что важно в сводке: «продукт, AI, рынок…»
  signalsKeepDays: 14,      // сколько дней хранить непрочитанные записи
  signalsHours: 24,         // за какой период собирать сводку
  signalsTopics: null,      // свои темы для разметки (null — список по умолчанию из signals.js)
  signalsAutoTag: true,     // размечать новые записи моделью после обновления ленты
  signalsAutoDigest: true,  // утренняя сводка сама при первом открытии за день
  signalsWeekly: true,      // обзор недели по понедельникам
  signalsTranslate: true,   // переводить новости не на русском (заголовок и анонс)
  signalsTranslateWeb: true, // без модели (телефон) — переводить через Google Переводчик (новости публичные, личные данные не уходят)
  // --- чаты: итоги разбора (без переписки) в базе, чтобы видеть их на телефоне ---
  chatsSyncSummary: true,   // хранить результат разбора в базе (синхронизируется); сама переписка остаётся на Mac
  chatsAutoReview: true,    // на Mac разбирать переписку самой после каждого сбора
  chatPeople: {},           // связка чатов Telegram с карточками «Люди»: { chatId: personId }
  chatsHidden: [],          // строки разбора, отмеченные «не важно» (нормализованный текст), скрыты на всех устройствах
  // --- темы для разбора (База знаний → Обучение): модель на Mac предлагает темы и статьи по областям обучения ---
  learnAutoTopics: true,    // подбирать новые темы раз в день самой
  learnTopicsPerDay: 3,     // сколько тем за раз
  learnInterests: '',       // что ещё интересно, своими словами
  // --- исследования (База знаний → раздел «Исследования») ---
  researchInterests: '',    // что интересно: модель подбирает исследования по этому описанию
  researchDismissed: [],    // id подсказок OpenAlex, отмеченных «не интересно»
  researchInit: false,      // раздел «Исследования» уже создавался (повторно не создаём после удаления)
};

const DB_NAME = 'lifeos';
const STORE = 'kv';

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function openIDB() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return resolve(null);
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

function idbGetAll(idb) {
  return new Promise((resolve) => {
    const out = {};
    const tx = idb.transaction(STORE, 'readonly');
    const store = tx.objectStore(STORE);
    const req = store.openCursor();
    req.onsuccess = (e) => {
      const cur = e.target.result;
      if (cur) { out[cur.key] = cur.value; cur.continue(); } else resolve(out);
    };
    req.onerror = () => resolve(out);
  });
}

function idbPut(idb, key, value) {
  return new Promise((resolve) => {
    try {
      const tx = idb.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch (e) { console.warn('IndexedDB put failed', e); resolve(false); }
  });
}

// Запасное место на случай, если IndexedDB не принимает записи: localStorage 'lifeos_fb' = { key: { at, value } }.
const FB_KEY = 'lifeos_fb';
function fbAll() { try { return JSON.parse(localStorage.getItem(FB_KEY) || '{}') || {}; } catch { return {}; } }
function fbWrite(key, value) { try { const all = fbAll(); all[key] = { at: Date.now(), value }; localStorage.setItem(FB_KEY, JSON.stringify(all)); return true; } catch (e) { console.warn('fallback persist failed', e); return false; } }
function fbDrop(key) { try { const all = fbAll(); if (!(key in all)) return; delete all[key]; if (Object.keys(all).length) localStorage.setItem(FB_KEY, JSON.stringify(all)); else localStorage.removeItem(FB_KEY); } catch {} }

function idbClear(idb) {
  return new Promise((resolve) => {
    const tx = idb.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).clear();
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
  });
}

class Store {
  constructor() {
    this.data = {};
    this._settings = { ...DEFAULT_SETTINGS };
    this.tombstones = {};   // { col: { id: isoDate } } — удалённые записи, нужны для синхронизации
    this.subs = new Set();
    this.idb = null;
    this._pending = new Map();
    for (const c of COLLECTIONS) this.data[c] = [];
    this.ready = this._load();
  }

  async _load() {
    this.idb = await openIDB();
    let raw = {};
    if (this.idb) raw = await idbGetAll(this.idb);
    else {
      try { raw = JSON.parse(localStorage.getItem('lifeos') || '{}'); } catch { raw = {}; }
    }
    // Записи, которые в прошлый раз не влезли в IndexedDB и легли в запасное место, — они новее.
    const fb = this.idb ? fbAll() : {};
    for (const [k, v] of Object.entries(fb)) raw[k] = v.value;
    for (const c of COLLECTIONS) if (Array.isArray(raw[c])) this.data[c] = raw[c];
    if (raw.tombstones && typeof raw.tombstones === 'object') this.tombstones = raw.tombstones;
    // Проверка, что база вообще принимает записи (иначе данные пропадут при перезагрузке).
    this.probeOk = this.idb ? await idbPut(this.idb, '__probe', Date.now()) : true;
    if (this.idb && this.probeOk) for (const k of Object.keys(fb)) this._persist(k);   // вернуть запасные записи в базу
    if (this.idb && !this.probeOk) window.dispatchEvent(new CustomEvent('ultimate:storage', { detail: { key: '__probe', via: 'none' } }));
    if (raw.settings && typeof raw.settings === 'object') this._settings = { ...DEFAULT_SETTINGS, ...raw.settings };
    // Однократная миграция на Deep Space: старые настройки могли хранить светлую/авто тему.
    if ((raw.settings || {}).themeV !== DEFAULT_SETTINGS.themeV) {
      this._settings = { ...this._settings, theme: 'space', themeV: DEFAULT_SETTINGS.themeV };
      this._persist('settings');
    }
    return this;
  }

  _persist(key) {
    // Дебаунс записи на коллекцию, чтобы не долбить диск при серии изменений.
    if (this._pending.has(key)) clearTimeout(this._pending.get(key));
    this._pending.set(key, setTimeout(async () => {
      this._pending.delete(key);
      const value = key === 'settings' ? this._settings : key === 'tombstones' ? this.tombstones : this.data[key];
      let via = 'none';
      if (this.idb && await idbPut(this.idb, key, value)) { via = 'idb'; fbDrop(key); }
      else if (this.idb) { if (fbWrite(key, value)) via = 'local'; }        // IndexedDB не записал — запасное место, вернём в базу при следующем запуске
      else {
        try {
          const all = JSON.parse(localStorage.getItem('lifeos') || '{}');
          all[key] = value;
          localStorage.setItem('lifeos', JSON.stringify(all));
          via = 'local';
        } catch (e) { console.warn('persist failed', e); }
      }
      this.lastPersist = { at: new Date().toISOString(), key, via };
      if (via !== 'idb' && this.idb) { console.error('IndexedDB не принял запись', key); window.dispatchEvent(new CustomEvent('ultimate:storage', { detail: { key, via } })); }
    }, 120));
  }

  // Состояние хранилища для Настроек: где лежат данные и прошла ли последняя запись.
  storageInfo() {
    const n = COLLECTIONS.reduce((s, c) => s + this.data[c].length, 0);
    return { engine: this.idb ? 'IndexedDB' : 'localStorage', probeOk: this.probeOk, records: n, last: this.lastPersist, fallback: Object.keys(fbAll()).length };
  }

  _emit(col) { for (const fn of this.subs) { try { fn(col); } catch (e) { console.error(e); } } }

  subscribe(fn) { this.subs.add(fn); return () => this.subs.delete(fn); }

  all(col) { this._check(col); return this.data[col]; }
  get(col, id) { this._check(col); return this.data[col].find(r => r.id === id); }
  where(col, pred) { this._check(col); return this.data[col].filter(pred); }

  add(col, obj) {
    this._check(col);
    const now = new Date().toISOString();
    const clean = Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));   // undefined не должен затирать id/createdAt
    const rec = { id: uid(), createdAt: now, updatedAt: now, ...clean };
    this.data[col] = [...this.data[col], rec];
    this._persist(col); this._emit(col);
    return rec;
  }

  update(col, id, patch) {
    this._check(col);
    let updated;
    this.data[col] = this.data[col].map(r => {
      if (r.id !== id) return r;
      const p = typeof patch === 'function' ? patch(r) : patch;
      updated = { ...r, ...p, updatedAt: new Date().toISOString() };
      return updated;
    });
    if (updated) { this._persist(col); this._emit(col); }
    return updated;
  }

  upsert(col, obj) {
    if (obj.id && this.get(col, obj.id)) return this.update(col, obj.id, obj);
    return this.add(col, obj);
  }

  remove(col, id) {
    this._check(col);
    const before = this.data[col].length;
    this.data[col] = this.data[col].filter(r => r.id !== id);
    if (this.data[col].length !== before) {
      (this.tombstones[col] ||= {})[id] = new Date().toISOString();
      this._persist(col); this._persist('tombstones'); this._emit(col);
    }
  }

  settings() { return this._settings; }
  setSettings(patch) {
    this._settings = { ...this._settings, ...patch, updatedAt: new Date().toISOString() };
    this._persist('settings'); this._emit('settings');
    return this._settings;
  }

  // Снимок всего состояния для синхронизации и применение слитого состояния (без изменения меток времени).
  snapshot() {
    const collections = {};
    for (const c of COLLECTIONS) collections[c] = this.data[c];
    return { v: 1, settings: this._settings, tombstones: this.tombstones, collections };
  }

  applyMerged(state) {
    for (const c of COLLECTIONS) {
      const next = Array.isArray(state.collections?.[c]) ? state.collections[c] : this.data[c];
      if (next !== this.data[c]) { this.data[c] = next; this._persist(c); }
    }
    if (state.tombstones) { this.tombstones = state.tombstones; this._persist('tombstones'); }
    if (state.settings) { this._settings = { ...DEFAULT_SETTINGS, ...state.settings }; this._persist('settings'); }
    this._emit('*');
  }

  exportJSON() {
    const out = { _app: 'lifeos', _version: 1, exportedAt: new Date().toISOString(), settings: this._settings };
    for (const c of COLLECTIONS) out[c] = this.data[c];
    return out;
  }

  async importJSON(obj, { merge = false } = {}) {
    if (!obj || typeof obj !== 'object') throw new Error('Неверный формат файла');
    for (const c of COLLECTIONS) {
      if (!Array.isArray(obj[c])) continue;
      if (merge) {
        const byId = new Map(this.data[c].map(r => [r.id, r]));
        for (const r of obj[c]) if (r && r.id) byId.set(r.id, r);
        this.data[c] = [...byId.values()];
      } else this.data[c] = obj[c];
      this._persist(c);
    }
    if (obj.settings) { this._settings = { ...DEFAULT_SETTINGS, ...obj.settings }; this._persist('settings'); }
    this._emit('*');
  }

  async clearAll() {
    for (const c of COLLECTIONS) this.data[c] = [];
    this._settings = { ...DEFAULT_SETTINGS };
    this.tombstones = {};
    if (this.idb) await idbClear(this.idb); else localStorage.removeItem('lifeos');
    this._emit('*');
  }

  _check(col) { if (!(col in this.data)) throw new Error('Неизвестная коллекция: ' + col); }
}

export const db = new Store();
