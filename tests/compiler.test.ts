// @ts-nocheck  (test script run by node directly; the repo has no @types/node)
// Run: node tests/compiler.test.ts   (or: npm test)
// Paraphrase tests for the rule compiler. Each case: rule text -> expected compiled body.
import { compileTextSync, compileRuleset } from '../src/compiler.ts'
import { readFileSync } from 'node:fs'

const L = (fact: string, op: string, value?: unknown) => (op === 'is_missing' ? { fact, op } : { fact, op, value })
const all = (...c: unknown[]) => ({ all: c })
const any = (...c: unknown[]) => ({ any: c })
const not = (c: unknown) => ({ not: c })
const then = (decision: string, reason: string, freeze = false) => ({ decision, reason, freeze })

const ATO02 = {
  when: all(L('f.mins_since_sim_swap', 'lte', 60), L('counterparty.is_new', 'eq', true),
    any(L('event.amount', 'gte', 50000), L('f.out_count_10m', 'gte', 1))),
  then: then('DECLINE', 'ACCOUNT_TAKEOVER', true), stop: true,
}
const ATO03 = {
  when: all(L('f.failed_logins_45m', 'gte', 2), L('f.mins_since_sim_swap', 'lte', 60)),
  then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: false,
}

const cases: [string, string, unknown][] = [
  // ---- Night 0 (RL §1.7 gives the exact answers)
  ['N0 R-1 ATO-02', "If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they have never paid before, and on top of both of those either the amount is 50000 Taka or more or the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, then decline it as an account takeover, freeze the account, and don't check any further rules.", ATO02],
  ['N0 R-2 ATO-02', "Decline it as an account takeover and freeze the account when three things come together: the customer's latest SIM swap was 60 minutes ago or less, it's a transfer to a payee this customer has never paid before, and either the amount is at least 50000 Taka or this account already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before this one. Once that matches, don't check any further rules.", ATO02],
  ['N0 R-2 ATO-03', "If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.", ATO03],

  // ---- paraphrases of ATO-03
  ['ATO-03 outcome first', "Hold it for the analysts as an account takeover and keep checking the rest when both the customer has failed to log in 2 or more times in the 45 minutes before this event and their SIM was swapped 60 minutes ago or less.", ATO03],
  ['ATO-03 list', "Hold it as an account takeover if all of these are true: the number of failed logins by the customer in the 45 minutes before this event is at least 2, and the minutes since the customer's latest SIM swap are 60 or less. Keep checking the rest.", ATO03],

  // ---- operators
  ['lt / gt', "If the amount is more than 20000 and the customer's account was opened less than 30 days ago, decline it as mule activity and keep checking the rest.",
    { when: all(L('event.amount', 'gt', 20000), L('event.customer.account_age_days', 'lt', 30)), then: then('DECLINE', 'MULE_ACTIVITY'), stop: false }],
  ['no more than', "Approve it with no fraud reason and don't check any further rules if the amount is no more than 500.",
    { when: L('event.amount', 'lte', 500), then: then('APPROVE', 'NONE'), stop: true }],
  ['contains_any bangla', 'If the memo contains any of these, ignoring case: "invest", "bonus", "লটারি", hold it as a social engineering scam and keep checking the rest.',
    { when: L('event.memo', 'contains_any', ['invest', 'bonus', 'লটারি']), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: false }],
  ['is missing', 'If the memo is missing or null, approve it with no fraud reason and keep checking the rest.',
    { when: L('event.memo', 'is_missing'), then: then('APPROVE', 'NONE'), stop: false }],
  ['none of one element', 'If the merchant\'s country is none of these: "BD", decline it as card testing and keep checking the rest.',
    { when: L('event.merchant.country', 'not_in', ['BD']), then: then('DECLINE', 'CARD_TESTING'), stop: false }],
  ['one of list', 'Hold it as mule activity and keep checking the rest when the payee\'s bank is one of "Eastern Bank", "City Bank" and "Prime Bank".',
    { when: L('event.counterparty.bank', 'in', ['Eastern Bank', 'City Bank', 'Prime Bank']), then: then('HOLD', 'MULE_ACTIVITY'), stop: false }],
  ['neq', 'If the merchant category is not equal to "GROCERY", hold it as card testing and keep checking the rest.',
    { when: L('event.merchant.category', 'neq', 'GROCERY'), then: then('HOLD', 'CARD_TESTING'), stop: false }],
  ['typed number vs bool', 'If whether the payee is new equals the number 1, decline it as mule activity and keep checking the rest.',
    { when: L('counterparty.is_new', 'eq', 1), then: then('DECLINE', 'MULE_ACTIVITY'), stop: false }],
  ['typed string', 'If the amount is the string "7000", decline it as mule activity and keep checking the rest.',
    { when: L('event.amount', 'eq', '7000'), then: then('DECLINE', 'MULE_ACTIVITY'), stop: false }],
  ['empty value list', 'If the merchant category is one of an empty list of values, which is never true, decline it as card testing and keep checking the rest.',
    { when: L('event.merchant.category', 'in', []), then: then('DECLINE', 'CARD_TESTING'), stop: false }],
  ['empty all', 'If all of an empty list of conditions are met, which is always true, approve it with no fraud reason and keep checking the rest.',
    { when: { all: [] }, then: then('APPROVE', 'NONE'), stop: false }],
  ['negative number', 'If the balance the customer could still spend is -5 or less, decline it as mule activity and keep checking the rest.',
    { when: L('account.balance', 'lte', -5), then: then('DECLINE', 'MULE_ACTIVITY'), stop: false }],

  // ---- enums in plain words
  ['enums', 'Decline it as a social engineering scam and keep checking the rest when three things come together: the customer is elderly, the customer is aged 60 or more, and the transfer was sent by RTGS.',
    { when: all(L('event.customer.segment', 'eq', 'ELDERLY'), L('event.customer.age_band', 'eq', '60+'), L('event.rail', 'eq', 'RTGS')), then: then('DECLINE', 'SOCIAL_ENGINEERING_SCAM'), stop: false }],
  ['online card', 'If the card was used online and the merchant\'s country is not equal to "BD", hold it as card testing and keep checking the rest.',
    { when: all(L('event.entry_mode', 'eq', 'ONLINE'), L('event.merchant.country', 'neq', 'BD')), then: then('HOLD', 'CARD_TESTING'), stop: false }],

  // ---- not + nesting
  ['not group', 'If it is not the case that either the transaction happened in the customer\'s home city or the amount is less than 1000, hold it as an account takeover and keep checking the rest.',
    { when: not(any(L('txn.geo_is_home', 'eq', true), L('event.amount', 'lt', 1000))), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: false }],
  ['any one of these', 'Hold it as mule activity and keep checking the rest if any one of these: the number of different accounts that sent transfers to the same payee in the 30 minutes before this event, this one also counts, is 3 or more; the confirmed fraud flag is true.',
    { when: any(L('f.cp_senders_30m', 'gte', 3), L('counterparty.confirmed_fraud', 'eq', true)), then: then('HOLD', 'MULE_ACTIVITY'), stop: false }],

  // ---- features
  ['card testing', 'If the number of card payments of 100 Taka or less on the same card in the 10 minutes before this one is 3 or more, decline it as card testing, freeze the account, and don\'t check any further rules.',
    { when: L('f.small_card_10m', 'gte', 3), then: then('DECLINE', 'CARD_TESTING', true), stop: true }],
  ['card max inc', 'If the largest card payment amount on the same card in the 120 minutes before this one, including this one, is 50000 or more, hold it as card testing and keep checking the rest.',
    { when: L('f.card_max_120m', 'gte', 50000), then: then('HOLD', 'CARD_TESTING'), stop: false }],
  ['dev big', 'If the number of transfers or MFS cash-outs of 10000 Taka or more from the same device in the 60 minutes before this one is 2 or more, hold it as mule activity and keep checking the rest.',
    { when: L('f.dev_big_60m', 'gte', 2), then: then('HOLD', 'MULE_ACTIVITY'), stop: false }],
  ['out sum 30 vs inc', 'If the total amount of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 30 minutes before this one, this one also counts, is 100000 or more, hold it as an account takeover and keep checking the rest.',
    { when: L('f.out_sum_30m_inc', 'gte', 100000), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: false }],
  ['out sum 30 plain', 'If the total amount of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 30 minutes before this one is 100000 or more, hold it as an account takeover and keep checking the rest.',
    { when: L('f.out_sum_30m', 'gte', 100000), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: false }],
  ['payers vs senders', 'If the number of different accounts that sent transfers to the same payee in the 60 minutes before this one is 5 or more, decline it as mule activity and keep checking the rest.',
    { when: L('f.payers_60m', 'gte', 5), then: then('DECLINE', 'MULE_ACTIVITY'), stop: false }],
  ['agents', 'If the number of different agents among MFS cash-outs from the same account in the 90 minutes before this one is 3 or more, hold it as mule activity and keep checking the rest.',
    { when: L('f.agents_90m', 'gte', 3), then: then('HOLD', 'MULE_ACTIVITY'), stop: false }],
  ['last reset method', 'If the method of the customer\'s latest password reset is "CALL_CENTER", hold it as an account takeover and keep checking the rest.',
    { when: L('f.last_reset_method', 'eq', 'CALL_CENTER'), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: false }],
  ['mins since device change', 'If the customer\'s latest device change was 30 minutes ago or less, hold it as an account takeover and keep checking the rest.',
    { when: L('f.mins_since_device_change', 'lte', 30), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: false }],
  ['undefined window', 'If the customer has failed to log in 3 or more times in the 40 minutes before this event, hold it as an account takeover and keep checking the rest.',
    { when: L('undefined.count_login_40m_filtered', 'gte', 3), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: false }],
  ['dormant', 'Decline it as a dormant reactivation and keep checking the rest when the customer was last active 365 days ago or more and the amount is at least 10000 and the transaction was made away from the customer\'s home city.',
    { when: all(L('event.customer.last_active_days', 'gte', 365), L('event.amount', 'gte', 10000), L('txn.geo_is_home', 'eq', false)), then: then('DECLINE', 'DORMANT_REACTIVATION'), stop: false }],
  ['beneficiary mins', 'If the customer added this payee as a beneficiary 10 minutes ago or less and the payment is 200 percent of their monthly average or more, hold it as a social engineering scam and keep checking the rest.',
    { when: all(L('counterparty.mins_since_beneficiary_add', 'lte', 10), L('txn.amount_pct_of_monthly_avg', 'gte', 200)), then: then('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: false }],
  ['hour', 'If the hour on a clock in Dhaka is one of 1, 2, 3 or 4, hold it as an account takeover and keep checking the rest.',
    { when: L('txn.hour', 'in', [1, 2, 3, 4]), then: then('HOLD', 'ACCOUNT_TAKEOVER'), stop: false }],
  ['risk score (undefined on purpose)', "If the customer's risk score is 80 or more, decline it as mule activity and keep checking the rest.",
    { when: L('undefined.the_customer_s_risk_score_is', 'gte', 80), then: then('DECLINE', 'MULE_ACTIVITY'), stop: false }],
]

let pass = 0
const norm = (x: unknown) => JSON.stringify(x).replace(/"undefined\.[^"]*"/g, '"undefined.*"')
for (const [name, text, exp] of cases) {
  try {
    const got = compileTextSync(text)
    const { unresolved, ...body } = got
    const ok = norm(body) === norm(exp)
    if (ok) pass++
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${unresolved.length ? '   (unresolved: ' + unresolved.join(' | ') + ')' : ''}`)
    if (!ok) { console.log('   exp', norm(exp)); console.log('   got', norm(body)) }
  } catch (e) {
    console.log(`ERR   ${name}: ${(e as Error).message}`)
  }
}
console.log(`\n${pass}/${cases.length} passed`)
let failed = pass !== cases.length

// whole-ruleset check on the real Night 0 file: every rule must equal RL §1.7's compiled answer
// (compileRuleset no longer throws, so "it compiled" alone proves nothing)
const N0: Record<string, unknown> = { 'R-ATO-02': ATO02, 'R-ATO-03': ATO03 }
try {
  const night = JSON.parse(readFileSync(new URL('../docs/Night_Watch_Night_0.json', import.meta.url), 'utf8'))
  for (const d of night.deliveries) {
    const rs = d.event.config?.rules ?? d.event.rules
    if (!rs) continue
    const out = await compileRuleset(rs)
    for (const r of out.rules) {
      const ok = norm({ when: r.when, then: r.then, stop: r.stop }) === norm(N0[r.id])
      if (!ok) failed = true
      console.log(`${ok ? 'PASS' : 'FAIL'}  Night 0 seq ${d.event.seq} ${rs.version} ${r.id}`)
    }
  }
} catch (e) { failed = true; console.log('Night 0 fixture:', (e as Error).message) }

// a failing case must fail `npm test` (node --test treats a script that exits 0 as passing)
if (failed) process.exitCode = 1
