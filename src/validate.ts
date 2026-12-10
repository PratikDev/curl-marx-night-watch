// Stateless 400 checks (PS §7, §8.4). The stateful ones (UNKNOWN_SESSION, UNKNOWN_ACCOUNT, the 409s) live in night.ts.
import type { EventType } from './types.ts'

export type ValidationError = 'MISSING_FIELD' | 'INVALID_FIELD' | 'UNKNOWN_TYPE'

type Check = (v: unknown) => boolean
type Flags = { nullOk?: boolean; absentOk?: boolean }
type Spec =
  | ({ kind: 'leaf'; ok: Check } & Flags)
  | ({ kind: 'obj'; fields: Fields } & Flags)
  | ({ kind: 'list'; item: Spec } & Flags)
type Fields = Readonly<Record<string, Spec>>

const leaf = (ok: Check): Spec => ({ kind: 'leaf', ok })
const obj = (fields: Fields): Spec => ({ kind: 'obj', fields })
const list = (item: Spec): Spec => ({ kind: 'list', item })
const nullable = (s: Spec): Spec => ({ ...s, nullOk: true })
const optional = (s: Spec): Spec => ({ ...s, nullOk: true, absentOk: true })

export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function isRealDate(y: number, m: number, d: number): boolean {
  const t = new Date(Date.UTC(y, m - 1, d))
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d
}

// PS §7.2: always YYYY-MM-DDTHH:MM:SS+06:00, whole seconds. Rebuilding the date rejects 2026-02-30 and the like.
const TS = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\+06:00$/
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/

function isTimestamp(s: string): boolean {
  const m = TS.exec(s)
  if (!m) return false
  const [y, mo, d, h, mi, se] = m.slice(1).map(Number)
  return isRealDate(y, mo, d) && h <= 23 && mi <= 59 && se <= 59
}

function isDate(s: string): boolean {
  const m = DATE.exec(s)
  return m !== null && isRealDate(Number(m[1]), Number(m[2]), Number(m[3]))
}

const str = leaf((v) => typeof v === 'string')
const bool = leaf((v) => typeof v === 'boolean')
const int = (min: number) => leaf((v) => typeof v === 'number' && Number.isInteger(v) && v >= min)
const oneOf = (...values: string[]) => leaf((v) => typeof v === 'string' && values.includes(v))
const timestamp = leaf((v) => typeof v === 'string' && isTimestamp(v))
const date = leaf((v) => typeof v === 'string' && isDate(v))
// Rulesets are always well formed (RL §1.1): only check that one is there.
const ruleset = leaf(isObject)

// PS §7.5
const customer = obj({
  id: str,
  segment: oneOf('STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL'),
  age_band: oneOf('18-25', '26-35', '36-45', '46-59', '60+'),
  account_age_days: int(0),
  last_active_days: int(0),
  avg_monthly_out: int(0),
  home_geo: str,
})

const money: Fields = { customer, account_id: str, amount: int(1) }
const memo = optional(str) // PS §7.3: may be absent or null

const ENVELOPE: Fields = { session_id: str, seq: int(1), type: str, ts: timestamp, received_at: timestamp }

// PS §7.3, §7.6, §7.7
const SHAPES: Readonly<Record<EventType, Fields>> = {
  SESSION_START: {
    config: obj({
      night_start: timestamp,
      night_end: timestamp,
      hold_capacity_per_hour: int(0),
      gap_timeout_ms: int(0),
      accounts: list(obj({ account_id: str, customer_id: str, balance: int(0) })),
      rules: ruleset,
    }),
  },
  RULES_UPDATE: { rules: ruleset },
  SESSION_END: {},
  LOGIN: { customer, device_id: str, geo: str, success: bool },
  SIM_SWAP: { customer },
  DEVICE_CHANGE: { customer, old_device_id: str, new_device_id: str },
  PASSWORD_RESET: { customer, device_id: str, method: str },
  BENEFICIARY_ADD: { customer, beneficiary: obj({ account_id: str, bank: str, name: str }) },
  ANALYST_VERDICT: { ref_seq: int(1), verdict: oneOf('FRAUD', 'LEGIT') },
  TRANSFER: {
    ...money,
    rail: oneOf('NPSB', 'BEFTN', 'RTGS', 'INTERNAL'),
    device_id: str,
    geo: str,
    // first_seen: the key is required, its value may be null
    counterparty: obj({ account_id: str, bank: str, name: str, first_seen: nullable(date) }),
    memo,
  },
  MFS_CASHOUT: { ...money, agent_id: str, geo: str, memo },
  CARD_TXN: {
    ...money,
    card_id: str,
    merchant: obj({ id: str, category: str, country: str }),
    entry_mode: oneOf('ONLINE', 'POS'),
  },
  BILL_PAY: { ...money, biller_category: str },
  SALARY_CREDIT: { ...money, source: str },
  REMITTANCE_IN: { ...money, source_country: str },
}

// PS §8.4: absent or null is MISSING_FIELD; wrong type or impossible value is INVALID_FIELD.
function check(v: unknown, spec: Spec): ValidationError | null {
  if (v === undefined) return spec.absentOk ? null : 'MISSING_FIELD'
  if (v === null) return spec.nullOk ? null : 'MISSING_FIELD'
  switch (spec.kind) {
    case 'leaf':
      return spec.ok(v) ? null : 'INVALID_FIELD'
    case 'obj':
      return isObject(v) ? checkFields(v, spec.fields) : 'INVALID_FIELD'
    case 'list':
      if (!Array.isArray(v)) return 'INVALID_FIELD'
      for (const item of v) {
        const e = check(item, spec.item)
        if (e) return e
      }
      return null
  }
}

function checkFields(o: Record<string, unknown>, fields: Fields): ValidationError | null {
  for (const [key, spec] of Object.entries(fields)) {
    const e = check(Object.hasOwn(o, key) ? o[key] : undefined, spec)
    if (e) return e
  }
  return null
}

const isEventType = (t: string): t is EventType => Object.hasOwn(SHAPES, t)

/** First 400 error code of a parsed JSON object, or null when it is valid. Extra fields are ignored (PS §7.2). */
export function validate(ev: Record<string, unknown>): ValidationError | null {
  const e = checkFields(ev, ENVELOPE)
  if (e) return e
  // [GUESS] PS §7.2 says received_at is never earlier than ts, so an earlier one is an impossible value.
  // Both are the same fixed-width +06:00 format, so string order is time order.
  if (String(ev.received_at) < String(ev.ts)) return 'INVALID_FIELD'
  const type = String(ev.type)
  if (!isEventType(type)) return 'UNKNOWN_TYPE'
  return checkFields(ev, SHAPES[type])
}
