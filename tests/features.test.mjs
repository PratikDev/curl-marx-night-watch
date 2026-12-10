import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MISSING } from '../src/types.ts'
import { getFact, FEATURE_NAMES, BUILTIN_FACTS, isKnownFact } from '../src/facts.ts'
import { mkState, ctxFor, ev, transfer, cashout, card, bill, login, CUSTOMER } from './helpers.mjs'

const f = (name, history, current, extra) => getFact(name, ctxFor(current, mkState(history, extra)))

test('keyword table: 49 features and 8 built-ins, look-alikes resolved exactly', () => {
  assert.equal(FEATURE_NAMES.length, 49)
  assert.equal(BUILTIN_FACTS.length, 8)
  for (const n of ['f.failed_25m', 'f.out_cnt_60m', 'f.payers_60m', 'f.senders_to_cp_60m',
                   'f.card_30m', 'f.card_cnt_5m', 'f.card_count_10m', 'f.card_txn_15m'])
    assert.ok(isKnownFact(n), n)
  // Windows the table does not have read as missing, never computed.
  for (const n of ['f.out_count_60m', 'f.failed_logins_40m', 'f.out_sum_45m', 'f.failed_logins_25m', 'risk.score'])
    assert.equal(f(n, [login(1, '23:00:00', false)], transfer(2, '23:10:00')), MISSING, n)
})

test('window [t-W, t] includes an event exactly W minutes earlier', () => {
  const cur = transfer(9, '23:45:00')
  assert.equal(f('f.failed_logins_45m', [login(1, '23:00:00', false)], cur), 1)
  assert.equal(f('f.failed_logins_45m', [login(1, '22:59:59', false)], cur), 0)
  assert.equal(f('f.out_count_10m', [transfer(1, '23:35:00')], cur), 1)
  assert.equal(f('f.out_count_10m', [transfer(1, '23:34:59')], cur), 0)
})

test('minutes since are rounded down', () => {
  const swap = ev(1, 'SIM_SWAP', '23:00:00')
  assert.equal(f('f.mins_since_sim_swap', [swap], transfer(2, '23:00:59')), 0)
  assert.equal(f('f.mins_since_sim_swap', [swap], transfer(2, '23:01:59')), 1)
  assert.equal(f('f.mins_since_sim_swap', [], transfer(2, '23:01:59')), MISSING)
  // latest of several
  assert.equal(f('f.mins_since_sim_swap', [swap, ev(2, 'SIM_SWAP', '23:20:00')], transfer(3, '23:30:00')), 10)
})

test('failed vs successful logins', () => {
  const h = [login(1, '23:00:00', false), login(2, '23:05:00', true), login(3, '23:08:00', false)]
  const cur = transfer(4, '23:20:00')
  assert.equal(f('f.failed_25m', h, cur), 2)
  assert.equal(f('f.failed_logins_20m', h, cur), 2)
  assert.equal(f('f.mins_since_fail', h, cur), 12)
  assert.equal(f('f.mins_since_login', h, cur), 15)
  assert.equal(f('f.devices_60m', h, cur), 1)
})

test('current event counts only for the *_inc / including features', () => {
  const h = [transfer(1, '23:00:00', { amount: 500 })]
  const cur = transfer(2, '23:10:00', { amount: 700 })
  assert.equal(f('f.out_sum_30m', h, cur), 500)
  assert.equal(f('f.out_sum_30m_inc', h, cur), 1200)
  assert.equal(f('f.out_count_15m', h, cur), 1)
})

test('payers_60m excludes the current transfer, senders_to_cp_60m includes it', () => {
  const h = [transfer(1, '23:00:00', { account_id: 'A-2', customer: { ...CUSTOMER, id: 'C-2' } })]
  const cur = transfer(2, '23:10:00')                  // A-1 to the same payee X-9
  assert.equal(f('f.payers_60m', h, cur), 1)
  assert.equal(f('f.senders_to_cp_60m', h, cur), 2)
  assert.equal(f('f.cp_senders_30m', h, cur), 2)
  assert.equal(f('f.senders_15m', h, cur), 2)
  assert.equal(f('f.senders_15m', [], cur), 1)          // only the current one
})

test('distinct counts keep types apart and skip missing values', () => {
  const h = [cashout(1, '23:00:00', { agent_id: '7' }), cashout(2, '23:01:00', { agent_id: 7 }),
             cashout(3, '23:02:00', { agent_id: '7' }), cashout(4, '23:03:00', { agent_id: null })]
  assert.equal(f('f.agents_90m', h, cashout(5, '23:10:00', { agent_id: 'AG-9' })), 3)
  assert.equal(f('f.agents_90m', h, transfer(5, '23:10:00')), 2)   // transfer doesn't qualify itself
})

