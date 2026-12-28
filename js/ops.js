// Edits to synced data, as small per-item changes. The phone and the server (Claude) both write,
// so neither ever sends a whole day or list: it sends what changed, and changes to different
// items never overwrite each other. Used by js/store.js and netlify/lib/data.mjs.
//
// op = { set: { id: value }, del: [id], first: [id] }  (first = new list items that go on top)

/** Settings shared with Claude. The API key and scanner choices never leave the device. */
const SETTINGS = ['targets', 'weekStart', 'weightUnit'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** 'list' = [{ id, … }], 'map' = { date: value }, 'settings', or null for keys that don't sync. */
export function kindOf(key) {
  if (key === 'settings') return 'settings';
  if (['foods', 'containers', 'carryItems'].includes(key)) return 'list';
  if (key.startsWith('log.') && DATE.test(key.slice(4))) return 'list';
  if (['weights', 'weighIns', 'dayAdjust', 'dayTargets', 'weekInclude'].includes(key)) return 'map';
  return null;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function entriesOf(kind, value) {
  if (!value) return new Map();
  if (kind === 'list') return new Map(value.filter((x) => x.id).map((x) => [x.id, x]));
  return new Map(Object.entries(value).filter(([k]) => (kind === 'settings' ? SETTINGS.includes(k) : DATE.test(k))));
}

/** What changed between two versions of a key, or null. */
export function diff(key, before, after) {
  const kind = kindOf(key);
  if (!kind) return null;
  const old = entriesOf(kind, before);
  const now = entriesOf(kind, after);
  const op = { set: {}, del: [...old.keys()].filter((id) => !now.has(id)), first: [] };
  let seenOld = false;
  for (const [id, v] of now) {
    if (old.has(id)) seenOld = true;
    else if (kind === 'list' && old.size && !seenOld) op.first.push(id);
    if (!old.has(id) || !same(old.get(id), v)) op.set[id] = v;
  }
  if (!seenOld) op.first = []; // nothing was kept, so there is nothing to go on top of
  return Object.keys(op.set).length || op.del.length ? op : null;
}

/** Two changes to the same key as one; b came later. */
export function mergeOps(a, b) {
  if (!a) return b;
  const set = { ...a.set, ...b.set };
  for (const id of b.del) delete set[id];
  const del = [...new Set([...a.del, ...b.del])].filter((id) => !(id in set));
  return { set, del, first: [...b.first, ...a.first].filter((id) => id in set) };
}

/** Apply a change to a key's value and return the new value. Applying it twice does no harm. */
export function applyOp(key, value, op) {
  const kind = kindOf(key);
  const items = entriesOf(kind, value);
  for (const id of op.del) items.delete(id);
  const top = [];
  // entriesOf again: it drops anything that isn't a valid date or shared setting.
  const incoming = kind === 'list' ? Object.entries(op.set) : entriesOf(kind, op.set);
  for (const [id, v] of incoming) {
    if (!items.has(id) && op.first.includes(id)) top.push([id, v]);
    else items.set(id, v);
  }
  if (kind === 'list') {
    top.sort((a, b) => op.first.indexOf(a[0]) - op.first.indexOf(b[0]));
    return [...top.map(([, v]) => v), ...items.values()];
  }
  return Object.fromEntries(items);
}
