// Sign-in for the Claude connector (OAuth 2.1 with PKCE, as claude.com/docs/connectors/building/authentication
// describes). CalTrack has no accounts or passwords: the user proves the log is theirs by typing a
// one-time code from the app's Settings.

import { SKIP, Refusal, hash, isId, read, remove, token, update } from '../lib/data.mjs';
import { createHash } from 'node:crypto';

export const config = {
  path: [
    '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp',
    '/.well-known/oauth-authorization-server',
    '/oauth/register', '/oauth/authorize', '/oauth/token',
  ],
  rateLimit: { windowLimit: 120, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};

const ACCESS_SECONDS = 3600;
const CODE_MS = 5 * 60000;
const RETRY_MS = 2 * 60000; // how long a just-replaced refresh token still works, in case the reply got lost
const MAX_GRANTS = 10;

/**
 * Only Claude can be sent a sign-in: its hosted apps, or Claude Code on the user's own computer.
 * That list is what protects the sign-in, so client ids need no storage and are accepted as given.
 */
function allowedRedirect(uri) {
  if (['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'].includes(uri)) return true;
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?\/callback$/.test(uri || '');
}

const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store', 'access-control-allow-origin': '*' } });
const oauthError = (error, description, status = 400) => json({ error, error_description: description }, status);

function metadata(origin, path) {
  if (path.includes('protected-resource')) {
    return json({ resource: origin + '/mcp', authorization_servers: [origin], bearer_methods_supported: ['header'], resource_name: 'CalTrack' });
  }
  return json({
    issuer: origin,
    authorization_endpoint: origin + '/oauth/authorize',
    token_endpoint: origin + '/oauth/token',
    registration_endpoint: origin + '/oauth/register',
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    client_id_metadata_document_supported: true,
  });
}

async function register(req) {
  const body = await req.json().catch(() => null);
  const uris = body?.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || !uris.every(allowedRedirect)) {
    return oauthError('invalid_redirect_uri', 'Only Claude can connect to CalTrack.');
  }
  return json({
    client_id: 'claude-' + token(8),
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: String(body.client_name || 'Claude').slice(0, 80),
    redirect_uris: uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  }, 201);
}

