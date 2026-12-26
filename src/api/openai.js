import * as db from '../state/db.js';
import { settings } from '../state/settings.js';
import { NO_TRANSLATE } from '../translate/prompt.js';
import { load, trim } from '../translate/glossary.js';
import { markPageNumbers } from '../ocr/pagenum.js';
import { plan, revision } from '../openai/plan.mjs';
import { targetLanguage } from '../translate/languages.js';

export const isLocal = () => location.hostname === '127.0.0.1' && location.protocol === 'http:';
export const keyFor = (id) => 'sol-job:' + id;
export async function rpc(action, data, token, signal) {
  if (!isLocal() || !token) throw Error('僅限已配對的本機服務');
  const res = await fetch('/api/openai', {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    signal,
    headers: { 'content-type': 'application/json', 'x-bt-session': token },
    body: JSON.stringify({ action, data }),
  });
  if (!res.headers.get('content-type')?.includes('application/json'))
    throw Error('本機服務未啟用，僅供預覽');
  const result = await res.json();
  if (!res.ok) throw Error(result.error || '請查詢原工作');
  if (result.status !== 'purged' && (result.project !== data.project || result.job !== data.job))
    throw Error('工作不符');
  return result;
}
const stamp = (b) =>
  JSON.stringify([
    b.id,
    b.pageId,
    b.projectId,
    b.order,
    b.srcText,
    b.srcFixed,
    b.dstText,
    b.kind,
    b.skipTranslate,
    b.bbox,
    b.vertical,
    b.fontSize,
  ]);
const pageStamp = (p) =>
  JSON.stringify([p.id, p.index, p.projectId, p.procW, p.procH, p.origW, p.origH, p.vertical, p.status]);
const termStamp = (terms) =>
  JSON.stringify(
    terms.map((t) => [t.id, t.ja, t.zh, t.note, t.count]).sort((a, b) => a[0].localeCompare(b[0])),
  );

export async function snapshot(project, pages, { block, instruction = '', audit = false } = {}) {
  const glossary = await load(project.id);
  const data = {
    version: revision,
    project: project.id,
    job: crypto.randomUUID(),
    target: targetLanguage(project.targetLanguage),
    mode: audit ? 'audit' : block || pages.length === 1 ? 'single' : settings.delivery,
    profile: audit ? settings.reviewProfile : settings.translatorProfile,
    instruction,
    terms: trim(glossary).map(({ ja, zh, note }) => ({ ja, zh, note })),
    pages: [],
  };
  const originals = [],
    pageVersions = [],
    numbers = [];
  let previous;
  for (const p of pages) {
    if (p.projectId !== project.id) throw Error('頁面不屬於本專案');
    const all = (await db.getBy('blocks', 'pageId', p.id)).sort((a, b) => a.order - b.order);
    const size = { width: p.procW || p.origW || 1, height: p.procH || p.origH || 1 };
    const rows = all.filter((b) =>
      block ? b.id === block.id : audit ? b.dstText && !b.skipTranslate : true,
    );
    if (!rows.length) continue;
    if (block && stamp(rows[0]) !== stamp(block)) throw Error('文字已變更，請重新載入');
    pageVersions.push(pageStamp(p));
    originals.push(...all.map(stamp));
    const parts = rows.map(
      ({ id, kind, srcText, vertical, fontSize, bbox, skipTranslate, dstText }) => ({
        id,
        kind,
        srcText,
        vertical,
        fontSize,
        bbox,
        skipTranslate: block ? false : skipTranslate,
        dstText: block ? null : audit ? dstText : dstText == null ? null : '',
      }),
    );
    if (!block && !audit) {
      const pending = parts.filter((b) => b.dstText == null && !b.skipTranslate);
      markPageNumbers(pending, size);
      numbers.push(...pending.filter((b) => b.skipTranslate).map((b) => b.id));
    }
    const tail = previous?.index === p.index - 1 ? previous.text : '';
    previous = {
      index: p.index,
      text: all
        .filter((b) => b.kind === 'body')
        .at(-1)
        ?.srcText?.slice(-200),
    };
    data.pages.push({ number: p.index + 1, vertical: p.vertical, size, tail, blocks: parts });
  }
  return { data, originals, pageVersions, numbers, termsVersion: termStamp(glossary) };
}

const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const markers = (s) => s.match(/⟦M\d+⟧/g) || [];
const numeric = (s) =>
  s.match(/[+−-]?\d+(?:\.\d+)?|(?<![A-Za-z])(?:kN|MPa|GPa|kgf|mm|cm|N|m|kg)(?:²|³)?(?![A-Za-z])/g) || [];
const formula = (s) =>
  s.match(/[a-zA-Z_][a-zA-Z_\d]*\s*=\s*[\w²³√π+−*/().^-]+/g)?.map((x) => x.replace(/\s/g, '')) || [];
