import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MISSING } from '../src/types.ts'
import { leaf, test as cond, evaluate, combine, sortRules } from '../src/evaluate.ts'
import { mkState, ctxFor, transfer, login, rule, rs } from './helpers.mjs'

const T = { all: [] }               // always true
const F = { any: [] }               // never true
const L = (fact, op, value) => ({ fact, op, value })

test('missing, null and wrong types make every operator false except is_missing', () => {
  for (const v of [MISSING, null, undefined]) {
    for (const [op, val] of [['eq', 1], ['neq', 1], ['gt', 0], ['lte', 0], ['in', [1]], ['not_in', [1]],
                             ['not_in', []], ['contains_any', ['']]])
      assert.equal(leaf(v, op, val), false, `${String(v)} ${op}`)
    assert.equal(leaf(v, 'is_missing'), true)
  }
  assert.equal(leaf(0, 'is_missing'), false)
  assert.equal(leaf('', 'is_missing'), false)
  assert.equal(leaf(true, 'eq', 1), false)        // booleans are not numbers
  assert.equal(leaf(true, 'neq', 1), false)
  assert.equal(leaf('7', 'eq', 7), false)
  assert.equal(leaf('7', 'gt', 1), false)
  assert.equal(leaf(5, 'gte', '5'), false)
  assert.equal(leaf({ a: 1 }, 'eq', { a: 1 }), false)
  assert.equal(leaf({ a: 1 }, 'is_missing'), false)
})

test('not over a missing neq is true', () => {
  const read = () => MISSING
  assert.equal(cond(L('x', 'neq', 1), read), false)
  assert.equal(cond({ not: L('x', 'neq', 1) }, read), true)
})

test('comparisons and lists', () => {
  assert.equal(leaf(5, 'gt', 4), true)
  assert.equal(leaf(5, 'gt', 5), false)
  assert.equal(leaf(5, 'gte', 5), true)
  assert.equal(leaf(-5, 'lt', 0), true)
  assert.equal(leaf(5, 'lte', 5), true)
  assert.equal(leaf('NPSB', 'eq', 'NPSB'), true)
  assert.equal(leaf('npsb', 'eq', 'NPSB'), false)            // case-sensitive
  assert.equal(leaf('BD', 'neq', 'IN'), true)
  assert.equal(leaf(7, 'in', ['7', 7]), true)
  assert.equal(leaf(7, 'in', ['7']), false)
  assert.equal(leaf(7, 'not_in', ['7']), true)
  assert.equal(leaf(7, 'in', []), false)
  assert.equal(leaf(7, 'not_in', []), true)
  assert.equal(leaf(2 ** 40 + 1, 'gt', 2 ** 40), true)      // beyond 32 bits
})

test('contains_any: NFC + lower case, Bangla, empty list and empty string', () => {
  assert.equal(leaf('Urgent INVEST bonus', 'contains_any', ['invest']), true)
  assert.equal(leaf('pay now', 'contains_any', ['Invest', 'BONUS']), false)
  assert.equal(leaf('টাকা পাঠাও জরুরি', 'contains_any', ['জরুরি']), true)
  assert.equal(leaf('café', 'contains_any', ['CAFÉ']), true)   // decomposed vs composed
  assert.equal(leaf('anything', 'contains_any', []), false)
  assert.equal(leaf('anything', 'contains_any', ['']), true)
  assert.equal(leaf('', 'contains_any', ['']), true)
  assert.equal(leaf(5, 'contains_any', ['5']), false)
})

test('empty all is true, empty any is false, nesting works', () => {
  const read = () => 1
  assert.equal(cond(T, read), true)
  assert.equal(cond(F, read), false)
  assert.equal(cond({ not: F }, read), true)
  assert.equal(cond({ all: [T, { any: [F, { not: { all: [F] } }] }] }, read), true)
})

const ctx = ctxFor(transfer(2, '23:10:00', { amount: 1000 }), mkState([login(1, '23:00:00', false)]))

