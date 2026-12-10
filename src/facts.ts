// Built-in facts and f.* features (Rule Language §1.5, §1.6, §2).
// Pure functions: read the night state, never change it.

import { MISSING, MONEY_OUT, type Event, type FactCtx, type FactValue } from './types.ts'
import { dhakaDate, dhakaHour, daysBetween, minsSince } from './time.ts'

type Rec = Record<string, unknown>

function asObj(x: unknown): Rec | undefined {
  return typeof x === 'object' && x !== null && !Array.isArray(x) ? (x as Rec) : undefined
}

/** Dotted-path lookup on own properties. Absent, or stepping through a non-object
 *  (arrays included: elements cannot be addressed), gives undefined. */
export function readPath(root: unknown, path: string): unknown {
  let cur: unknown = root
  for (const part of path.split('.')) {
    const o = asObj(cur)
    if (!o || !Object.hasOwn(o, part)) return undefined
    cur = o[part]
  }
  return cur
}

const isAbsent = (v: unknown): v is null | undefined => v === undefined || v === null

// ---------------------------------------------------------------------------
// Built-in facts
// ---------------------------------------------------------------------------

type Builtin = (ctx: FactCtx) => FactValue

function transferPayee(ev: Event): Rec | undefined {
  return ev.type === 'TRANSFER' ? asObj(ev.counterparty) : undefined
}

const BUILTINS = new Map<string, Builtin>([
  ['account.balance', ({ ev, state }) => {
    if (!MONEY_OUT.has(ev.type) || typeof ev.account_id !== 'string') return MISSING
    const b = Object.hasOwn(state.balances, ev.account_id) ? state.balances[ev.account_id] : undefined
    return typeof b === 'number' ? b : MISSING
  }],
  ['txn.hour', ({ ev }) => (MONEY_OUT.has(ev.type) ? dhakaHour(ev.ts) : MISSING)],
  ['txn.geo_is_home', ({ ev }) => {
    if (!MONEY_OUT.has(ev.type) || typeof ev.geo !== 'string') return MISSING
    return ev.geo === readPath(ev, 'customer.home_geo')
  }],
  ['txn.amount_pct_of_monthly_avg', ({ ev }) => {
    const avg = readPath(ev, 'customer.avg_monthly_out')
    if (!MONEY_OUT.has(ev.type) || typeof ev.amount !== 'number' || typeof avg !== 'number') return MISSING
    return Math.floor((ev.amount * 100) / Math.max(1, avg))
  }],
  ['counterparty.is_new', ({ ev }) => {
    const cp = transferPayee(ev)
    return cp ? isAbsent(cp.first_seen) : MISSING
  }],
  ['counterparty.first_seen_days', ({ ev }) => {
    const cp = transferPayee(ev)
    if (!cp || typeof cp.first_seen !== 'string') return MISSING
    const d = daysBetween(cp.first_seen, dhakaDate(ev.ts))
    return Number.isFinite(d) ? d : MISSING
  }],
  ['counterparty.confirmed_fraud', ({ ev, state }) => {
    const cp = transferPayee(ev)
    if (!cp || isAbsent(cp.account_id)) return MISSING
    return state.confirmedFraud.includes(cp.account_id as string)
  }],
  ['counterparty.mins_since_beneficiary_add', ({ ev, t, state }) => {
    const cp = transferPayee(ev)
    const cust = readPath(ev, 'customer.id')
    if (!cp || isAbsent(cp.account_id) || isAbsent(cust)) return MISSING
    for (let i = state.history.length - 1; i >= 0; i--) {
      const h = state.history[i]
      if (h.type !== 'BENEFICIARY_ADD' || h.seq === ev.seq || h.t > t) continue
      if (readPath(h.ev, 'customer.id') === cust && readPath(h.ev, 'beneficiary.account_id') === cp.account_id) {
        return minsSince(t, h.t)
      }
    }
    return MISSING
  }],
])

// ---------------------------------------------------------------------------
// Features: every row of the keyword table as data
// ---------------------------------------------------------------------------

type Agg = 'count' | 'sum' | 'max' | 'distinct' | 'last' | 'minsSince'

interface FeatureDef {
  types: readonly string[]                 // which event types count
  key: (e: Event) => unknown               // value shared with the current event
  window?: number                          // minutes; undefined = whole night so far
  filter?: (e: Event) => boolean
  agg: Agg
  field?: (e: Event) => unknown            // for distinct / last
  inc?: boolean                            // current event also counts if it qualifies
}
// Empty result: 0 for count/sum/distinct, MISSING for max/last/minsSince.

