import * as db from '../state/db.js';
import { settings } from '../state/settings.js';
import { askConfirm, askText, askTextarea } from '../ui/dialog.js';
import { toast } from '../ui/toast.js';
import { snapshot, apply, inspect, keyFor, isLocal, rpc } from '../api/openai.js';
import { plan } from '../openai/plan.mjs';
import { ceiling } from '../openai/prices.mjs';

function element(tag, text, cls) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
const labels = {
  completed: '處理完成',
  submitted: '已提交',
  reserved: '已預留，需對帳',
  partial: '部分失敗',
  failed: '失敗',
  cancelled: '已取消',
  expired: '逾期',
  in_progress: '處理中',
  validating: '驗證中',
  finalizing: '結算中',
  cancelling: '取消中',
};
const label = (s) => labels[s] || s;
export async function workspace(project, pages, options = {}, refresh = () => {}) {
  const key = keyFor(project.id);
  const saved = await db.get('meta', key);
  const snap = saved?.snapshot || (await snapshot(project, pages, options));
  const { data } = snap;
  const { summary: s } = plan(data);
  const dialog = element('dialog', '', 'dlg sol-preview');
  const content = element('div', '');
  const buttons = element('div', '', 'row-gap');
  dialog.append(content, buttons);
  let busy = false;
  function button(name, fn, primary = false) {
    const b = element('button', name, 'btn' + (primary ? ' btn-primary' : ''));
    buttons.append(b);
    b.onclick = async () => {
      if (busy) return;
      busy = true;
      b.disabled = true;
      try {
        await fn();
      } catch (e) {
        content.prepend(element('p', e.message, 'sol-warning'));
      } finally {
        busy = false;
        b.disabled = false;
      }
    };
  }
  const info = (t) => content.append(element('p', t, 'hint'));
  const title = element('h3', saved ? '原工作 · ' + data.job.slice(0, 8) : '翻譯預覽', 'dlg-title');
  content.append(title);
  info(s.model + ' · ' + s.effort + ' · ' + s.target);
  info(
    { batch: 'Batch · 24 小時時窗', single: '即時翻譯', audit: '獨立審查' }[s.mode] +
      ' · ' +
      data.pages.length +
      ' 頁 · ' +
      s.count +
      ' 個文字塊 · ' +
      s.requests +
      ' 筆請求',
  );
  info(
    '估算 US$' +
      s.estimate.toFixed(4) +
      '　保守預留 US$' +
      s.reserve.toFixed(4) +
      '　試驗上限 US$' +
      ceiling,
  );
  info(
    '包含原文、版面位置、銜接文字及詞彙表，審查另含譯文。無書頁影像。' +
      (s.mode === 'batch' ? '上傳的文字檔須另行刪除。' : ''),
  );
  const expand = element('details', '');
  expand.append(element('summary', '檢視將送出的文字與指示'));
  for (const j of plan(data).jobs)
    expand.append(element('pre', j.body.instructions + '\n' + j.body.input));
  content.append(expand);
  if (!saved) {
    info('目前僅預覽，尚未送出。贈額餘額未自動查證。');
    if (s.reserve > ceiling) info('超出試驗預算。請改用較小的頁碼範圍或單塊預覽。');
    if (!isLocal()) info('靜態網站未連接本機服務。');
  }
  async function action(type) {
    const start = type === 'start';
    if (
      start &&
      !(await askConfirm('準備送交本機服務？', {
        detail: '本機終端仍須本人核准後才會傳送給 OpenAI。請勿重新提交。',
        okLabel: '繼續配對',
      }))
    )
      return;
    if (
      type === 'cancel' &&
      !(await askConfirm('確認取消剩餘工作？', { detail: '已完成的請求仍可能計費。' }))
    )
      return;
    if (
      type === 'purge' &&
      !(await askConfirm('清除工作與遠端檔案？', {
        detail: '未寫入的結果將遺失。預算鎖會保留。',
        danger: true,
      }))
    )
      return;
    const token = await askText('輸入本機終端配對碼', {
      hint: '請勿輸入 API 金鑰。配對碼只用於本次操作。',
    });
    if (!token) return;
    if (!/^[a-f0-9]{36}$/.test(token)) throw Error('配對碼格式錯誤');
    if (start) {
      if (await db.get('meta', key)) throw Error('已有工作，請重新開啟');
      const database = await db.open();
      await new Promise((ok, fail) => {
        const t = database.transaction('meta', 'readwrite');
        t.objectStore('meta').add({ key, snapshot: snap });
        t.oncomplete = ok;
        t.onabort = () => fail(Error('已存在其他工作'));
      });
      buttons.replaceChildren();
      info('請核對本機終端，完成或拒絕授權。斷線後從原工作查詢。');
      button('關閉', () => dialog.close());
    }
    const r = await rpc(type, start ? data : { job: data.job, project: data.project }, token);
    if (r.status === 'purged') {
      await db.del('meta', key);
      dialog.close();
      return;
    }
    dialog.close();
    await workspace(project, pages, { ...options, response: r }, refresh);
  }
  const r = options.response;
  if (saved) {
    info(saved.applied ? '已寫入，無須重複套用。' : '保留上次工作，查詢不會重新提交。');
    if (r) {
      info(
        label(r.status) +
          ' · ' +
          r.states.map(label).join('、') +
          ' · 已知 US$' +
          r.knownUSD.toFixed(5) +
          (r.unresolved ? ' · 部分費用待查' : ''),
      );
      for (const x of r.results.filter((x) => x.state !== 'staged'))
        info(x.key + ' · ' + x.state + ' ' + (x.code || ''));
      if (r.status === 'partial') {
        const detail = element('details', '');
        detail.append(
          element('summary', '檢視已完成譯文與失敗項目（不自動寫入）'),
          element('pre', JSON.stringify(r.results, null, 2)),
        );
        content.append(detail);
      }
      if (r.status === 'completed' && !saved.applied) {
        const accepted = new Map();
        try {
          const { edits, terms } = inspect(snap, r);
          info('新增詞彙 ' + terms.map((t) => t.ja + ' → ' + t.zh).join('、'));
          for (const e of edits) {
            const card = element('details', '');
            card.open = !!(e.audit || e.warning);
            card.append(
              element('summary', e.id + ' ' + (e.warning || e.severity || '')),
              element('pre', e.source + '\n' + (e.correctedSource || '') + '\n' + e.translation),
            );
            if (e.audit) {
              const accept = element('button', '人工修訂此段', 'btn');
              card.append(element('p', e.evidence + ' · ' + e.suggestion), accept);
              accept.onclick = async () => {
                const value = await askTextarea('確認完整譯文', {
                  value: accepted.get(e.id) ?? e.translation,
                  hint: e.suggestion,
                });
                if (value !== null) {
                  accepted.set(e.id, value);
                  accept.textContent = '已選取，尚未寫入';
                }
              };
            }
            content.append(card);
          }
          button(
            '核對並寫入',
            async () => {
              if (
                !(await askConfirm('已逐項確認譯文、術語及 OCR 修正？', {
                  detail: '審查建議僅寫入已人工選取的修訂。',
                }))
              )
                return;
              await apply(snap, r, accepted);
              dialog.close();
              if (data.mode !== 'audit' && !data.instruction) {
                const all = await db.getBy('pages', 'projectId', project.id);
                if (
                  all.length &&
                  all.every((p) => p.source === 'epub' && ['translated', 'done'].includes(p.status))
                )
                  await (await import('../input/epubpage.js')).repaginate(project.id);
              }
              await refresh();
              toast('已儲存');
            },
            true,
          );
        } catch (e) {
          info(e.message + '。未寫入，可展開原始回應核對。');
          const detail = element('details', '');
          detail.append(
            element('summary', '原始結果'),
            element('pre', JSON.stringify(r.results, null, 2)),
          );
          content.append(detail);
        }
      }
    }
    if (isLocal()) {
      button('查詢原工作', () => action('collect'));
      if (data.mode === 'batch' && !saved.applied) button('取消批次', () => action('cancel'));
      if (saved.applied || r?.status === 'partial' || r?.status === 'completed')
        button('清除工作檔', () => action('purge'));
    }
    button('移除本機紀錄', async () => {
      if (
        await askConfirm('僅移除此瀏覽器的追蹤紀錄？', {
          detail: '不會取消、清除遠端檔案或解鎖預算。移除後無法從這裡接續，請先確認沒有執行中的工作。',
          danger: true,
        })
      ) {
        await db.del('meta', key);
        dialog.close();
      }
    });
  } else if (isLocal() && s.reserve <= ceiling) button('配對本機服務', () => action('start'), true);
  button('關閉', () => dialog.close());
  document.body.append(dialog);
  dialog.onclose = () => dialog.remove();
  dialog.showModal();
}