function intact(s, t, table) {
  if (!same(markers(s), markers(t)) || !same(numeric(s), numeric(t)) || !same(formula(s), formula(t)))
    return false;
  if (table || s.includes('\t')) {
    const grid = (v) =>
      v
        .split('\n')
        .map((row) => row.split('\t').map((cell) => [numeric(cell), markers(cell), formula(cell)]));
    return JSON.stringify(grid(s)) === JSON.stringify(grid(t));
  }
  return true;
}
export function inspect(snap, response) {
  const { data } = snap;
  if (
    response.job !== data.job ||
    response.project !== data.project ||
    response.status !== 'completed' ||
    response.unresolved ||
    !Number.isFinite(response.knownUSD) ||
    response.knownUSD < 0
  )
    throw Error('工作尚未完成或用量待查');
  const jobs = plan(data).jobs;
  if (response.results.length !== jobs.length) throw Error('結果筆數不符');
  const edits = [],
    terms = [],
    seen = new Map(data.terms.map((t) => [t.ja, t.zh]));
  for (const [i, j] of jobs.entries()) {
    const answer = response.results[i];
    if (answer.key !== j.key || answer.state !== 'staged') throw Error('工作順序或識別碼不符');
    if (data.mode === 'audit') {
      for (const issue of answer.issues) {
        const b = j.blocks.find((x) => x.id === issue.id);
        if (!b) throw Error('審查區塊錯誤');
        edits.push({ ...issue, source: b.srcText, translation: b.dstText, audit: true });
      }
      continue;
    }
    if (answer.result.blocks.length !== j.blocks.length) throw Error('區塊數不符');
    for (const [k, b] of j.blocks.entries()) {
      const x = answer.result.blocks[k],
        s = b.srcText,
        t = x.translation;
      if (x.id !== b.id || !intact(s, t, b.kind === 'table' || x.kind === 'table'))
        throw Error('公式、數字、單位或表格不符，請人工複核 ' + b.id);
      const conflicts = data.terms.filter((g) => s.includes(g.ja) && !t.includes(g.zh));
      edits.push({
        ...x,
        source: s,
        warning: [
          x.correctedSource ? 'OCR 修正' : '',
          NO_TRANSLATE.has(x.kind) ? '略過翻譯' : '',
          ...conflicts.map((g) => '核對 ' + g.zh),
        ]
          .filter(Boolean)
          .join('、'),
      });
    }
    for (const g of answer.result.glossary) {
      const ja = g.ja.trim(),
        zh = g.zh.trim();
      if (!ja || !zh) continue;
      if (seen.has(ja) && seen.get(ja) !== zh) throw Error('術語衝突，請人工選定譯法 ' + ja);
      if (!seen.has(ja)) terms.push({ ja, zh, note: g.note || '' });
      seen.set(ja, zh);
    }
  }
  return { edits, terms };
}

// All checks and writes run in the same read-write transaction.
export async function apply(snap, response, accepted = new Map()) {
  const { edits, terms } = inspect(snap, response),
    id = snap.data.project;
  const database = await db.open();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(['projects', 'pages', 'blocks', 'glossary', 'meta'], 'readwrite');
    const store = (n) => tx.objectStore(n);
    const project = store('projects').get(id),
      meta = store('meta').get(keyFor(id));
    const all = (n) => store(n).index('projectId').getAll(id);
    const pages = all('pages'),
      blocks = all('blocks'),
      gloss = all('glossary');
    let reason;
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(reason || tx.error || Error('儲存失敗'));
    gloss.onsuccess = () => {
      try {
        const p = project.result;
        const affected = pages.result.filter((x) => snap.pageVersions.includes(pageStamp(x)));
        const ids = new Set(affected.map((x) => x.id));
        const rows = blocks.result.filter((x) => ids.has(x.pageId));
        if (
          !p ||
          targetLanguage(p.targetLanguage) !== snap.data.target ||
          affected.length !== snap.pageVersions.length ||
          !same(rows.map(stamp), snap.originals) ||
          termStamp(gloss.result) !== snap.termsVersion ||
          meta.result?.snapshot?.data.job !== snap.data.job ||
          meta.result?.applied
        )
          throw Error('頁面、譯文、術語或工作已變更，未覆寫');
        const byId = new Map(rows.map((x) => [x.id, x]));
        for (const e of edits) {
          const b = byId.get(e.id);
          if (e.audit) {
            if (!accepted.has(e.id)) continue;
            const t = accepted.get(e.id);
            if (!t?.trim() || !intact(b.srcText, t, b.kind === 'table'))
              throw Error('審查修訂需保留數字與公式');
            b.dstText = t;
          } else {
            Object.assign(b, {
              kind: e.kind,
              dstText: e.translation,
              srcFixed: e.correctedSource || null,
              skipTranslate: NO_TRANSLATE.has(e.kind),
              error: null,
            });
          }
          store('blocks').put(b);
        }
        for (const n of snap.numbers)
          store('blocks').put(
            Object.assign(byId.get(n), { kind: 'pagenum', skipTranslate: true, dstText: '' }),
          );
        for (const page of affected)
          if (
            rows.filter((b) => b.pageId === page.id).every((b) => b.skipTranslate || b.dstText != null)
          )
            store('pages').put({ ...page, status: 'translated', error: null });
        const old = new Map(gloss.result.map((g) => [g.ja, g.zh]));
        for (const t of terms) {
          if (old.has(t.ja) && old.get(t.ja) !== t.zh) throw Error('既有術語衝突');
          if (!old.has(t.ja))
            store('glossary').add({
              ...t,
              id: db.uid('gl_'),
              projectId: id,
              count: 1,
              createdAt: Date.now(),
            });
        }
        store('projects').put({
          ...p,
          updatedAt: Date.now(),
          spend: { ...p.spend, usd: (p.spend?.usd || 0) + response.knownUSD },
        });
        store('meta').put({ ...meta.result, applied: true });
      } catch (e) {
        reason = e;
        tx.abort();
      }
    };
  });
}