test('key missing on the current event makes the feature missing', () => {
  const h = [card(1, '23:00:00'), transfer(2, '23:01:00')]
  // card features on a transfer, device features on card/bill/cash-out, payee features off transfers
  assert.equal(f('f.card_30m', h, transfer(3, '23:05:00')), MISSING)
  assert.equal(f('f.card_max_120m', h, transfer(3, '23:05:00')), MISSING)
  assert.equal(f('f.dev_big_60m', h, cashout(3, '23:05:00')), MISSING)
  assert.equal(f('f.dev_people_60m', h, bill(3, '23:05:00')), MISSING)
  assert.equal(f('f.payers_60m', h, card(3, '23:05:00')), MISSING)
  // customer-keyed features are computed on every money-out event
  assert.equal(f('f.cash_count_60m', h, card(3, '23:05:00')), 0)
  assert.equal(f('f.devices_60m', h, bill(3, '23:05:00')), 0)
})

test('other keys never count', () => {
  const other = { ...CUSTOMER, id: 'C-2' }
  const h = [login(1, '23:00:00', false, { customer: other }), transfer(2, '23:01:00', { account_id: 'A-2' }),
             card(3, '23:02:00', { card_id: 'K-2', account_id: 'A-2' })]
  assert.equal(f('f.failed_logins_60m', h, transfer(4, '23:05:00')), 0)
  assert.equal(f('f.out_count_30m', h, transfer(4, '23:05:00')), 0)
  assert.equal(f('f.card_count_10m', h, card(4, '23:05:00')), 0)
})

test('max: missing when empty; card_max_120m includes the current card payment', () => {
  const h = [card(1, '23:00:00', { amount: 300 }), card(2, '23:01:00', { amount: 900 })]
  assert.equal(f('f.card_max_30m', h, card(3, '23:05:00', { amount: 5000 })), 900)
  assert.equal(f('f.card_max_120m', h, card(3, '23:05:00', { amount: 5000 })), 5000)
  assert.equal(f('f.card_max_30m', [], card(3, '23:05:00')), MISSING)
  assert.equal(f('f.card_max_120m', [], card(3, '23:05:00', { amount: 42 })), 42)
  assert.equal(f('f.tr_max_60m', [], transfer(3, '23:05:00')), MISSING)
  assert.equal(f('f.cash_max_45m', [cashout(1, '23:00:00', { amount: 77 })], cashout(2, '23:05:00')), 77)
})

test('filters: dev_big_60m >= 10000, small_card_10m <= 100, out_new_sum_90m new payees only', () => {
  const big = [transfer(1, '23:00:00', { amount: 10000 }), transfer(2, '23:01:00', { amount: 9999 })]
  assert.equal(f('f.dev_big_60m', big, transfer(3, '23:05:00')), 1)
  const small = [card(1, '23:00:00', { amount: 100 }), card(2, '23:01:00', { amount: 101 })]
  assert.equal(f('f.small_card_10m', small, card(3, '23:05:00')), 1)
  const cp = first_seen => ({ account_id: 'X-1', bank: 'B', name: 'N', first_seen })
  const news = [transfer(1, '23:00:00', { amount: 100, counterparty: cp(null) }),
                transfer(2, '23:01:00', { amount: 200, counterparty: cp('2026-01-01') })]
  assert.equal(f('f.out_new_sum_90m', news, transfer(3, '23:05:00')), 100)
  assert.equal(f('f.dev_fail_30m', [login(1, '23:00:00', false), login(2, '23:01:00', true)], transfer(3, '23:05:00')), 1)
})

test('cust_amt_60m sums transfers; logins have no amount and are skipped', () => {
  const h = [transfer(1, '23:00:00', { amount: 400 }), login(2, '23:01:00', true), cashout(3, '23:02:00')]
  assert.equal(f('f.cust_amt_60m', h, card(4, '23:05:00')), 400)
})

test('outgoing payments are all four kinds; bills and cash-outs have their own counters', () => {
  const h = [transfer(1, '23:00:00'), cashout(2, '23:01:00'), card(3, '23:02:00'), bill(4, '23:03:00'),
             ev(5, 'SALARY_CREDIT', '23:04:00', { account_id: 'A-1', amount: 1, source: 'X' })]
  const cur = transfer(6, '23:05:00')
  assert.equal(f('f.out_count_10m', h, cur), 4)
  assert.equal(f('f.out_cnt_60m', h, cur), 4)
  assert.equal(f('f.out_sum_15m', h, cur), 4000)
  assert.equal(f('f.bills_20m', h, cur), 1)
  assert.equal(f('f.cashouts_10m', h, cur), 1)
  assert.equal(f('f.mins_since_out', h, cur), 2)
})

