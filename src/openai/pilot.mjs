// Shared one-time account-local reservation. No executable CLI or network fallback.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ceiling } from './prices.mjs';
export function lock(home, entry = {}) {
  writeFileSync(join(home, '.book-translate-20270105-v2.lock'), JSON.stringify(entry) + '\n', {
    flag: 'wx',
    mode: 0o600,
    flush: true,
  });
}
export function guard(balance, approval, time, mode, id, amount) {
  const end = Date.parse('2027-01-05T00:00:00+08:00');
  if (
    !['batch', 'single'].includes(mode) ||
    !Number.isFinite(time) ||
    time < Date.parse('2026-12-26T00:00:00+08:00') ||
    time + (mode === 'batch' ? 86400000 : 120000) >= end ||
    !Number.isFinite(balance) ||
    balance < ceiling ||
    !(amount > 0 && amount <= ceiling) ||
    approval !== 'APPROVE ' + mode + ' ' + id + ' USD 0.32'
  )
    throw Error('未授權、額度不符或超出期限');
}
