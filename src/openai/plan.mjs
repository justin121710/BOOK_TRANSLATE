import * as prompt from '../translate/prompt.js';
import { TARGET_LANGUAGES, targetLabel } from '../translate/languages.js';
import { request, review } from './adapter.mjs';
import { partition, pack } from './batch.mjs';
import { cost, estimateUpper, profiles, limit } from './prices.mjs';

export const revision = 'sol-v2-1';
export function split(jobs, queueLimit = Infinity) {
  const chunks = [];
  let current = [],
    bytes = 0,
    tokens = 0;
  for (const job of jobs) {
    const n = new TextEncoder().encode(pack([job]).jsonl).length;
    const upper = n + 8192;
    if (upper > queueLimit) throw Error('單頁超過排隊上限，請拆頁');
    if (bytes + n > 200000000 || current.length >= 50000 || tokens + upper > queueLimit) {
      chunks.push(current);
      current = [];
      bytes = 0;
      tokens = 0;
    }
    bytes += n;
    tokens += upper;
    current.push(job);
  }
  if (current.length) chunks.push(current);
  return chunks;
}

// Shared by browser preview and the server. Never accept a client-supplied API body.
export function plan(data, queueLimit) {
  const { project, target, mode, profile, pages, terms, job, version } = data;
  if (
    typeof project !== 'string' ||
    typeof job !== 'string' ||
    version !== revision ||
    !Object.hasOwn(profiles, profile) ||
    !Object.hasOwn(TARGET_LANGUAGES, target) ||
    !['single', 'batch', 'audit'].includes(mode) ||
    !/^[-\w]{1,90}$/.test(project) ||
    !/^[-\w]{1,60}$/.test(job) ||
    !Array.isArray(pages) ||
    !pages.length ||
    !Array.isArray(terms) ||
    terms.length > 120
  )
    throw Error('專案或模型設定無效');
  for (const [i, p] of pages.entries()) {
    if (
      !Number.isSafeInteger(p.number) ||
      p.number < 1 ||
      (i && pages[i - 1].number >= p.number) ||
      !Array.isArray(p.blocks) ||
      p.blocks.some(
        (b) =>
          typeof b.srcText !== 'string' || typeof b.id !== 'string' || !b.id || !Array.isArray(b.bbox),
      )
    )
      throw Error('頁面格式不符');
  }
  const batch = mode === 'batch';
  if (
    new Set(pages.flatMap((p) => p.blocks.map((b) => b.id))).size !==
    pages.reduce((sum, p) => sum + p.blocks.length, 0)
  )
    throw Error('重複區塊');
  const groups = mode === 'audit' ? pages : partition(pages, prompt.flowsInto);
  if (!groups.length) throw Error('沒有可送出的文字塊');
  const jobs = groups.map((p) => {
    const user = prompt.buildUserMessage(p.blocks, p.size, terms, {
      pageNo: p.number,
      vertical: p.vertical,
      tail: p.tail,
      carriedIds: p.carriedIds,
    });
    const body =
      mode === 'audit'
        ? review(
            p.blocks.map(({ id, srcText }) => ({ id, srcText })),
            p.blocks.map(({ id, dstText }) => ({ id, translation: dstText })),
            profile,
          )
        : request(
            prompt,
            user + (data.instruction ? '\n補充指示：' + data.instruction : ''),
            profile,
            targetLabel(target),
          );
    if (mode === 'audit') body.instructions += '\n譯文語言為' + targetLabel(target) + '。';
    return { key: job + '-' + p.number, blocks: p.blocks, body };
  });
  let input = 0,
    output = 0,
    reserve = 0,
    estimate = 0,
    count = 0;
  for (const j of jobs) {
    const t = prompt.estimateTokens(j.blocks, terms);
    t.input += Math.ceil(
      ((data.instruction || '').length + (mode === 'audit' ? j.body.input.length : 0)) * 1.2,
    );
    if (t.output > limit) throw Error('預估單頁輸出超過 4096 tokens，請拆頁');
    count += j.blocks.length;
    input += t.input;
    output += t.output;
    estimate += cost({ input_tokens: t.input, output_tokens: t.output }, j.body.model, batch);
    reserve += estimateUpper(j.body, batch);
  }
  const chunks = batch ? split(jobs, queueLimit) : jobs.map((j) => [j]);
  return {
    jobs,
    chunks,
    summary: {
      count,
      requests: jobs.length,
      files: batch ? chunks.length : 0,
      input,
      output,
      estimate,
      reserve,
      model: jobs[0].body.model,
      effort: jobs[0].body.reasoning.effort,
      mode,
      target: targetLabel(target),
    },
  };
}
