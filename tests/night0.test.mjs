// Night 0 (P-03), seq 6: the TRANSFER after the R-2 RULES_UPDATE.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MISSING } from '../src/types.ts'
import { getFact } from '../src/facts.ts'
import { evaluate } from '../src/evaluate.ts'
import { n0, night0, mkState, ctxFor } from './helpers.mjs'

// History before seq 6: seq 1-5 (SESSION_START, 2 failed logins, SIM swap, RULES_UPDATE).
const state = mkState([1, 2, 3, 4, 5].map(n0))
const ctx = ctxFor(n0(6), state)

// R-1 and R-2 exactly as Rule Language §1.7 says they compile.
const R_ATO_02 = {
  id: 'R-ATO-02', priority: 10, enabled: true,
  when: { all: [
    { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
    { fact: 'counterparty.is_new', op: 'eq', value: true },
    { any: [ { fact: 'event.amount', op: 'gte', value: 50000 },
             { fact: 'f.out_count_10m', op: 'gte', value: 1 } ] } ] },
  then: { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true },
  stop: true,
}
const R_ATO_03 = {
  id: 'R-ATO-03', priority: 20, enabled: true,
  when: { all: [
    { fact: 'f.failed_logins_45m', op: 'gte', value: 2 },
    { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 } ] },
  then: { decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER', freeze: false },
  stop: false,
}
const DEFAULT = { decision: 'APPROVE', reason: 'NONE' }
const R1 = { version: 'R-1', default: DEFAULT, rules: [R_ATO_02] }
const R2 = { version: 'R-2', default: DEFAULT, rules: [R_ATO_02, R_ATO_03] }

test('seq 6 facts match the plan: 15, true, 0, 2', () => {
  assert.equal(getFact('f.mins_since_sim_swap', ctx), 15)
  assert.equal(getFact('counterparty.is_new', ctx), true)
  assert.equal(getFact('f.out_count_10m', ctx), 0)
  assert.equal(getFact('f.failed_logins_45m', ctx), 2)
})

test('seq 6 under R-2: R-ATO-03 holds, R-ATO-02 does not match', () => {
  const r = evaluate(R2, ctx)
  const expected = night0.deliveries.find(d => d.event.seq === 6).body
  assert.equal(r.decision, expected.decision)
  assert.deepEqual(r.reason_codes, expected.reason_codes)
  assert.deepEqual(r.matched_rules, expected.matched_rules)
  assert.equal(r.freeze, false)
  assert.deepEqual(r.facts, expected.facts)
  assert.deepEqual(Object.keys(r.facts), Object.keys(expected.facts))   // same order, no event.amount
})

test('seq 6 under R-1 would approve by default and still report R-1 facts', () => {
  const r = evaluate(R1, ctx)
  assert.equal(r.decision, 'APPROVE')
  assert.deepEqual(r.reason_codes, ['NONE'])
  assert.deepEqual(r.matched_rules, [])
  assert.deepEqual(r.facts, { 'f.mins_since_sim_swap': 15, 'counterparty.is_new': true, 'f.out_count_10m': 0 })
})

test('seq 6 built-in facts', () => {
  assert.equal(getFact('account.balance', ctx), 80000)
  assert.equal(getFact('txn.hour', ctx), 23)
  assert.equal(getFact('txn.geo_is_home', ctx), false)          // Dhaka vs Rajshahi
  assert.equal(getFact('txn.amount_pct_of_monthly_avg', ctx), 50)
  assert.equal(getFact('counterparty.first_seen_days', ctx), MISSING)
  assert.equal(getFact('counterparty.confirmed_fraud', ctx), false)
  assert.equal(getFact('counterparty.mins_since_beneficiary_add', ctx), MISSING)
  assert.equal(getFact('event.memo', ctx), 'invest bonus')
})

test('features see events from before the RULES_UPDATE that first reads them', () => {
  // failed_logins_45m is first read by R-2 (seq 5) but counts logins at seq 2 and 3.
  assert.equal(getFact('f.failed_logins_60m', ctx), 2)
  assert.equal(getFact('f.failed_logins_30m', ctx), 1)   // seq 2 is 40 min earlier
  assert.equal(getFact('f.mins_since_fail', ctx), 17)
})
