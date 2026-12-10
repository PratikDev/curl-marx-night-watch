import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { validate, type ValidationError } from '../src/validate.ts'

type Obj = Record<string, unknown>
const night0: { deliveries: { event: Obj }[] } = JSON.parse(
  readFileSync(new URL('../docs/Night_Watch_Night_0.json', import.meta.url), 'utf8'),
)
const n0 = (seq: number): Obj => structuredClone(night0.deliveries.find((d) => d.event.seq === seq)!.event)

const START = n0(1)
const LOGIN = n0(2)
const RULES = n0(5)
const TRANSFER = n0(6)
const { customer, account_id, session_id } = TRANSFER
const envelope = (seq: number, type: string) => ({
  session_id, seq, type, ts: '2026-12-10T23:25:00+06:00', received_at: '2026-12-10T23:25:01+06:00',
})
const CARD: Obj = {
  ...envelope(7, 'CARD_TXN'), customer, account_id, amount: 50, card_id: 'K-1',
  merchant: { id: 'M-1', category: 'GROCERY', country: 'BD' }, entry_mode: 'ONLINE',
}
const VERDICT: Obj = { ...envelope(8, 'ANALYST_VERDICT'), ref_seq: 6, verdict: 'FRAUD' }

const DELETE = Symbol('delete')
/** Copy of `ev` with one field (dotted path) replaced, or removed with DELETE. */
function withField(ev: Obj, path: string, value: unknown): Obj {
  const copy = structuredClone(ev)
  const keys = path.split('.')
  const last = keys.pop()!
  let node: Obj = copy
  for (const k of keys) node = node[k] as Obj
  if (value === DELETE) delete node[last]
  else node[last] = value
  return copy
}

test('every Night 0 event is valid', () => {
  for (const { event } of night0.deliveries) assert.equal(validate(event), null, `seq ${event.seq}`)
})

test('synthetic base events are valid', () => {
  assert.equal(validate(CARD), null)
  assert.equal(validate(VERDICT), null)
})

