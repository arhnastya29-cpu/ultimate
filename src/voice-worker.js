// Расшифровка записей на этом Mac: статус воркера (voice/worker.py) с локального сервера и передача ему ключа.
// Ключ синхронизации (идентификатор полки и AES-ключ, не пароль) уже лежит в localStorage этого браузера —
// приложение на Mac отдаёт его серверу на 127.0.0.1, тот пишет voice/config.json. Ничего не уходит с Mac.
import { bridgeStatus } from './signals.js';
import { aiConfig } from './ai.js';

let st = null;          // ответ /__voice/status или null (не на Mac / сервер не отвечает)
const emit = () => window.dispatchEvent(new Event('ultimate:voiceworker'));

function base() {
  const b = bridgeStatus();
  if (b && b.base !== undefined) return b.base;
  return location.hostname === '127.0.0.1' || location.hostname === 'localhost' ? '' : 'http://127.0.0.1:8765';
}
async function call(path, body) {
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 6000);
  try {
    const r = await fetch(base() + path, { method: body ? 'POST' : 'GET', headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, signal: ctl.signal });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `сервер ответил ${r.status}`);
    return j;
  } finally { clearTimeout(tm); }
}

export const voiceWorkerStatus = () => st;
export async function refreshVoiceWorker() {
  try { st = await call('/__voice/status'); } catch { st = null; }
  emit(); return st;
}
// Ключ синхронизации из localStorage (src/sync.js хранит { vaultId, keyJwk, … })
function syncKey() { try { return JSON.parse(localStorage.getItem('ultimate_sync') || 'null'); } catch { return null; } }
export const canHandKey = () => !!syncKey()?.keyJwk?.k;
export async function handKey({ lang = 'ru' } = {}) {
  const k = syncKey();
  if (!k?.vaultId || !k?.keyJwk?.k) throw new Error('Сначала включите синхронизацию в этом окне: воркер читает записи тем же ключом');
  const ai = aiConfig();
  const r = await call('/__voice/key', { vaultId: k.vaultId, keyJwk: k.keyJwk, ollamaUrl: ai.ollamaUrl, ollamaModel: ai.ollamaModel, lang });
  st = r; emit(); return r;
}
export async function forgetKey() { const r = await call('/__voice/remove', {}); st = r; emit(); return r; }
