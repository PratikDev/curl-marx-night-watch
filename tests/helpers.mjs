// Shared test helpers. Node runs the .ts sources directly (type stripping).
import { readFileSync } from 'node:fs'
import { toEpoch } from '../src/time.ts'

export const night0 = JSON.parse(
  readFileSync(new URL('../docs/Night_Watch_Night_0.json', import.meta.url), 'utf8'),
)
export const n0 = seq => night0.deliveries.find(d => d.event.seq === seq).event

/** A night state whose history is `events` (seq order), as night.ts would hold it. */
export function mkState(events = [], extra = {}) {
  return {
    config: { night_start: '', night_end: '', hold_capacity_per_hour: 5, gap_timeout_ms: 1500, accounts: [] },
    ruleset: { version: 'T', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] },
    balances: { 'A-1': 100000, 'A-2': 100000, 'A-113': 80000 },
    frozen: [], holds: {}, holdsUsed: {}, confirmedFraud: [],
    history: events.map(ev => ({ seq: ev.seq, type: ev.type, t: toEpoch(ev.ts), ev, decision: 'ACK' })),
    responses: {}, payloads: {}, nextSeq: 1, givenUp: [],
    ...extra,
  }
}

export const ctxFor = (ev, state) => ({ ev, t: toEpoch(ev.ts), state })

// ---- synthetic events: all on 2026-12-10, time given as HH:MM:SS ----
export const CUSTOMER = {
  id: 'C-1', segment: 'SALARIED', age_band: '26-35', account_age_days: 1000,
  last_active_days: 1, avg_monthly_out: 30000, home_geo: 'Rajshahi',
}
export function ev(seq, type, time, extra = {}) {
  const ts = `2026-12-10T${time}+06:00`
  return { session_id: 'S-T', seq, type, ts, received_at: ts, customer: CUSTOMER, ...extra }
}
export const transfer = (seq, time, extra = {}) => ev(seq, 'TRANSFER', time, {
  account_id: 'A-1', amount: 1000, rail: 'NPSB', device_id: 'D-1', geo: 'Rajshahi',
  counterparty: { account_id: 'X-9', bank: 'B', name: 'N', first_seen: '2026-01-01' }, ...extra,
})
export const cashout = (seq, time, extra = {}) => ev(seq, 'MFS_CASHOUT', time, {
  account_id: 'A-1', amount: 1000, agent_id: 'AG-1', geo: 'Rajshahi', ...extra,
})
export const card = (seq, time, extra = {}) => ev(seq, 'CARD_TXN', time, {
  account_id: 'A-1', amount: 1000, card_id: 'K-1', entry_mode: 'POS',
  merchant: { id: 'M-1', category: 'GROCERY', country: 'BD' }, ...extra,
})
export const bill = (seq, time, extra = {}) => ev(seq, 'BILL_PAY', time, {
  account_id: 'A-1', amount: 1000, biller_category: 'ELECTRICITY', ...extra,
})
export const login = (seq, time, success, extra = {}) => ev(seq, 'LOGIN', time, {
  device_id: 'D-1', geo: 'Rajshahi', success, ...extra,
})

/** Shorthand rule builder for evaluator tests. */
export const rule = (id, priority, when, decision, reason, { stop = false, freeze = false, enabled = true } = {}) =>
  ({ id, priority, enabled, when, then: { decision, reason, freeze }, stop })
export const rs = (rules, def = { decision: 'APPROVE', reason: 'NONE' }) => ({ version: 'T', default: def, rules })