test('priority ascending, ties by id; disabled rules skipped with their facts', () => {
  const rules = [
    rule('R-b', 5, T, 'HOLD', 'MULE_ACTIVITY'),
    rule('R-a', 5, T, 'HOLD', 'CARD_TESTING'),
    rule('R-0', 1, L('f.out_sum_60m', 'gte', 0), 'APPROVE', 'NONE', { enabled: false }),
    rule('R-z', 0, L('f.failed_logins_20m', 'gte', 1), 'HOLD', 'ACCOUNT_TAKEOVER'),
  ]
  assert.deepEqual(sortRules(rules).map(r => r.id), ['R-z', 'R-0', 'R-a', 'R-b'])
  const r = evaluate(rs(rules), ctx)
  assert.deepEqual(r.matched_rules, ['R-z', 'R-a', 'R-b'])
  assert.deepEqual(r.reason_codes, ['ACCOUNT_TAKEOVER', 'CARD_TESTING', 'MULE_ACTIVITY'])
  assert.deepEqual(r.facts, { 'f.failed_logins_20m': 1 })     // disabled rule's fact absent
})

test('stop ends evaluation, but facts of later enabled rules are still reported', () => {
  const rules = [
    rule('R-1', 1, T, 'HOLD', 'ACCOUNT_TAKEOVER', { stop: true }),
    rule('R-2', 2, L('f.out_count_30m', 'gte', 0), 'DECLINE', 'MULE_ACTIVITY'),
  ]
  const r = evaluate(rs(rules), ctx)
  assert.deepEqual(r.matched_rules, ['R-1'])
  assert.equal(r.decision, 'HOLD')
  assert.deepEqual(r.facts, { 'f.out_count_30m': 0 })
  // a stop rule that doesn't match has no effect
  const r2 = evaluate(rs([rule('R-1', 1, F, 'HOLD', 'NONE', { stop: true }), rules[1]]), ctx)
  assert.deepEqual(r2.matched_rules, ['R-2'])
})

test('facts: no event.*, no undefined names, missing becomes null, each name once', () => {
  const when = { all: [L('event.amount', 'gte', 1), L('f.out_count_60m', 'gte', 1),
                       L('f.mins_since_sim_swap', 'lte', 5), L('txn.hour', 'eq', 23),
                       { not: L('f.mins_since_sim_swap', 'is_missing') }] }
  const r = evaluate(rs([rule('R', 1, when, 'HOLD', 'NONE')]), ctx)
  assert.deepEqual(r.facts, { 'f.mins_since_sim_swap': null, 'txn.hour': 23 })
})

test('default when nothing matches', () => {
  const r = evaluate(rs([rule('R', 1, F, 'DECLINE', 'MULE_ACTIVITY', { freeze: true })],
                        { decision: 'HOLD', reason: 'DORMANT_REACTIVATION' }), ctx)
  assert.equal(r.decision, 'HOLD')
  assert.deepEqual(r.reason_codes, ['DORMANT_REACTIVATION'])
  assert.deepEqual(r.matched_rules, [])
  assert.equal(r.freeze, false)
})

test('combine: most severe wins, its reasons in match order, freeze only on final DECLINE', () => {
  const ruleset = rs([])
  const hold = rule('H', 1, T, 'HOLD', 'ACCOUNT_TAKEOVER')
  const decl = rule('D', 2, T, 'DECLINE', 'MULE_ACTIVITY', { freeze: true })
  const decl2 = rule('D2', 3, T, 'DECLINE', 'CARD_TESTING')
  const appr = rule('A', 0, T, 'APPROVE', 'NONE')
  let c = combine([appr, hold, decl, decl2], ruleset)
  assert.equal(c.decision, 'DECLINE')
  assert.deepEqual(c.reason_codes, ['MULE_ACTIVITY', 'CARD_TESTING'])
  assert.deepEqual(c.matched_rules, ['A', 'H', 'D', 'D2'])
  assert.equal(c.freeze, true)

  c = combine([appr, hold], ruleset)
  assert.deepEqual([c.decision, c.reason_codes, c.freeze], ['HOLD', ['ACCOUNT_TAKEOVER'], false])

  c = combine([rule('X', 1, T, 'DECLINE', 'NONE'), rule('Y', 2, T, 'DECLINE', 'MULE_ACTIVITY'),
               rule('Z', 3, T, 'DECLINE', 'MULE_ACTIVITY')], ruleset)
  assert.deepEqual(c.reason_codes, ['MULE_ACTIVITY'])         // NONE dropped, no repeats
  assert.equal(c.freeze, false)

  c = combine([appr], ruleset)
  assert.deepEqual([c.decision, c.reason_codes], ['APPROVE', ['NONE']])
})
