import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { engine, companion } from './openai-service.mjs';
import { revision, plan, split } from '../src/openai/plan.mjs';
import { blocks, glossary, size, second } from '../src/openai/fixture.mjs';
import { canned, mockRows } from '../src/openai/bench.mjs';
globalThis.fetch = () => assert.fail('unexpected outbound');
const payload = {
  version: revision,
  project: 'p1',
  target: 'zh-Hant',
  mode: 'batch',
  profile: 'sol',
  job: 'book27',
  terms: glossary,
  pages: [
    { number: 27, blocks: blocks.map((b, i) => ({ ...b, kind: i === 6 ? 'pagenum' : 'body' })), size },
    { ...second, size },
  ],
};
const now = () => Date.parse('2026-12-29');
const approve = async (s) => ({
  balance: 1,
  approval: 'APPROVE ' + (s.mode === 'batch' ? 'batch' : 'single') + ' ' + s.model + ' USD 0.32',
});
function setup(t, opts = {}) {
  const home = mkdtempSync(join(tmpdir(), 'bt-engine-'));
  const calls = [];
  const send = async (path, init) => {
    calls.push(init.method + ' ' + path);
    if (path === '/files') return Response.json({ id: 'file_a' });
    if (path === '/batches') return Response.json({ id: 'batch_a', status: 'validating' });
    if (path === '/batches/batch_a/cancel') return Response.json({});
    if (path === '/batches/batch_a')
      return Response.json({
        id: 'batch_a',
        endpoint: '/v1/responses',
        input_file_id: 'file_a',
        status: 'completed',
        output_file_id: 'out',
      });
    if (path === '/files/out/content')
      return new Response(
        mockRows(plan(payload).jobs)
          .map((x) => JSON.stringify(x))
          .join('\n'),
      );
    if (init.method === 'DELETE') return Response.json({});
    if (path === '/responses') return Response.json(canned());
    throw Error(path);
  };
  const create = () => engine({ home, send, approve, now, ...opts });
  let service = create();
  t.after(() => {
    service.close();
    rmSync(home, { recursive: true, force: true });
  });
  return {
    calls,
    run: (a = 'start', d = payload) => service.run(a, d),
    restart: () => {
      service.close();
      service = create();
    },
  };
}
test('default server fails closed without pairing', async () => {
  const handler = companion(1234);
  const res = {
    writeHead(status) {
      assert.equal(status, 403);
      return this;
    },
    end() {},
  };
  await handler({ method: 'POST', headers: {} }, res);
});
test('decline before upload', async (t) => {
  const c = setup(t, { approve: async () => ({ balance: 1, approval: '' }) });
  await assert.rejects(c.run());
  assert.equal(c.calls.length, 0);
});
test('resume across restart, duplicate guard, cost, remote cleanup', async (t) => {
  const c = setup(t);
  assert.equal((await c.run()).status, 'submitted');
  c.restart();
  await assert.rejects(c.run());
  await assert.rejects(c.run('collect', { ...payload, project: 'other' }));
  await assert.rejects(c.run('start', { ...payload, job: 'other' }));
  assert.equal(c.calls.length, 2);
  const r = await c.run('collect');
  assert.equal(r.status, 'completed');
  assert.equal(r.knownUSD, 0.016);
  assert.deepEqual(await c.run('collect'), r);
  assert.equal(c.calls.length, 4);
  await c.run('purge');
  assert.deepEqual(c.calls.slice(-2), ['DELETE /files/file_a', 'DELETE /files/out']);
  await assert.rejects(c.run('collect'));
});
test('cancel once then collect completed output', async (t) => {
  const c = setup(t);
  await c.run();
  await c.run('cancel');
  await c.run('cancel');
  assert.equal(c.calls.length, 3);
  assert.equal((await c.run('collect')).status, 'completed');
});
test('immediate request', async (t) => {
  const c = setup(t);
  const r = await c.run('start', { ...payload, mode: 'single', pages: payload.pages.slice(0, 1) });
  assert.equal(r.knownUSD, 0.016);
  assert.equal(r.status, 'completed');
  assert.deepEqual(c.calls, ['POST /responses']);
});
test('only explicitly requested audit', async (t) => {
  const c = setup(t, {
    send: async (_, init) => {
      const b = JSON.parse(init.body);
      assert.equal(b.text.format.name, 'audit');
      return Response.json({ ...canned({ issues: [] }), model: b.model });
    },
  });
  const r = await c.run('start', {
    ...payload,
    mode: 'audit',
    profile: 'astra',
    pages: [{ number: 1, blocks: [{ ...blocks[0], dstText: '求簡支梁的彎矩與剪力。' }], size }],
  });
  assert.deepEqual(r.results[0].issues, []);
  assert.equal(r.knownUSD, 0.064);
});
test('incomplete single remains billed, no resend', async (t) => {
  const c = setup(t, { send: async () => Response.json({ ...canned(), status: 'incomplete' }) });
  await assert.rejects(c.run('start', { ...payload, mode: 'single', pages: payload.pages.slice(0, 1) }));
  const r = await c.run('collect');
  assert.equal(r.knownUSD, 0.016);
  assert.ok(r.unresolved);
});
test('client cannot inject transport or custom model, oversized batch denied', async (t) => {
  const c = setup(t);
  await assert.rejects(c.run('start', { ...payload, profile: 'anything' }));
  await assert.rejects(
    c.run('start', {
      ...payload,
      pages: Array.from({ length: 20 }, (_, i) => ({
        ...second,
        size,
        number: i + 1,
        blocks: [{ ...blocks[0], id: 't' + i }],
      })),
    }),
  );
  assert.equal(c.calls.length, 0);
  const { jobs } = plan({ ...payload, target: 'en', url: 'https://invalid.test' });
  assert.match(jobs[0].body.instructions, /目標語言為英文/);
  assert.equal(jobs[0].body.url, undefined);
  assert.equal(split(jobs, 20000).length, 2);
});
