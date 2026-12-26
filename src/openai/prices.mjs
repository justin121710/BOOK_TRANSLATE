// 2026-12-26 Standard short context, USD per 1M tokens.
// Batch is half. No priority tier, tools or extended cache lifetime.
export const model = 'gpt-6.2-sol';
export const profiles = Object.freeze({
  sol: [model, 'medium'],
  engineering: [model, 'high'],
  terra: ['gpt-6.1-terra', 'medium'],
  astra: ['gpt-6.3-astra', 'high'],
});
export const limit = 4096;
export const ceiling = 0.32;
export function cost(u, id = model, batch = false) {
  const { input_tokens: i, output_tokens: o } = u;
  const { cached_tokens: c = 0, cache_write_tokens: w = 0 } = u.input_tokens_details ?? {};
  const rate = new Map([
    [model, 2],
    ['gpt-6.1-terra', 1],
    ['gpt-6.3-astra', 8],
  ]).get(id);
  if (
    !rate ||
    typeof batch !== 'boolean' ||
    ![i, o, c, w].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    !i ||
    !o ||
    i > 922000 ||
    o > limit ||
    c + w > i
  )
    throw Error('usage/model');
  const long = i > 272000;
  return (
    (((i - c - w + c * 0.05 + w * 1.25) * (long ? 2 : 1) + o * (long ? 7.5 : 5)) * rate) /
    (batch ? 2e6 : 1e6)
  );
}
// Conservative local planning assumption for short, text-only pilot. Not a provider billing ceiling.
export function estimateUpper(body, batch = false) {
  const n = new TextEncoder().encode(JSON.stringify(body)).length + 8192;
  if (n > 50000 || body.max_output_tokens !== limit) throw Error('pilot size');
  return cost(
    { input_tokens: n, output_tokens: limit, input_tokens_details: { cache_write_tokens: n } },
    body.model,
    batch,
  );
}
