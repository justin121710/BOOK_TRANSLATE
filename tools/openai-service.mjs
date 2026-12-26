// Single-owner loopback companion. No outbound transport unless explicitly armed.
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { plan } from '../src/openai/plan.mjs';
import { guard, lock } from '../src/openai/pilot.mjs';
import { decode, readReview } from '../src/openai/adapter.mjs';
import { cost, ceiling } from '../src/openai/prices.mjs';
import { submit, retrieve } from '../src/openai/batch.mjs';

export function engine({ home, send, approve, now = Date.now, queueLimit }) {
  const dir = join(home, '.bt-sol');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dir, 'jobs.sqlite'));
  db.exec('CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, project TEXT, state TEXT)');
  const load = (id, p) =>
    JSON.parse(
      db.prepare('SELECT state FROM jobs WHERE id=? AND project=?').get(id, p)?.state || 'null',
    );
  const save = (s) =>
    db.prepare('INSERT OR REPLACE INTO jobs VALUES(?,?,?)').run(s.job, s.project, JSON.stringify(s));
  const busy = new Set();
  async function run(action, data) {
    const { project, job } = data;
    if (!job || !project || busy.has(job)) throw Error('工作編號無效或仍在處理');
    busy.add(job);
    try {
      let s = load(job, project);
      if (action === 'start') {
        if (s) throw Error('禁止重送既有工作');
        const { chunks, summary } = plan(data, queueLimit);
        if (summary.reserve > ceiling) throw Error('超出試驗預算');
        const mode = data.mode === 'batch' ? 'batch' : 'single';
        const { balance, approval } = await approve({ project, job, ...summary });
        guard(balance, approval, now(), mode, summary.model, summary.reserve);
        // Atomic exclusive reservation shared with the original v2 pilot, across restarts.
        lock(home, { project, job, ...summary });
        s = { project, job, summary, parts: [], status: 'reserved' };
        save(s);
        for (const jobs of chunks) {
          const part = { jobs, status: 'pending' };
          s.parts.push(part);
          save(s);
          if (mode === 'batch') {
            const b = await submit(jobs, send, (entry) => {
              Object.assign(part, entry);
              save(s);
            });
            part.status = b.status;
          } else {
            const j = jobs[0];
            const res = await send('/responses', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ ...j.body, service_tier: 'default' }),
            });
            const raw = await res.json();
            part.status = 'invalid';
            part.usage = raw.usage;
            if (raw.model === j.body.model && raw.usage) part.cost = cost(raw.usage, raw.model);
            save(s);
            if (!res.ok) throw Error('供應商拒絕請求');
            const answer =
              data.mode === 'audit' ? readReview(j.body, j.blocks, raw) : decode(j.body, j.blocks, raw);
            part.results = [{ key: j.key, state: 'staged', ...answer }];
            part.status = 'completed';
          }
          save(s);
        }
        s.status = mode === 'batch' ? 'submitted' : 'completed';
      } else {
        if (!s || !['collect', 'cancel', 'purge'].includes(action)) throw Error('找不到這項工作');
        if (action === 'purge') {
          if (!s.parts.length || s.parts.some((p) => !p.results)) throw Error('請先查清工作狀態');
          for (const p of s.parts) {
            for (const id of new Set([p.input_file_id, ...(p.fileIds || [])].filter(Boolean))) {
              const r = await send('/files/' + id, { method: 'DELETE' });
              if (!r.ok && r.status !== 404) throw Error('遠端檔案清除失敗');
            }
          }
          db.prepare('DELETE FROM jobs WHERE id=? AND project=?').run(job, project);
          return { status: 'purged' };
        }
        for (const p of s.parts) {
          if (!p.batch_id || p.results) continue;
          if (action === 'cancel') {
            if (p.cancelRequested) continue;
            p.cancelRequested = true;
            save(s);
            const r = await send('/batches/' + p.batch_id + '/cancel', { method: 'POST' });
            if (!r.ok) throw Error('取消狀態不明，請查詢');
            p.status = 'cancelling';
          } else {
            Object.assign(p, await retrieve(p.jobs, send, p));
          }
          save(s);
        }
        if (
          s.status === 'reserved' &&
          s.parts.length === s.summary.files &&
          s.parts.every((p) => p.batch_id)
        )
          s.status = 'submitted';
      }
      const results = s.parts.flatMap((p) => p.results || []);
      const finished = results.length === s.summary.requests;
      if (finished) s.status = results.every((x) => x.state === 'staged') ? 'completed' : 'partial';
      save(s);
      return {
        status: s.status,
        job: s.job,
        project: s.project,
        results,
        states: s.parts.map((p) => p.status),
        knownUSD: s.parts.reduce((a, p) => a + (p.knownUSD ?? p.cost ?? 0), 0),
        unresolved: !finished || results.some((x) => x.cost == null),
      };
    } finally {
      busy.delete(job);
    }
  }
  return { run, close: () => db.close() };
}

export function companion(port) {
  const token = randomBytes(18).toString('hex');
  const armed = process.argv.includes('--openai') && process.stdin.isTTY && process.stdout.isTTY;
  let service;
  if (armed) {
    console.log('僅供本機工作階段配對，請勿分享', token);
    let prompting = false;
    service = engine({
      home: homedir(),
      queueLimit: Number(process.env.BT_QUEUE_TOKENS) || 50000,
      async approve(summary) {
        if (prompting || !process.env.OPENAI_API_KEY?.trim()) throw Error('無法授權');
        prompting = true;
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        try {
          console.log('即將將文字送至 OpenAI，請核對工作與費用', summary);
          const balance = Number(await rl.question('本人已確認贈額有效、適用性及單價。可用餘額 USD？ '));
          const approval = await rl.question(
            '本人核准才輸入 APPROVE ' +
              (summary.mode === 'batch' ? 'batch' : 'single') +
              ' ' +
              summary.model +
              ' USD 0.32：',
          );
          return { balance, approval };
        } finally {
          rl.close();
          prompting = false;
        }
      },
      send(path, init) {
        if (!process.env.OPENAI_API_KEY?.trim()) throw Error('無法連線');
        return fetch('https://api.openai.com/v1' + path, {
          ...init,
          redirect: 'error',
          signal: AbortSignal.timeout(60000),
          headers: { ...init.headers, Authorization: 'Bearer ' + process.env.OPENAI_API_KEY },
        });
      },
    });
  }
  return async (req, res) => {
    const reply = (code, x) =>
      res
        .writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        .end(JSON.stringify(x));
    if (!service) return reply(403, { error: '僅預覽。未啟用本機服務。' });
    if (
      req.method !== 'POST' ||
      req.headers.host !== '127.0.0.1:' + port ||
      req.headers.origin !== 'http://127.0.0.1:' + port ||
      req.headers['x-bt-session'] !== token ||
      req.headers['content-type'] !== 'application/json'
    )
      return reply(403, { error: '配對或來源無效' });
    try {
      const parts = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 4000000) return reply(413, { error: '請分章處理' });
        parts.push(chunk);
      }
      const { action, data } = JSON.parse(Buffer.concat(parts).toString());
      reply(200, await service.run(action, data));
    } catch (e) {
      reply(409, {
        error:
          e.code === 'EEXIST'
            ? '試驗預算已鎖定，禁止重送'
            : '未授權或處理未完成，請查詢既有工作並核對帳務，勿重送。',
      });
    }
  };
}
