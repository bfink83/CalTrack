// Storage for the online copies, in Netlify Blobs.
//   data/<id>     { rev, tz, docs: { key: { rev, v } } }   the synced log, one blob per user
//   acct/<id>     { secret, created, pair, codes, grants } who may read it (only hashes of secrets)
//   pair/<hash>   { id }                                   finds the account for a connect code
// Every write is conditional on the version that was read, so the phone and Claude can't
// overwrite each other's changes.

import { createHash, randomBytes } from 'node:crypto';
import { getStore } from '@netlify/blobs';
import { applyOp, kindOf } from '../../js/ops.js';

const db = () => getStore({ name: 'caltrack', consistency: 'strong' });
export const hash = (s) => createHash('sha256').update(String(s)).digest('hex');
export const token = (bytes = 32) => randomBytes(bytes).toString('hex');
export const isId = (s) => /^[0-9a-f]{32}$/.test(s || '');

/** An error whose message is safe to show, with the HTTP status to send. */
export class Refusal extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export const read = (key) => db().get(key, { type: 'json' });
export const remove = (key) => db().delete(key);
export async function create(key, value) {
  const { modified } = await db().setJSON(key, value, { onlyIfNew: true });
  if (!modified) throw new Error('Key already exists');
}

/**
 * Change a blob safely: change(value) edits it in place and returns the result, and it runs again
 * on fresh data if someone else wrote in between. Return SKIP (or [SKIP, result]) to not write.
 */
export const SKIP = Symbol('skip');
export async function update(key, change) {
  for (let tries = 0; tries < 8; tries++) {
    const got = await db().getWithMetadata(key, { type: 'json' });
    if (!got) throw new Refusal('This CalTrack online copy no longer exists.', 401);
    const result = await change(got.data);
    if (result === SKIP) return undefined;
    if (Array.isArray(result) && result[0] === SKIP) return result[1];
    const { modified } = await db().setJSON(key, got.data, { onlyIfMatch: got.etag });
    if (modified) return result;
    await new Promise((r) => setTimeout(r, 40 * (tries + 1) * Math.random()));
  }
  throw new Refusal('CalTrack is busy. Try again.', 503);
}

const MAX_BYTES = 4_000_000; // functions can't return more than about 6 MB

/** Apply { key: op } to a user's data. Returns true if there was anything to apply. */
export function applyOps(data, ops) {
  const keys = Object.keys(ops).filter(kindOf);
  if (!keys.length) return false;
  data.rev++;
  for (const key of keys) {
    const { set = {}, del = [], first = [] } = ops[key];
    data.docs[key] = { rev: data.rev, v: applyOp(key, data.docs[key]?.v ?? null, { set, del, first }) };
  }
  if (JSON.stringify(data).length > MAX_BYTES) throw new Refusal('The online copy is full.', 413);
  return true;
}
