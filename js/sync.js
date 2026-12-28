// Optional online copy, so Claude can read and change the log through the connector.
// Off until the user turns it on in Settings. The phone stays the main copy and works offline:
// changes queue up in js/store.js and are sent from here whenever there is a connection.

import * as store from './store.js';

// Raise this when kindOf() in js/ops.js gains a key. A phone still running the older version skips that
// key and moves on, so the first sync after the update fetches everything once more.
const KEYS_VERSION = 2;

let running = null;
let again = false;
let timer;
let onRemote = () => {};
let onStatus = () => {};

/** state: off | ok | syncing | offline | lost (the online copy is gone). claude: { connectedAt, lastUsed } or null. */
export const status = { state: store.getSync() ? 'syncing' : 'off', claude: null };

function setStatus(patch) {
  Object.assign(status, patch);
  onStatus();
}

async function call(action, body = {}, opts = {}) {
  const s = store.getSync();
  const payload = JSON.stringify(body);
  const res = await fetch('/api/' + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(s ? { authorization: `Bearer ${s.id}.${s.secret}` } : {}) },
    body: payload,
    // Lets a small last change finish sending while the app is being closed (browsers cap this at 64 KB).
    keepalive: payload.length < 30000,
    ...opts,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw Object.assign(new Error(data?.error || `Server error (${res.status})`), { status: res.status });
  return data;
}

export function syncNow() {
  if (!store.getSync()) return Promise.resolve();
  if (running) {
    again = true;
    return running;
  }
  running = run().finally(() => {
    running = null;
    if (again) {
      again = false;
      syncNow();
    }
  });
  return running;
}

async function run() {
  const s = store.getSync();
  try {
    const res = await call('sync', { since: s.keys === KEYS_VERSION ? s.rev : 0, ops: store.takeQueue(), tz: Intl.DateTimeFormat().resolvedOptions().timeZone });
    if (store.getSync()?.id !== s.id) return; // turned off while this was on its way
    store.batchSent();
    let changed = false;
    for (const [key, value] of Object.entries(res.docs)) changed = store.saveRemote(key, value) || changed;
    store.saveSync({ ...s, rev: res.rev, keys: KEYS_VERSION });
    if (changed) onRemote();
    setStatus({ state: 'ok', claude: res.claude });
  } catch (err) {
    if (store.getSync()?.id === s.id) setStatus({ state: err.status === 401 ? 'lost' : 'offline' });
  }
}

export async function turnOn() {
  const { id, secret } = await call('account');
  store.saveSync({ id, secret, rev: 0 });
  store.queueEverything();
  setStatus({ state: 'syncing', claude: null });
  await syncNow();
}

/** Deletes the online copy and disconnects Claude. Nothing on the phone changes. */
export async function turnOff() {
  if (status.state !== 'lost') await call('delete');
  store.clearSync();
  setStatus({ state: 'off', claude: null });
}

/** A one-time code to type on the page Claude opens. Sends pending changes first. */
export async function connectCode() {
  await syncNow();
  return (await call('code')).code;
}

export async function disconnect() {
  await call('disconnect');
  setStatus({ claude: null });
}

export function start({ remote, status: statusFn }) {
  onRemote = remote;
  onStatus = statusFn;
  store.onQueued(() => {
    clearTimeout(timer);
    timer = setTimeout(syncNow, 1200);
  });
  document.addEventListener('visibilitychange', () => {
    clearTimeout(timer);
    syncNow(); // coming back: fetch Claude's changes. Leaving: send ours before iOS pauses the app.
  });
  window.addEventListener('online', syncNow);
  setInterval(() => { if (!document.hidden) syncNow(); }, 60000);
  syncNow();
}