const OUT = ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'] as const

const ACCT = (e: Event) => e.account_id
const CUST = (e: Event) => readPath(e, 'customer.id')
const CARD = (e: Event) => e.card_id
const DEV = (e: Event) => e.device_id
const PAYEE = (e: Event) => readPath(e, 'counterparty.account_id')

const failed = (e: Event) => e.success === false
const succeeded = (e: Event) => e.success === true

const FEATURES = new Map<string, FeatureDef>([
  ['f.agents_90m', { types: ['MFS_CASHOUT'], key: ACCT, window: 90, agg: 'distinct', field: e => e.agent_id, inc: true }],
  ['f.bills_20m', { types: ['BILL_PAY'], key: ACCT, window: 20, agg: 'count' }],
  ['f.card_30m', { types: ['CARD_TXN'], key: CARD, window: 30, agg: 'count' }],
  ['f.card_cnt_5m', { types: ['CARD_TXN'], key: CARD, window: 5, agg: 'count' }],
  ['f.card_count_10m', { types: ['CARD_TXN'], key: CARD, window: 10, agg: 'count' }],
  ['f.card_max_120m', { types: ['CARD_TXN'], key: CARD, window: 120, agg: 'max', inc: true }],
  ['f.card_max_30m', { types: ['CARD_TXN'], key: CARD, window: 30, agg: 'max' }],
  ['f.card_txn_15m', { types: ['CARD_TXN'], key: CARD, window: 15, agg: 'count' }],
  ['f.cash_count_60m', { types: ['MFS_CASHOUT'], key: CUST, window: 60, agg: 'count' }],
  ['f.cash_max_45m', { types: ['MFS_CASHOUT'], key: ACCT, window: 45, agg: 'max' }],
  ['f.cashouts_10m', { types: ['MFS_CASHOUT'], key: ACCT, window: 10, agg: 'count' }],
  ['f.cp_senders_30m', { types: ['TRANSFER'], key: PAYEE, window: 30, agg: 'distinct', field: ACCT, inc: true }],
  ['f.cust_amt_60m', { types: ['TRANSFER', 'LOGIN'], key: CUST, window: 60, agg: 'sum' }],
  ['f.dev_big_60m', { types: ['TRANSFER', 'MFS_CASHOUT'], key: DEV, window: 60, agg: 'count',
    filter: e => typeof e.amount === 'number' && e.amount >= 10000 }],
  ['f.dev_fail_30m', { types: ['LOGIN'], key: DEV, window: 30, agg: 'count', filter: failed }],
  ['f.dev_people_60m', { types: ['LOGIN', 'TRANSFER'], key: DEV, window: 60, agg: 'distinct', field: CUST }],
  ['f.devices_60m', { types: ['LOGIN'], key: CUST, window: 60, agg: 'distinct', field: DEV }],
  ['f.failed_25m', { types: ['LOGIN'], key: CUST, window: 25, agg: 'count', filter: failed }],
  ...[20, 30, 45, 60].map((n): [string, FeatureDef] =>
    [`f.failed_logins_${n}m`, { types: ['LOGIN'], key: CUST, window: n, agg: 'count', filter: failed }]),
  ['f.last_memo', { types: ['TRANSFER'], key: ACCT, agg: 'last', field: e => e.memo }],
  ['f.last_out_memo', { types: ['TRANSFER', 'MFS_CASHOUT'], key: ACCT, agg: 'last', field: e => e.memo }],
  ['f.last_reset_method', { types: ['PASSWORD_RESET'], key: CUST, agg: 'last', field: e => e.method }],
  ['f.mins_since_device_change', { types: ['DEVICE_CHANGE'], key: CUST, agg: 'minsSince' }],
  ['f.mins_since_fail', { types: ['LOGIN'], key: CUST, agg: 'minsSince', filter: failed }],
  ['f.mins_since_login', { types: ['LOGIN'], key: CUST, agg: 'minsSince', filter: succeeded }],
  ['f.mins_since_out', { types: OUT, key: ACCT, agg: 'minsSince' }],
  ['f.mins_since_reset', { types: ['PASSWORD_RESET'], key: CUST, agg: 'minsSince' }],
  ['f.mins_since_sim_swap', { types: ['SIM_SWAP'], key: CUST, agg: 'minsSince' }],
  ['f.new_device', { types: ['DEVICE_CHANGE'], key: CUST, agg: 'last', field: e => e.new_device_id }],
  ['f.out_cnt_60m', { types: OUT, key: ACCT, window: 60, agg: 'count' }],
  ...[10, 15, 20, 25, 30].map((n): [string, FeatureDef] =>
    [`f.out_count_${n}m`, { types: OUT, key: ACCT, window: n, agg: 'count' }]),
  ['f.out_new_sum_90m', { types: ['TRANSFER'], key: ACCT, window: 90, agg: 'sum',
    filter: e => isAbsent(readPath(e, 'counterparty.first_seen')) }],
  ['f.out_sum_30m_inc', { types: OUT, key: ACCT, window: 30, agg: 'sum', inc: true }],
  ...[15, 30, 60, 90].map((n): [string, FeatureDef] =>
    [`f.out_sum_${n}m`, { types: OUT, key: ACCT, window: n, agg: 'sum' }]),
  ['f.payers_60m', { types: ['TRANSFER'], key: PAYEE, window: 60, agg: 'distinct', field: ACCT }],
  ['f.senders_15m', { types: ['TRANSFER'], key: PAYEE, window: 15, agg: 'distinct', field: ACCT, inc: true }],
  ['f.senders_to_cp_60m', { types: ['TRANSFER'], key: PAYEE, window: 60, agg: 'distinct', field: ACCT, inc: true }],
  ['f.small_card_10m', { types: ['CARD_TXN'], key: CARD, window: 10, agg: 'count',
    filter: e => typeof e.amount === 'number' && e.amount <= 100 }],
  ['f.tr_max_60m', { types: ['TRANSFER'], key: ACCT, window: 60, agg: 'max' }],
])

