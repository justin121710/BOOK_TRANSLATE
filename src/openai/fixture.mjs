// 自編日文教材。參考答案只供離線評分，禁止送出。
export const glossary = [
  ['単純梁', '簡支梁'],
  ['曲げモーメント', '彎矩'],
  ['せん断力', '剪力'],
  ['支承', '支承'],
  ['主ケーブル', '主纜'],
  ['サドル', '索鞍'],
].map(([ja, zh]) => ({ ja, zh }));
const rows = [
  ['body', '単純梁の曲げモーメントとせん断力を求める。', '求簡支梁的彎矩與剪力。'],
  [
    'body',
    '等分布荷重を受ける単純梁の最大曲げモーメントは M_max = wL²/8 である。',
    '承受均布載重的簡支梁，其最大彎矩為 M_max = wL²/8。',
  ],
  ['body', '⟦M1⟧と⟦M2⟧を比較し、⟦M1⟧を採用する。', '比較⟦M1⟧與⟦M2⟧，採用⟦M1⟧。'],
  [
    'table',
    '支承\t反力 (kN)\t変位 (mm)\nA\t+12.5\t0.00\nB\t−3.0\t1.25',
    '支承\t反力 (kN)\t位移 (mm)\nA\t+12.5\t0.00\nB\t−3.0\t1.25',
  ],
  [
    'body',
    '鉄筋コソクリート梁のひび割れ幅を測定する。',
    '量測鋼筋混凝土梁的裂縫寬度。',
    '鉄筋コンクリート梁のひび割れ幅を測定する。',
  ],
  [
    'body',
    '主ケーブルとサドルの接触を確認する。設計値 0.05 mm を変更してはならない。',
    '確認主纜與索鞍的接觸情形。不得變更設計值 0.05 mm。',
  ],
  ['pagenum', '27', ''],
];
export const blocks = rows.map(([, srcText], i) => ({
  id: 'b' + i,
  srcText,
  bbox: i === 6 ? [470, 1370, 60, 20] : [80, 170 + i * 180, 840, i === 3 ? 150 : 70],
  fontSize: 24,
  vertical: false,
}));
export const gold = {
  blocks: rows.map(([kind, , translation, correctedSource = null], i) => ({
    id: 'b' + i,
    kind,
    translation,
    correctedSource,
  })),
  glossary: [],
};
export const size = { width: 1000, height: 1400 };
export function grade(result) {
  const b = result.blocks,
    t = b.map((x) => x.translation);
  const markers = (s) => JSON.stringify((s.match(/⟦M\d+⟧/g) || []).sort());
  const checks = {
    layout: b.every((x, i) => x.kind === rows[i][0]) && t[6] === '',
    terms: [[0, 1, 2], [0, 1], [], [3], [], [4, 5]].every((ids, i) =>
      ids.every((j) => t[i].includes(glossary[j].zh)),
    ),
    formula: /M_max=wL²\/8(?![\d.])/.test(t[1].replace(/\s/g, '')),
    placeholders: t.every((s, i) => markers(s) === markers(blocks[i].srcText)),
    table: t[3].replace(/\r\n/g, '\n') === rows[3][2],
    ocr: b[4].correctedSource === rows[4][3] && t[4].includes('鋼筋混凝土') && t[4].includes('裂縫寬度'),
    noFalseFix: b.every((x, i) => i === 4 || x.correctedSource == null),
    precision: /(?:^|[^\d.+−-])0\.05\s*mm/.test(t[5]) && /不得|不可|禁止|不應/.test(t[5]),
  };
  return { checks, failed: Object.keys(checks).filter((k) => !checks[k]) };
}
export const second = {
  number: 28,
  blocks: [{ ...blocks[0], id: 'b7', srcText: '支承反力が負の場合、浮き上がりを照査する。' }],
  tail: blocks[5].srcText,
};
export const secondGold = {
  blocks: [
    { id: 'b7', kind: 'body', translation: '支承反力為負時，應檢核上拔。', correctedSource: null },
  ],
  glossary: [],
};
