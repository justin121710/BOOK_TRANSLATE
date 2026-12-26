import { guard, lock } from './pilot.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { make, canned } from './bench.mjs';
import { ask, cost } from './adapter.mjs';
import { blocks, gold, grade } from './fixture.mjs';
globalThis.fetch = () => assert.fail('network disabled');
const body = await make(process.env.BT_REPO);
const run = (r) =>
  ask(body, blocks, async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    assert.deepEqual(JSON.parse(init.body), body);
    return Response.json(r);
  });
test('request and reference separation', () => {
  assert.ok(body.text.format.strict && !body.store);
  assert.ok(!body.instructions.includes('submit_page'));
  for (const b of blocks) assert.ok(body.input.includes(b.srcText.split('\n')[0].split('\t')[0]));
  assert.ok(!body.input.includes('量測鋼筋混凝土梁') && !body.input.includes('鉄筋コンクリート梁'));
  function check(s) {
    if (s.type === 'object') {
      assert.equal(s.additionalProperties, false);
      assert.deepEqual(s.required, Object.keys(s.properties));
      Object.values(s.properties).forEach(check);
    }
    if (s.items) check(s.items);
  }
  check(body.text.format.schema);
});
test('mock', async () => {
  const a = await run(canned());
  assert.equal(a.cost, 0.016);
  assert.deepEqual(grade(a.result).failed, []);
  assert.ok(!('correctedSource' in a.result.blocks[0]));
});
for (const [name, edit] of Object.entries({
  terms: (b) => (b[0].translation = '簡支梁'),
  formula: (b) => (b[1].translation = b[1].translation.replace('/8', '/4')),
  placeholders: (b) => (b[2].translation = b[2].translation.replace('⟦M1⟧', '')),
  table: (b) => (b[3].translation = b[3].translation.replace('−3.0\t1.25', '1.25\t−3.0')),
  ocr: (b) => (b[4].correctedSource = null),
  noFalseFix: (b) => (b[5].correctedSource = '0.5 mm'),
  precision: (b) => (b[5].translation = '主纜與索鞍不得變更 0.5 mm'),
  layout: (b) => (b[3].kind = 'body'),
}))
  test(name, () => {
    const x = structuredClone(gold);
    edit(x.blocks);
    assert.deepEqual(grade(x).failed, [name]);
  });
for (const [name, edit] of Object.entries({
  duplicate: (b) => (b[1].id = 'b0'),
  missing: (b) => b.pop(),
  reorder: (b) => b.reverse(),
  extra: (b) => (b[0].foo = true),
  kind: (b) => (b[0].kind = 'other'),
  nullable: (b) => delete b[0].correctedSource,
  blank: (b) => (b[0].translation = ''),
  page: (b) => (b[6].translation = '27'),
}))
  test(name, async () => {
    const x = structuredClone(gold);
    edit(x.blocks);
    await assert.rejects(run(canned(x)));
  });
for (const [name, edit] of Object.entries({
  incomplete: (r) => (r.status = 'incomplete'),
  refusal: (r) => (r.output[0].content[0].type = 'refusal'),
  invalid: (r) => (r.output[0].content[0].text = '{'),
  usage: (r) => delete r.usage,
  model: (r) => (r.model = 'unknown'),
}))
  test(name, async () => {
    const r = canned();
    edit(r);
    await assert.rejects(run(r));
  });
for (const status of [401, 429, 500])
  test('no retry ' + status, async () => {
    let n = 0;
    await assert.rejects(
      ask(body, blocks, async () => {
        n++;
        return new Response('', { status });
      }),
      new RegExp(String(status)),
    );
    assert.equal(n, 1);
  });
test('abort', async () => {
  await assert.rejects(
    ask(body, blocks, () => assert.fail(), AbortSignal.abort()),
    { name: 'AbortError' },
  );
});
test('cost', () => {
  assert.equal(cost(canned().usage, body.model, true), 0.008);
  assert.equal(
    cost({ input_tokens: 3000, input_tokens_details: { cached_tokens: 1000 }, output_tokens: 1000 }),
    0.0141,
  );
  for (const n of [-1, 3001, NaN])
    assert.throws(() =>
      cost({ input_tokens: 3000, input_tokens_details: { cached_tokens: n }, output_tokens: 1000 }),
    );
});
test('authorization', () => {
  const now = Date.parse('2026-12-27');
  for (const mode of ['batch', 'single']) {
    const yes = 'APPROVE ' + mode + ' ' + body.model + ' USD 0.32';
    const check = (balance = 0.32, approval = yes, date = now, amount = 0.08) =>
      guard(balance, approval, date, mode, body.model, amount);
    check();
    for (const v of [NaN, Infinity, 0, 0.31]) assert.throws(() => check(v));
    for (const a of [NaN, 0.321, 0, -1]) assert.throws(() => check(44, yes, now, a));
    assert.throws(() => check(44, ''));
    assert.throws(() => check(44, yes, Date.parse('2027-01-04T16:00Z')));
    if (mode === 'batch') assert.throws(() => check(44, yes, Date.parse('2027-01-03T16:00Z')));
  }
});
test('persistent reservation', () => {
  const home = mkdtempSync(join(tmpdir(), 'bt-'));
  try {
    lock(home);
    assert.throws(() => lock(home), { code: 'EEXIST' });
  } finally {
    rmSync(home, { recursive: true });
  }
});
if (process.env.BT_REPO)
  test('Claude messages + submit_page (repository)', async () => {
    const { pathToFileURL } = await import('node:url');
    const load = (file) => import(pathToFileURL(join(process.env.BT_REPO, 'src', file)).href);
    globalThis.localStorage = {
      getItem: (k) => (k === 'bt.claudeKey' ? JSON.stringify('mock-only') : null),
    };
    const saved = globalThis.fetch;
    let calls = 0;
    try {
      const { messages } = await load('api/claude.js');
      const { TOOL, SYSTEM, estimateCost } = await load('translate/prompt.js');
      globalThis.fetch = async (url, init) => {
        calls++;
        assert.equal(url, 'https://api.anthropic.com/v1/messages');
        const p = JSON.parse(init.body);
        assert.equal(p.model, 'claude-opus-5');
        assert.equal(p.tool_choice.name, 'submit_page');
        assert.equal(p.messages[0].content, body.input);
        const input = structuredClone(gold);
        for (const b of input.blocks) if (b.correctedSource === null) delete b.correctedSource;
        return Response.json({
          stop_reason: 'tool_use',
          content: [{ type: 'tool_use', name: 'submit_page', input }],
          usage: { input_tokens: 3000, output_tokens: 1000 },
        });
      };
      const r = await messages(
        {
          max_tokens: 2048,
          system: SYSTEM + '\n本次目標語言：臺灣繁體中文。',
          tools: [TOOL],
          tool_choice: { type: 'tool', name: TOOL.name },
          messages: [{ role: 'user', content: body.input }],
        },
        { retries: 0 },
      );
      assert.deepEqual(grade(r.content[0].input).failed, []);
      assert.equal(calls, 1);
      assert.equal(
        estimateCost('claude-opus-5', { input: r.usage.input_tokens, output: r.usage.output_tokens }),
        0.04,
      );
    } finally {
      globalThis.fetch = saved;
      delete globalThis.localStorage;
    }
  });