// ---------- the page the user sees ------------------------------------------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(body, status = 200) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect Claude to CalTrack</title><style>
:root{color-scheme:light dark}
body{font:16px/1.5 -apple-system,system-ui,sans-serif;max-width:400px;margin:0 auto;padding:32px 20px}
h1{font-size:24px;line-height:1.25;margin:0 0 12px}ol,ul{padding-left:22px}
label{display:block;font-weight:600;margin:20px 0 6px}
input{font:600 22px ui-monospace,monospace;letter-spacing:.08em;text-transform:uppercase;text-align:center;width:100%;box-sizing:border-box;height:56px;border:1px solid #8888;border-radius:12px;background:transparent;color:inherit}
button{font:600 17px system-ui,sans-serif;width:100%;height:52px;margin-top:14px;border:0;border-radius:12px;background:#0f766e;color:#fff}
.err{color:#b91c1c;font-weight:600}@media(prefers-color-scheme:dark){.err{color:#fca5a5}}
small{opacity:.75}</style></head><body>${body}</body></html>`, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}

const FIELDS = ['client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'response_type'];

function consentPage(params, error = '') {
  const host = new URL(params.redirect_uri).hostname;
  const local = host !== 'claude.ai' && host !== 'claude.com';
  return page(`<h1>Connect Claude to your CalTrack log?</h1>
<p>Claude will be able to see and change your meals, foods, calorie goals and weigh-ins, until you disconnect it in CalTrack.</p>
<p>In CalTrack, open <b>Settings</b>, then <b>Claude connector</b>, and tap <b>Get a connect code</b>. Type it here.</p>
${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}
<form method="post" action="/oauth/authorize">
${FIELDS.map((f) => `<input type="hidden" name="${f}" value="${esc(params[f])}">`).join('')}
<label for="code">Connect code</label>
<input id="code" name="pair" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="14" placeholder="XXXXX-XXXXX" required autofocus>
<button>Connect</button></form>
<p><small>Access goes to <b>${esc(host)}</b>.${local ? ' That is a program on this computer. Continue only if you just started this from Claude Code.' : ' Continue only if you just started this from Claude.'}</small></p>`, error ? 400 : 200);
}

async function authorize(req, url) {
  const source = req.method === 'POST' ? await req.formData() : url.searchParams;
  const params = Object.fromEntries(FIELDS.map((f) => [f, String(source.get(f) ?? '')]));
  // Problems with the link itself are shown here, never sent on to an address we haven't checked.
  if (!allowedRedirect(params.redirect_uri) || !params.client_id || params.client_id.length > 500) {
    return page('<h1>This link can’t be used</h1><p>Only Claude can connect to CalTrack. Start again from Claude’s connector settings.</p>', 400);
  }
  const back = (extra) => {
    const to = new URL(params.redirect_uri);
    for (const [k, v] of Object.entries({ ...extra, ...(params.state ? { state: params.state } : {}) })) to.searchParams.set(k, v);
    return new Response(null, { status: 303, headers: { location: to.href, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
  };
  if (params.response_type !== 'code') return back({ error: 'unsupported_response_type' });
  if (params.code_challenge_method !== 'S256' || !/^[\w-]{43}$/.test(params.code_challenge)) return back({ error: 'invalid_request', error_description: 'PKCE with S256 is required' });
  if (req.method !== 'POST') return consentPage(params);

  const typed = hash(String(source.get('pair') || '').toUpperCase().replace(/[^A-Z0-9]/g, ''));
  const found = await read('pair/' + typed);
  const secret = token();
  const ok = found && await update('acct/' + found.id, (a) => {
    if (a.pair?.hash !== typed || a.pair.expires < Date.now()) return [SKIP, false];
    a.pair = null; // works once
    a.codes = [...a.codes.filter((c) => c.expires > Date.now()), {
      hash: hash(secret), expires: Date.now() + CODE_MS, client: params.client_id, redirect: params.redirect_uri, challenge: params.code_challenge,
    }];
    return true;
  }).catch((err) => { if (err instanceof Refusal && err.status === 401) return false; throw err; });
  if (!ok) return consentPage(params, 'That code didn’t work. Codes last 10 minutes and work once. Get a new one in CalTrack.');
  await remove('pair/' + typed);
  return back({ code: `${found.id}.${secret}` });
}

// ---------- tokens ----------------------------------------------------------
// "<account id>.<grant id>.<secret>": the ids find the record, and only the secret's hash is stored.

/** Give a grant new tokens. The refresh token it replaces is remembered, to spot a stolen one being reused. */
function issue(id, gid, grant) {
  const access = token();
  const refresh = token();
  const now = Date.now();
  grant.access = [{ hash: hash(access), expires: now + ACCESS_SECONDS * 1000 }, ...(grant.access || [])].filter((t) => t.expires > now).slice(0, 4);
  if (grant.refresh) grant.previous = { hash: grant.refresh, at: now };
  grant.refresh = hash(refresh);
  return { access_token: `${id}.${gid}.${access}`, token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: `${id}.${gid}.${refresh}` };
}

async function tokens(req) {
  const form = await req.formData().catch(() => null);
  const f = (k) => String(form?.get(k) ?? '');
  const bad = (why) => oauthError('invalid_grant', why);
  const type = f('grant_type');

  if (type === 'authorization_code') {
    const [id, secret] = f('code').split('.');
    if (!isId(id) || !secret) return bad('Unknown code');
    const challenge = createHash('sha256').update(f('code_verifier')).digest('base64url');
    const out = await update('acct/' + id, (a) => {
      const c = a.codes.find((x) => x.hash === hash(secret));
      if (!c) return [SKIP, null];
      a.codes = a.codes.filter((x) => x !== c); // works once, even when the checks below fail
      if (c.expires < Date.now() || c.client !== f('client_id') || c.redirect !== f('redirect_uri') || c.challenge !== challenge) return null;
      const gid = token(8);
      const grant = { client: c.client, created: Date.now(), used: null };
      const reply = issue(id, gid, grant);
      const kept = Object.entries(a.grants).sort((x, y) => (y[1].used || y[1].created) - (x[1].used || x[1].created)).slice(0, MAX_GRANTS - 1);
      a.grants = Object.fromEntries([...kept, [gid, grant]]);
      return reply;
    });
    return out ? json(out) : bad('The code is wrong or has expired');
  }

  if (type === 'refresh_token') {
    const [id, gid, secret] = f('refresh_token').split('.');
    if (!isId(id) || !secret) return bad('Unknown refresh token');
    const out = await update('acct/' + id, (a) => {
      const grant = Object.hasOwn(a.grants, gid) ? a.grants[gid] : null;
      if (!grant || grant.client !== f('client_id')) return [SKIP, null];
      const h = hash(secret);
      if (h === grant.refresh) return issue(id, gid, grant);
      if (h !== grant.previous?.hash) return [SKIP, null];
      if (Date.now() - grant.previous.at < RETRY_MS) {
        const { previous } = grant;
        const reply = issue(id, gid, grant);
        grant.previous = previous;
        return reply;
      }
      delete a.grants[gid]; // an old token came back: someone has a copy, so end the connection
      return null;
    });
    return out ? json(out) : bad('Connect again');
  }
  return oauthError('unsupported_grant_type', 'Use authorization_code or refresh_token');
}

export default async (req) => {
  const url = new URL(req.url);
  try {
    if (req.method === 'GET' && url.pathname.startsWith('/.well-known/')) return metadata(url.origin, url.pathname);
    if (url.pathname === '/oauth/authorize' && ['GET', 'POST'].includes(req.method)) return await authorize(req, url);
    if (url.pathname === '/oauth/register' && req.method === 'POST') return await register(req);
    if (url.pathname === '/oauth/token' && req.method === 'POST') return await tokens(req);
    return oauthError('invalid_request', 'Not found', 404);
  } catch (err) {
    // A deleted online copy means the grant is gone, which Claude needs to hear as invalid_grant.
    if (err instanceof Refusal && err.status === 401) return oauthError('invalid_grant', err.message);
    console.error(err);
    return oauthError('server_error', 'Something went wrong', 500);
  }
};
