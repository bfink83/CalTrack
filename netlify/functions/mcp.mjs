// The Claude connector: an MCP server at /mcp (Streamable HTTP, stateless, JSON replies).
// Sign-in is in oauth.mjs and the tools are in ../lib/tools.mjs.

import { SKIP, Refusal, hash, isId, read, update } from '../lib/data.mjs';
import { Log, TOOLS, loadUsda } from '../lib/tools.mjs';

export const config = { path: '/mcp' };

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const INSTRUCTIONS = `CalTrack is the user's calorie and macro log. Dates are in the user's own time zone; get_day with no date gives today.
To log food, search_foods first and use the user's own foods when they fit. Estimate only when nothing fits, and say so.
Before changing or deleting something, get the ids from get_day. Each entry is either eaten or only planned: set eaten to match what the user said, and use update_entry to tick a planned one once they have eaten it.
After a change, tell the user what they have eaten and what is left, and mention planned food separately.
The app on the user's phone gets changes when it is open and online. Anything logged on the phone while it was offline may not be here yet.`;

/** The account id for a request's access token, or null. */
async function signedIn(req) {
  const [id, gid, secret] = (req.headers.get('authorization') || '').replace(/^Bearer /i, '').split('.');
  if (!isId(id) || !secret) return null;
  const acct = await read('acct/' + id);
  const grant = acct && Object.hasOwn(acct.grants, gid) ? acct.grants[gid] : null;
  const h = hash(secret);
  if (!grant?.access.some((t) => t.hash === h && t.expires > Date.now())) return null;
  if (Date.now() - (grant.used || 0) > 10 * 60000) {
    await update('acct/' + id, (a) => {
      if (!a.grants[gid]) return SKIP;
      a.grants[gid].used = Date.now();
    });
  }
  return id;
}

async function callTool(id, params, origin) {
  const tool = TOOLS.find((t) => t.name === params?.name);
  if (!tool) return null;
  try {
    const result = await update('data/' + id, async (data) => {
      const log = new Log(data);
      log.loadUsda = () => loadUsda(origin + '/data/usda-sr.json');
      const out = await tool.run(params.arguments || {}, log);
      return log.changed ? out : [SKIP, out];
    });
    return { content: [{ type: 'text', text: JSON.stringify(result) }] };
  } catch (err) {
    if (!(err instanceof Refusal)) console.error(err);
    return { content: [{ type: 'text', text: err instanceof Refusal ? err.message : 'CalTrack had a problem. Nothing was changed.' }], isError: true };
  }
}

async function answer(msg, id, origin) {
  const ok = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  const error = (code, message) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });
  if (msg?.jsonrpc !== '2.0' || typeof msg.method !== 'string') return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Not a JSON-RPC request' } };
  if (msg.id === undefined) return null; // a notification
  switch (msg.method) {
    case 'initialize': {
      const asked = msg.params?.protocolVersion;
      return ok({
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'caltrack', title: 'CalTrack', version: '1.0.0', icons: [{ src: origin + '/icon-180.png', mimeType: 'image/png', sizes: ['180x180'] }] },
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: TOOLS.map(({ run, ...t }) => t) });
    case 'tools/call': {
      const result = await callTool(id, msg.params, origin);
      return result ? ok(result) : error(-32602, 'No such tool');
    }
    default: return error(-32601, 'Method not found');
  }
}

export default async (req) => {
  const { origin } = new URL(req.url);
  const headers = { 'cache-control': 'no-store' };
  try {
    const id = await signedIn(req);
    if (!id) {
      return Response.json({ error: 'invalid_token' }, {
        status: 401,
        headers: { ...headers, 'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"` },
      });
    }
    if (req.method !== 'POST') return new Response(null, { status: 405, headers: { ...headers, allow: 'POST' } });
    const msg = await req.json().catch(() => null);
    const batch = Array.isArray(msg);
    const replies = [];
    for (const m of batch ? msg.slice(0, 20) : [msg]) {
      const reply = await answer(m, id, origin);
      if (reply) replies.push(reply);
    }
    if (!replies.length) return new Response(null, { status: 202, headers });
    return Response.json(batch ? replies : replies[0], { headers });
  } catch (err) {
    console.error(err);
    return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Server error' } }, { status: 500, headers });
  }
};
