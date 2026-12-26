import { blocks, size, glossary, gold, grade } from './fixture.mjs';
import { ask, model, request } from './adapter.mjs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { readFileSync } from 'node:fs';

const str = { type: 'string' };
const list = (properties) => ({ type: 'array', items: { type: 'object', properties } });
const stub = {
  GEMINI_SYSTEM: '依區塊翻譯，保留公式佔位符。沒有修正就不要填這個欄位。',
  TOOL: {
    input_schema: {
      type: 'object',
      properties: {
        blocks: list({
          id: str,
          kind: {
            ...str,
            enum: 'body title caption note quote table figuretext header footer pagenum'.split(' '),
          },
          translation: str,
          correctedSource: str,
        }),
        glossary: list({ ja: str, zh: str, note: str }),
      },
    },
  },
  buildUserMessage: (blocks, size, glossary, ctx) => JSON.stringify({ blocks, size, glossary, ctx }),
};
export async function make(root, profile = 'sol', page = { blocks, number: 27 }) {
  const p = root ? await import(pathToFileURL(resolve(root, 'src/translate/prompt.js')).href) : stub;
  return request(
    p,
    p.buildUserMessage(page.blocks, size, glossary, {
      bookName: '橋梁工学演習',
      pageNo: page.number,
      vertical: false,
      tail: page.tail,
      carriedIds: page.carriedIds,
    }),
    profile,
  );
}
export function canned(data = gold) {
  return {
    status: 'completed',
    model,
    usage: { input_tokens: 3000, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1000 },
    output: [
      {
        type: 'message',
        status: 'completed',
        content: [{ type: 'output_text', text: JSON.stringify(data) }],
      },
    ],
  };
}
import { second, secondGold } from './fixture.mjs';
import { review, readReview } from './adapter.mjs';
import { pack, reconcile } from './batch.mjs';
import { profiles, estimateUpper } from './prices.mjs';
export async function pilot(root, profile = 'sol') {
  return [
    { key: 'ch01-p027-v1', blocks, body: await make(root, profile) },
    { key: 'ch01-p028-v1', blocks: second.blocks, body: await make(root, profile, second) },
  ];
}
export function mockRows(jobs) {
  return jobs
    .map((j, i) => ({
      custom_id: j.key,
      error: null,
      response: { status_code: 200, body: { ...canned(i ? secondGold : gold), model: j.body.model } },
    }))
    .reverse();
}
export function assess(r) {
  const [a, b] = r.results;
  const t = b.result?.blocks[0];
  return {
    ...r,
    firstPage: a.result ? grade(a.result) : null,
    secondPage: !!(
      t &&
      t.kind === 'body' &&
      /支承反力/.test(t.translation) &&
      /負/.test(t.translation) &&
      /上拔|浮起/.test(t.translation) &&
      !t.correctedSource
    ),
  };
}
async function main([mode = 'mock', arg, profile = 'sol', ...rest]) {
  if (rest.length || !['score', 'mock', 'batch', 'jsonl', 'compare'].includes(mode))
    throw Error('offline only');
  if (mode === 'score') {
    const data = JSON.parse(readFileSync(arg, 'utf8'));
    const result =
      data.result ??
      data.content?.find((c) => c.type === 'tool_use' && c.name === 'submit_page')?.input ??
      data;
    if (
      result.blocks.length !== blocks.length ||
      result.blocks.some((b, i) => b.id !== blocks[i].id || typeof b.translation !== 'string')
    )
      throw Error('blocks');
    const report = grade(result);
    console.log(JSON.stringify(report, null, 2));
    if (report.failed.length) process.exitCode = 1;
    return;
  }
  const root = arg === '-' ? undefined : arg;
  const jobs = await pilot(root, profile),
    body = jobs[0].body;
  if (mode === 'jsonl') return process.stdout.write(pack(jobs).jsonl);
  const show = (data) =>
    console.log(
      JSON.stringify({ offline: true, chargedUSD: 0, prompt: root ? 'repo' : 'stub', ...data }, null, 2),
    );
  if (mode === 'batch') {
    const report = assess(
      reconcile(
        jobs,
        mockRows(jobs)
          .map((x) => JSON.stringify(x))
          .join('\n'),
      ),
    );
    if (report.inspect.length || report.firstPage?.failed.length || !report.secondPage)
      process.exitCode = 1;
    return show({ model: body.model, reserveUSD: pack(jobs).reserve, ...report });
  }
  if (mode === 'compare') {
    const rows = [];
    for (const p of Object.keys(profiles)) {
      const b = await make(root, p);
      const a = await ask(b, blocks, async () => Response.json({ ...canned(), model: b.model }));
      const r = review(blocks, a.result);
      const audit = readReview(r, blocks, { ...canned({ issues: [] }), model: r.model });
      rows.push({
        profile: p,
        model: b.model,
        effort: b.reasoning.effort,
        standard: a.cost,
        batch: a.cost / 2,
        reviewModel: r.model,
        simulatedReviewCost: audit.cost,
      });
    }
    return show({ usage: canned().usage, rows });
  }
  const answer = await ask(body, blocks, async () => Response.json({ ...canned(), model: body.model }));
  const report = grade(answer.result);
  show({
    model: body.model,
    effort: body.reasoning.effort,
    reserveUSD: estimateUpper(body),
    ...answer,
    ...report,
  });
  if (report.failed.length) process.exitCode = 1;
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