const cases: [name: string, ev: Obj, path: string, value: unknown, expected: ValidationError | null][] = [
  // envelope (PS §7.2)
  ['session_id absent', TRANSFER, 'session_id', DELETE, 'MISSING_FIELD'],
  ['session_id number', TRANSFER, 'session_id', 14, 'INVALID_FIELD'],
  ['seq null', TRANSFER, 'seq', null, 'MISSING_FIELD'],
  ['seq 0', TRANSFER, 'seq', 0, 'INVALID_FIELD'],
  ['seq fraction', TRANSFER, 'seq', 6.5, 'INVALID_FIELD'],
  ['seq string', TRANSFER, 'seq', '6', 'INVALID_FIELD'],
  ['type absent', TRANSFER, 'type', DELETE, 'MISSING_FIELD'],
  ['type number', TRANSFER, 'type', 3, 'INVALID_FIELD'],
  ['type unknown', TRANSFER, 'type', 'REFUND', 'UNKNOWN_TYPE'],
  ['type wrong case', TRANSFER, 'type', 'transfer', 'UNKNOWN_TYPE'],
  ['type from prototype', TRANSFER, 'type', 'toString', 'UNKNOWN_TYPE'],
  ['ts with Z offset', TRANSFER, 'ts', '2026-12-10T23:20:00Z', 'INVALID_FIELD'],
  ['ts with space', TRANSFER, 'ts', '2026-12-10 23:20:00+06:00', 'INVALID_FIELD'],
  ['ts with millis', TRANSFER, 'ts', '2026-12-10T23:20:00.000+06:00', 'INVALID_FIELD'],
  ['ts impossible day', TRANSFER, 'ts', '2026-02-30T23:20:00+06:00', 'INVALID_FIELD'],
  ['ts hour 24', TRANSFER, 'ts', '2026-12-10T24:00:00+06:00', 'INVALID_FIELD'],
  ['received_at absent', TRANSFER, 'received_at', DELETE, 'MISSING_FIELD'],
  ['received_at before ts', TRANSFER, 'received_at', '2026-12-10T23:19:59+06:00', 'INVALID_FIELD'],
  ['received_at equal to ts', TRANSFER, 'received_at', '2026-12-10T23:20:00+06:00', null],
  ['extra field ignored', TRANSFER, 'promo_code', 'X', null],

  // money fields (PS §7.4)
  ['amount absent', TRANSFER, 'amount', DELETE, 'MISSING_FIELD'],
  ['amount 0', TRANSFER, 'amount', 0, 'INVALID_FIELD'],
  ['amount negative', TRANSFER, 'amount', -5, 'INVALID_FIELD'],
  ['amount fraction', TRANSFER, 'amount', 15000.5, 'INVALID_FIELD'],
  ['amount string', TRANSFER, 'amount', '15000', 'INVALID_FIELD'],
  ['amount boolean', TRANSFER, 'amount', true, 'INVALID_FIELD'],
  ['account_id null', TRANSFER, 'account_id', null, 'MISSING_FIELD'],
  ['rail unknown', TRANSFER, 'rail', 'SWIFT', 'INVALID_FIELD'],
  ['rail lower case', TRANSFER, 'rail', 'npsb', 'INVALID_FIELD'],
  ['memo absent', TRANSFER, 'memo', DELETE, null],
  ['memo null', TRANSFER, 'memo', null, null],
  ['memo empty string', TRANSFER, 'memo', '', null],
  ['memo number', TRANSFER, 'memo', 5, 'INVALID_FIELD'],

  // counterparty (PS §7.6)
  ['counterparty absent', TRANSFER, 'counterparty', DELETE, 'MISSING_FIELD'],
  ['counterparty string', TRANSFER, 'counterparty', 'X-771', 'INVALID_FIELD'],
  ['counterparty.name absent', TRANSFER, 'counterparty.name', DELETE, 'MISSING_FIELD'],
  ['first_seen key absent', TRANSFER, 'counterparty.first_seen', DELETE, 'MISSING_FIELD'],
  ['first_seen date', TRANSFER, 'counterparty.first_seen', '2026-01-05', null],
  ['first_seen bad month', TRANSFER, 'counterparty.first_seen', '2026-13-01', 'INVALID_FIELD'],
  ['first_seen timestamp', TRANSFER, 'counterparty.first_seen', '2026-01-05T00:00:00+06:00', 'INVALID_FIELD'],

  // customer (PS §7.5)
  ['customer absent', TRANSFER, 'customer', DELETE, 'MISSING_FIELD'],
  ['customer array', TRANSFER, 'customer', [], 'INVALID_FIELD'],
  ['segment unknown', TRANSFER, 'customer.segment', 'VIP', 'INVALID_FIELD'],
  ['age_band absent', TRANSFER, 'customer.age_band', DELETE, 'MISSING_FIELD'],
  ['age_band unknown', TRANSFER, 'customer.age_band', '60-70', 'INVALID_FIELD'],
  ['avg_monthly_out 0', TRANSFER, 'customer.avg_monthly_out', 0, null],
  ['avg_monthly_out negative', TRANSFER, 'customer.avg_monthly_out', -1, 'INVALID_FIELD'],
  ['home_geo number', TRANSFER, 'customer.home_geo', 7, 'INVALID_FIELD'],

  // other types (PS §7.3)
  ['card entry_mode unknown', CARD, 'entry_mode', 'CHIP', 'INVALID_FIELD'],
  ['card merchant.country absent', CARD, 'merchant.country', DELETE, 'MISSING_FIELD'],
  ['login success string', LOGIN, 'success', 'false', 'INVALID_FIELD'],
  ['login device_id absent', LOGIN, 'device_id', DELETE, 'MISSING_FIELD'],
  ['verdict unknown', VERDICT, 'verdict', 'MAYBE', 'INVALID_FIELD'],
  ['verdict ref_seq 0', VERDICT, 'ref_seq', 0, 'INVALID_FIELD'],
  ['rules update rules null', RULES, 'rules', null, 'MISSING_FIELD'],
  ['rules update rules array', RULES, 'rules', [], 'INVALID_FIELD'],

  // session config (PS §7.7)
  ['config absent', START, 'config', DELETE, 'MISSING_FIELD'],
  ['config.rules absent', START, 'config.rules', DELETE, 'MISSING_FIELD'],
  ['config.accounts object', START, 'config.accounts', {}, 'INVALID_FIELD'],
  ['config.accounts empty', START, 'config.accounts', [], null],
  ['account balance absent', START, 'config.accounts.0.balance', DELETE, 'MISSING_FIELD'],
  ['account balance string', START, 'config.accounts.0.balance', '80000', 'INVALID_FIELD'],
  ['gap_timeout_ms string', START, 'config.gap_timeout_ms', '1500', 'INVALID_FIELD'],
  ['hold capacity 0', START, 'config.hold_capacity_per_hour', 0, null],
  ['night_end malformed', START, 'config.night_end', '2026-12-11', 'INVALID_FIELD'],
]

for (const [name, ev, path, value, expected] of cases) {
  test(name, () => assert.equal(validate(withField(ev, path, value)), expected))
}
