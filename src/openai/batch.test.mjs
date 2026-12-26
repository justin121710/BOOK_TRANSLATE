import test from 'node:test';
import assert from 'node:assert/strict';
import { pilot, mockRows, canned, assess } from './bench.mjs';
import { review, readReview } from './adapter.mjs';
import { cost, model, estimateUpper } from './prices.mjs';
import { partition, pack, reconcile, submit, retrieve, endpoint } from './batch.mjs';
import { blocks, gold } from './fixture.mjs';
globalThis.fetch = () => assert.fail('network disabled');
const jobs = await pilot(process.env.BT_REPO);
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n');
const receipt = { batch_id: 'batch_1', input_file_id: 'file_1' };
const rows = mockRows(jobs);
for (const [key, id, effort, usd] of [
  ['sol', model, 'medium', 0.016],
  ['engineering', model, 'high', 0.016],
  ['terra', 'gpt-6.1-terra', 'medium', 0.008],
  ['astra', 'gpt-6.3-astra', 'high', 0.064],
]) {
  test(key, async () => {
    const j = await pilot(undefined, key);
    assert.equal(j[0].body.model, id);
    assert.equal(j[0].body.reasoning.effort, effort);
    assert.equal(cost(canned().usage, id), usd);
    assert.equal(cost(canned().usage, id, true), usd / 2);
  });
}
test('schema + default', () => {
  assert.equal(model, 'gpt-6.2-sol');
  const p = pack(jobs);
  assert.ok(p.reserve > 0 && p.reserve <= 0.32);
  const ls = p.jsonl
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.equal(ls.length, 2);
  for (const l of ls) {
    assert.equal(l.url, '/v1/responses');
    assert.equal(l.method, 'POST');
    assert.equal(l.body.reasoning.effort, 'medium');
    assert.ok(l.body.text.format.strict);
    assert.ok(!l.body.input.includes('應檢核上拔'));
  }
});
test('limits', async () => {
  await assert.rejects(pilot(undefined, 'other'));
  assert.throws(() => estimateUpper({ ...jobs[0].body, input: '日'.repeat(20000) }));
  assert.throws(() => pack([]));
  assert.throws(() => pack(Array(50001)));
  assert.throws(() => pack([jobs[0], jobs[0]]));
  assert.throws(() => pack([jobs[0], { ...jobs[0], key: 'again' }]));
  const other = await pilot(undefined, 'terra');
  assert.throws(() => pack([jobs[0], other[1]]));
});
test('cache, write and long', () => {
  const u = {
    input_tokens: 3000,
    output_tokens: 1000,
    input_tokens_details: { cached_tokens: 1000, cache_write_tokens: 1000 },
  };
  assert.equal(cost(u), 0.0146);
  assert.equal(cost({ ...u, input_tokens: 272000, input_tokens_details: {} }), 0.554);
  assert.equal(cost({ ...u, input_tokens: 272001, input_tokens_details: {} }), 1.103004);
  assert.throws(() => cost({ ...u, input_tokens: 1500 }));
});
test('review separate', () => {
  const req = review(blocks, gold);
  assert.equal(req.model, 'gpt-6.3-astra');
  const read = (issues) => readReview(req, blocks, { ...canned({ issues }), model: req.model });
  assert.deepEqual(read([]).issues, []);
  assert.throws(() => read([{ id: 'bad', severity: 'major', evidence: 'x', suggestion: 'y' }]));
});
test('carry and manual edits', () => {
  const pages = [
    { number: 1, blocks: [blocks[0]] },
    { number: 2, blocks: blocks.slice(1, 3) },
  ];
  const g = partition(pages, () => true);
  assert.deepEqual(g[0].carriedIds, ['b1']);
  assert.deepEqual(
    g[1].blocks.map((b) => b.id),
    ['b2'],
  );
  assert.equal(pages[1].blocks.length, 2);
  const copy = structuredClone(pages);
  copy[1].blocks[0].dstText = '手改';
  assert.deepEqual(partition(copy, () => true)[0].carriedIds, []);
});
test('reversed', () => {
  const r = assess(reconcile(jobs, jsonl(rows)));
  assert.equal(r.knownUSD, 0.016);
  assert.deepEqual(r.firstPage.failed, []);
  assert.ok(r.secondPage);
  assert.deepEqual(r.inspect, []);
});
test('reject unknown and duplicate', () => {
  for (const x of [[...rows, rows[0]], [{ custom_id: 'alien' }]])
    assert.throws(() => reconcile(jobs, jsonl(x)));
  assert.throws(() => reconcile(jobs, 'bad'));
});
test('partial failure and billable incomplete', () => {
  const data = structuredClone(rows);
  data[0].response.body.status = 'incomplete';
  const r = reconcile(jobs, jsonl(data.slice(0, 1)));
  assert.equal(r.knownUSD, 0.008);
  assert.deepEqual(r.unresolved, [jobs[0].key]);
  assert.deepEqual(
    r.results.map((x) => x.state),
    ['missing', 'invalid'],
  );
});
test('multipart then batch creation', async () => {
  const log = [],
    records = [];
  const send = async (path, init) => {
    log.push(path);
    if (path === '/files') {
      assert.equal(init.body.get('purpose'), 'batch');
      assert.equal(await init.body.get('file').text(), pack(jobs).jsonl);
      return Response.json({ id: 'file_1' });
    }
    assert.equal(records.length, 1);
    assert.deepEqual(JSON.parse(init.body), {
      input_file_id: 'file_1',
      endpoint,
      completion_window: '24h',
    });
    return Response.json({ id: 'batch_1' });
  };
  await submit(jobs, send, (x) => records.push(x));
  assert.deepEqual(records.at(-1), receipt);
  assert.deepEqual(log, ['/files', '/batches']);
});
test('no second submission after timeout', async () => {
  let calls = 0;
  await assert.rejects(
    submit(
      jobs,
      async () => {
        if (++calls === 1) return Response.json({ id: 'file_1' });
        throw Error('timeout');
      },
      () => {},
    ),
  );
  assert.equal(calls, 2);
});
for (const status of ['in_progress', 'failed', 'expired', 'cancelled', 'completed']) {
  test(status, async () => {
    let calls = 0;
    const r = await retrieve(
      jobs,
      async (path, init) => {
        calls++;
        assert.equal(init.method, 'GET');
        if (path === '/batches/batch_1')
          return Response.json({
            status,
            id: 'batch_1',
            endpoint,
            input_file_id: 'file_1',
            output_file_id: 'ok',
            error_file_id: 'err',
          });
        if (path === '/files/ok/content') return new Response(jsonl([rows[0]]));
        assert.equal(path, '/files/err/content');
        return new Response(jsonl([{ custom_id: jobs[0].key, error: { code: 'batch_expired' } }]));
      },
      receipt,
    );
    if (status === 'in_progress') assert.equal(calls, 1);
    else assert.deepEqual(r.inspect, [jobs[0].key]);
  });
}
test('cross-page source tail is context, not a task', () => {
  assert.ok(jobs[1].body.input.includes(blocks[5].srcText));
  assert.ok(!jobs[1].blocks.some((b) => b.id === blocks[5].id));
});
test('receipt mismatch blocks downloads', async () => {
  let count = 0;
  await assert.rejects(
    retrieve(
      jobs,
      async () => {
        count++;
        return Response.json({ id: 'batch_2', endpoint, input_file_id: 'file_1', status: 'completed' });
      },
      receipt,
    ),
  );
  assert.equal(count, 1);
});
test('journal failure blocks batch creation', async () => {
  let count = 0;
  await assert.rejects(
    submit(
      jobs,
      async () => {
        count++;
        return Response.json({ id: 'file_1' });
      },
      () => {
        throw Error('disk');
      },
    ),
  );
  assert.equal(count, 1);
});
test('unknown models and bad IDs', async () => {
  await assert.rejects(pilot(undefined, 'constructor'));
  assert.throws(() => cost(canned().usage, 'unpriced'));
  assert.throws(() => pack([{ ...jobs[0], key: '../../bad' }]));
});
