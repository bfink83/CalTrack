// The phone's side of the online copy: POST /api/<action>, called from js/sync.js.

import { SKIP, Refusal, applyOps, create, hash, isId, read, remove, token, update } from '../lib/data.mjs';

export const config = {
  path: '/api/:action',
  rateLimit: { windowLimit: 120, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};

const PAIR_MINUTES = 10;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L

/** The account id, once the device's secret checks out. */
async function signedIn(req) {
  const [id, secret] = (req.headers.get('authorization') || '').replace(/^Bearer /, '').split('.');
  const acct = isId(id) && secret ? await read('acct/' + id) : null;
  if (!acct || acct.secret !== hash(secret)) throw new Refusal('This device is not connected.', 401);
  return { id, acct };
}

/** The newest live connection, for the status line in Settings. */
function claudeStatus(acct) {
  const grants = Object.values(acct.grants);
  if (!grants.length) return null;
  return { connectedAt: Math.max(...grants.map((g) => g.created)), lastUsed: Math.max(...grants.map((g) => g.used || 0)) || null };
}

const actions = {
  async account() {
    const id = token(16);
    const secret = token();
    await create('data/' + id, { rev: 0, tz: 'UTC', docs: {} });
    await create('acct/' + id, { secret: hash(secret), created: Date.now(), pair: null, codes: [], grants: {} });
    return { id, secret };
  },

  async sync(req, body) {
    const { id, acct } = await signedIn(req);
    const since = Number(body.since) || 0;
    const ops = body.ops && typeof body.ops === 'object' ? body.ops : {};
    const tz = validZone(body.tz);
    return update('data/' + id, (data) => {
      const zoneChanged = tz && tz !== data.tz;
      if (zoneChanged) data.tz = tz;
      const wrote = applyOps(data, ops);
      const docs = {};
      for (const [k, d] of Object.entries(data.docs)) if (d.rev > since) docs[k] = d.v;
      const out = { rev: data.rev, docs, claude: claudeStatus(acct) };
      return wrote || zoneChanged ? out : [SKIP, out];
    });
  },

  async code(req) {
    const { id, acct } = await signedIn(req);
    if (acct.pair) await remove('pair/' + acct.pair.hash);
    // 256 isn't a multiple of 31, so the letters aren't perfectly even; 10 of them is still ~49 bits.
    const code = [...Buffer.from(token(10), 'hex')].map((b) => ALPHABET[b % ALPHABET.length]).join('');
    await create('pair/' + hash(code), { id });
    await update('acct/' + id, (a) => {
      a.pair = { hash: hash(code), expires: Date.now() + PAIR_MINUTES * 60000 };
    });
    return { code: `${code.slice(0, 5)}-${code.slice(5)}`, minutes: PAIR_MINUTES };
  },

  async disconnect(req) {
    const { id } = await signedIn(req);
    await update('acct/' + id, (a) => {
      a.grants = {};
      a.codes = [];
    });
    return { ok: true };
  },

  async delete(req) {
    const { id, acct } = await signedIn(req);
    if (acct.pair) await remove('pair/' + acct.pair.hash);
    await remove('data/' + id);
    await remove('acct/' + id); // last, so a failed delete can be tried again
    return { ok: true };
  },
};

function validZone(tz) {
  try {
    return tz && new Intl.DateTimeFormat('en', { timeZone: tz }) ? String(tz) : null;
  } catch {
    return null;
  }
}

export default async (req, context) => {
  const headers = { 'cache-control': 'no-store' };
  try {
    const action = Object.hasOwn(actions, context.params.action) && actions[context.params.action];
    if (!action) throw new Refusal('Not found', 404);
    // JSON only: a page on another site can't send that here without permission the server never gives.
    if (req.method !== 'POST' || !req.headers.get('content-type')?.startsWith('application/json')) throw new Refusal('POST JSON here', 405);
    const body = await req.json().catch(() => null);
    if (!body) throw new Refusal('Bad request');
    return Response.json(await action(req, body), { headers });
  } catch (err) {
    if (!(err instanceof Refusal)) console.error(err);
    return Response.json({ error: err instanceof Refusal ? err.message : 'Something went wrong' }, { status: err.status || 500, headers });
  }
};