interface Candidate { ev: Event; t: number }

function computeFeature(def: FeatureDef, { ev, t, state }: FactCtx): FactValue {
  // Rule Language §1.6 item 3: no key value on the current event means missing.
  const k = def.key(ev)
  if (isAbsent(k)) return MISSING

  const lo = def.window === undefined ? -Infinity : t - def.window * 60
  const cands: Candidate[] = []
  for (const h of state.history) {
    if (h.seq === ev.seq) continue                   // never count the current event from history
    if (!def.types.includes(h.type)) continue
    if (h.t < lo || h.t > t) continue                // window [t - W, t], both ends included
    if (def.key(h.ev) !== k) continue                // past events without a key never match
    if (def.filter && !def.filter(h.ev)) continue
    cands.push(h)
  }
  if (def.inc && def.types.includes(ev.type) && (!def.filter || def.filter(ev))) cands.push({ ev, t })

  switch (def.agg) {
    case 'count':
      return cands.length
    case 'sum': {
      let s = 0
      for (const c of cands) if (typeof c.ev.amount === 'number') s += c.ev.amount
      return s
    }
    case 'max': {
      let m: number | undefined
      for (const c of cands) {
        const a = c.ev.amount
        if (typeof a === 'number' && (m === undefined || a > m)) m = a
      }
      return m === undefined ? MISSING : m
    }
    case 'distinct': {
      const seen = new Set<string>()
      for (const c of cands) {
        const v = def.field!(c.ev)
        if (!isAbsent(v)) seen.add(JSON.stringify(v))   // "7" and 7 stay different
      }
      return seen.size
    }
    case 'last': {
      const latest = cands.at(-1)
      if (!latest) return MISSING
      const v = def.field!(latest.ev)                   // no fallback to an older event
      return isAbsent(v) ? MISSING : (v as FactValue)
    }
    case 'minsSince': {
      const latest = cands.at(-1)
      return latest ? minsSince(t, latest.t) : MISSING
    }
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export const BUILTIN_FACTS: readonly string[] = [...BUILTINS.keys()]
export const FEATURE_NAMES: readonly string[] = [...FEATURES.keys()]

/** True for every name the keyword table defines: built-ins, features and event.<path>. */
export function isKnownFact(name: string): boolean {
  return BUILTINS.has(name) || FEATURES.has(name) || (name.startsWith('event.') && name.length > 6)
}

/** Value of a fact for the current event. Anything the table does not define is MISSING.
 *  An event.<path> pointing at a block (e.g. event.customer) returns that object; the
 *  evaluator treats it as a type mismatch. */
export function getFact(name: string, ctx: FactCtx): FactValue {
  if (name.startsWith('event.')) {
    const v = readPath(ctx.ev, name.slice(6))
    return isAbsent(v) ? MISSING : (v as FactValue)
  }
  const b = BUILTINS.get(name)
  if (b) return b(ctx)
  const f = FEATURES.get(name)
  if (f) return computeFeature(f, ctx)
  return MISSING
}