test('last_*: latest event only, no fallback; empty string is present', () => {
  const t1 = transfer(1, '23:00:00', { memo: 'old' })
  const t2 = transfer(2, '23:01:00')                         // no memo
  assert.equal(f('f.last_memo', [t1, t2], transfer(3, '23:05:00')), MISSING)
  assert.equal(f('f.last_memo', [t1], transfer(3, '23:05:00')), 'old')
  assert.equal(f('f.last_memo', [transfer(1, '23:00:00', { memo: '' })], transfer(3, '23:05:00')), '')
  assert.equal(f('f.last_out_memo', [t1, cashout(2, '23:01:00', { memo: 'cash' })], transfer(3, '23:05:00')), 'cash')
  assert.equal(f('f.last_memo', [t1, cashout(2, '23:01:00', { memo: 'cash' })], transfer(3, '23:05:00')), 'old')
  const resets = [ev(1, 'PASSWORD_RESET', '23:00:00', { device_id: 'D', method: 'SMS_OTP' }),
                  ev(2, 'PASSWORD_RESET', '23:02:00', { device_id: 'D', method: 'CALL_CENTER' })]
  assert.equal(f('f.last_reset_method', resets, transfer(3, '23:05:00')), 'CALL_CENTER')
  assert.equal(f('f.mins_since_reset', resets, transfer(3, '23:05:00')), 3)
  const dc = ev(1, 'DEVICE_CHANGE', '23:00:00', { old_device_id: 'D-1', new_device_id: 'D-2' })
  assert.equal(f('f.new_device', [dc], transfer(2, '23:05:00')), 'D-2')
  assert.equal(f('f.mins_since_device_change', [dc], transfer(2, '23:05:00')), 5)
})

test('counterparty built-ins', () => {
  const benef = ev(1, 'BENEFICIARY_ADD', '23:00:00', { beneficiary: { account_id: 'X-9', bank: 'B', name: 'N' } })
  const other = ev(2, 'BENEFICIARY_ADD', '23:02:00', { beneficiary: { account_id: 'X-8', bank: 'B', name: 'N' } })
  const cur = transfer(3, '23:07:30', { counterparty: { account_id: 'X-9', bank: 'B', name: 'N', first_seen: '2026-12-01' } })
  assert.equal(f('counterparty.mins_since_beneficiary_add', [benef, other], cur), 7)
  assert.equal(f('counterparty.mins_since_beneficiary_add', [other], cur), MISSING)
  assert.equal(f('counterparty.first_seen_days', [], cur), 9)
  assert.equal(f('counterparty.is_new', [], cur), false)
  assert.equal(f('counterparty.confirmed_fraud', [], cur, { confirmedFraud: ['X-9'] }), true)
  for (const n of ['counterparty.is_new', 'counterparty.first_seen_days', 'counterparty.confirmed_fraud'])
    assert.equal(f(n, [], card(3, '23:05:00')), MISSING, n)
})

test('txn built-ins: geo missing on card and bill payments', () => {
  assert.equal(f('txn.geo_is_home', [], card(1, '23:00:00')), MISSING)
  assert.equal(f('txn.geo_is_home', [], bill(1, '23:00:00')), MISSING)
  assert.equal(f('txn.geo_is_home', [], cashout(1, '23:00:00')), true)
  assert.equal(f('txn.hour', [], card(1, '00:30:00')), 0)
  const zeroAvg = { ...CUSTOMER, avg_monthly_out: 0 }
  assert.equal(f('txn.amount_pct_of_monthly_avg', [], card(1, '23:00:00', { amount: 7, customer: zeroAvg })), 700)
  assert.equal(f('account.balance', [], card(1, '23:00:00')), 100000)
})

test('event.<path>: absent or null is missing, "" is present, no prototype lookups', () => {
  const cur = transfer(1, '23:00:00', { memo: '' })
  assert.equal(f('event.memo', [], cur), '')
  assert.equal(f('event.merchant.category', [], cur), MISSING)
  assert.equal(f('event.counterparty.first_seen', [], transfer(1, '23:00:00', {
    counterparty: { account_id: 'X', bank: 'B', name: 'N', first_seen: null } })), MISSING)
  assert.equal(f('event.customer.segment', [], cur), 'SALARIED')
  assert.equal(f('event.constructor', [], cur), MISSING)
  assert.equal(f('constructor', [], cur), MISSING)
})

test('the current event is never counted from history even if already appended', () => {
  const cur = transfer(5, '23:10:00')
  assert.equal(f('f.out_count_10m', [cur], cur), 0)
})
