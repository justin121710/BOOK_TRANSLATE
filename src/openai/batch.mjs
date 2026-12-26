import { decode } from './adapter.mjs';
import { profiles, estimateUpper, cost } from './prices.mjs';
export const endpoint = '/v1/responses';
const safe = (s) => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(s);
const requireId = (s) => {
  if (!safe(s)) throw Error('invalid id');
  return s;
};
// Plan once against a frozen project snapshot. Carry ownership is exclusive.
export function partition(pages, flowsInto) {
  const seen = new Set();
  const groups = pages.map((p) => {
    const blocks = p.blocks.filter((b) => !b.skipTranslate && b.dstText == null);
    for (const b of blocks) {
      if (!b.id || seen.has(b.id)) throw Error('duplicate block');
      seen.add(b.id);
    }
    return { ...p, blocks, carriedIds: [] };
  });
  for (let i = 0; i < groups.length - 1; i++) {
    const a = groups[i],
      b = groups[i + 1],
      last = a.blocks.at(-1),
      first = b.blocks[0];
    if (b.number !== a.number + 1 || !last || !first) continue;
    if (
      last === pages[i].blocks.filter((x) => !x.skipTranslate).at(-1) &&
      first === pages[i + 1].blocks.find((x) => !x.skipTranslate) &&
      flowsInto(last, first)
    ) {
      a.blocks.push(b.blocks.shift());
      a.carriedIds.push(first.id);
    }
  }
  return groups.filter((p) => p.blocks.length);
}
export function pack(jobs) {
  if (!jobs.length || jobs.length > 50000) throw Error('count');
  const ids = new Set(),
    blocks = new Set(),
    id = jobs[0].body.model;
  if (!Object.values(profiles).some(([m]) => m === id)) throw Error('model');
  let reserve = 0;
  const lines = jobs.map((j) => {
    const key = requireId(j.key);
    if (ids.has(key) || id !== j.body.model || !j.blocks.length) throw Error('duplicate or mixed batch');
    ids.add(key);
    for (const b of j.blocks) {
      if (!b.id || blocks.has(b.id)) throw Error('duplicate block');
      blocks.add(b.id);
    }
    reserve += estimateUpper(j.body, true);
    return JSON.stringify({ custom_id: key, method: 'POST', url: endpoint, body: j.body });
  });
  const jsonl = lines.join('\n') + '\n';
  if (new TextEncoder().encode(jsonl).length > 200000000) throw Error('bytes');
  return { jsonl, reserve, model: id };
}
export function reconcile(jobs, text) {
  pack(jobs);
  const rows = new Map(),
    known = new Set(jobs.map((j) => j.key));
  for (const line of text.split(/\r?\n/).filter((s) => s.trim())) {
    const r = JSON.parse(line);
    if (!known.has(r.custom_id) || rows.has(r.custom_id)) throw Error('unknown or duplicate result');
    rows.set(r.custom_id, r);
  }
  const results = jobs.map((j) => {
    const key = j.key,
      row = rows.get(key);
    if (!row) return { key, state: 'missing' };
    const r = row.response?.body;
    let charged = null;
    try {
      if (r?.model === j.body.model) charged = cost(r.usage, r.model, true);
    } catch {}
    if (row.error || row.response?.status_code !== 200)
      return { key, state: 'error', code: row.error?.code ?? row.response?.status_code, cost: charged };
    try {
      return { key, state: 'staged', ...decode(j.body, j.blocks, r, true) };
    } catch {
      return { key, state: 'invalid', cost: charged };
    }
  });
  return {
    results,
    knownUSD: results.reduce((n, x) => n + (x.cost ?? 0), 0),
    unresolved: results.filter((x) => x.cost == null).map((x) => x.key),
    inspect: results.filter((x) => x.state !== 'staged').map((x) => x.key),
  };
}
// send(path,init) returns a Response. No default network transport or retries.
async function call(send, path, init, raw = false) {
  const r = await send(path, init);
  if (!r.ok) throw Error('HTTP ' + r.status);
  return raw ? r.text() : r.json();
}
export async function submit(jobs, send, record) {
  const { jsonl } = pack(jobs);
  const form = new FormData();
  form.set('purpose', 'batch');
  form.set('file', new Blob([jsonl], { type: 'application/jsonl' }), 'pages.jsonl');
  const file = await call(send, '/files', { method: 'POST', body: form });
  const input_file_id = requireId(file.id);
  await record({ input_file_id });
  const b = await call(send, '/batches', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ input_file_id, endpoint, completion_window: '24h' }),
  });
  const batch_id = requireId(b.id);
  await record({ batch_id, input_file_id });
  return b;
}
export async function retrieve(jobs, send, { batch_id, input_file_id }) {
  const b = await call(send, '/batches/' + requireId(batch_id), { method: 'GET' });
  if (b.id !== batch_id || b.input_file_id !== requireId(input_file_id) || b.endpoint !== endpoint)
    throw Error('batch mismatch');
  const status = b.status;
  if (['validating', 'in_progress', 'finalizing', 'cancelling'].includes(status)) return { status };
  if (!['completed', 'expired', 'cancelled', 'failed'].includes(status)) throw Error('status');
  const texts = [];
  for (const id of [b.output_file_id, b.error_file_id].filter(Boolean))
    texts.push(await call(send, '/files/' + requireId(id) + '/content', { method: 'GET' }, true));
  return {
    status,
    fileIds: [b.output_file_id, b.error_file_id].filter(Boolean),
    errors: b.errors ?? null,
    ...reconcile(jobs, texts.join('\n')),
  };
}
