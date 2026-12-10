// @ts-nocheck  (test script run by node directly; the repo has no @types/node)
// Run: node tests/hard.test.ts   (or: npm test) — harder paraphrases, likely hidden-night shapes
import { compileTextSync, compileRuleset } from '../src/compiler.ts'
const L = (fact: string, op: string, value?: unknown) => (op === 'is_missing' ? { fact, op } : { fact, op, value })
const all = (...c: unknown[]) => ({ all: c }), any = (...c: unknown[]) => ({ any: c }), not = (c: unknown) => ({ not: c })
const T = (decision: string, reason: string, freeze = false) => ({ decision, reason, freeze })
const cases: [string, string, unknown][] = [
  ['mule fan-in', 'Decline it as mule activity, freeze the account, and don\'t check any further rules when both the number of different accounts sending transfers to the same payee account in the 15 minutes before this one, this one also counts, is 4 or more, and the payee was confirmed as a fraudster.',
    { when: all(L('f.senders_15m', 'gte', 4), L('counterparty.confirmed_fraud', 'eq', true)), then: T('DECLINE', 'MULE_ACTIVITY', true), stop: true }],
  ['cashout burst', 'If the number of MFS cash-outs from the same account in the 10 minutes before this one is 2 or more and the largest MFS cash-out amount from the same account in the 45 minutes before this one is at least 20000, hold it for the analysts as mule activity, and keep checking the rest.',
    { when: all(L('f.cashouts_10m', 'gte', 2), L('f.cash_max_45m', 'gte', 20000)), then: T('HOLD', 'MULE_ACTIVITY'), stop: false }],
  ['customer cashouts', 'If the customer made 3 or more MFS cash-outs in the 60 minutes before this one, hold it as mule activity and keep checking the rest.',
    { when: L('f.cash_count_60m', 'gte', 3), then: T('HOLD', 'MULE_ACTIVITY'), stop: false }],
  ['scam elderly memo', 'If all of these: the customer is elderly, it\'s a transfer to a payee they have never paid before, and the memo contains any of these, ignoring case: "lottery", "prize", "পুরস্কার", then hold it as a social engineering scam and keep checking the rest.',
    { when: all(L('event.customer.segment', 'eq', 'ELDERLY'), L('counterparty.is_new', 'eq', true), L('event.memo', 'contains_any', ['lottery', 'prize', 'পুরস্কার'])), then: T('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: false }],
  ['segment list', 'If the customer\'s segment is one of students or elderly customers... no wait', null],
  ['segment in', 'If the customer\'s segment is one of STUDENT, ELDERLY, approve it with no fraud reason and keep checking the rest.', null],
  ['card testing 5m', 'If the number of card payments on the same card in the 5 minutes before this one is 4 or more and the card payment was made online, decline it as card testing and don\'t check any further rules.',
    { when: all(L('f.card_cnt_5m', 'gte', 4), L('event.entry_mode', 'eq', 'ONLINE')), then: T('DECLINE', 'CARD_TESTING'), stop: true }],
  ['card 30 / 15 / 10', 'If any one of these: the number of card payments on the same card in the 30 minutes before this one is 6 or more, the number of card payments on the same card in the 15 minutes before this one is 4 or more, or the number of card payments on the same card in the 10 minutes before this one is 3 or more, hold it as card testing and keep checking the rest.',
    { when: any(L('f.card_30m', 'gte', 6), L('f.card_txn_15m', 'gte', 4), L('f.card_count_10m', 'gte', 3)), then: T('HOLD', 'CARD_TESTING'), stop: false }],
  ['dormant', 'Decline it as a dormant reactivation and freeze the account when the customer was last active 180 days ago or more, the customer\'s account was opened 1000 days ago or more, and the amount is at least 90 percent of what the customer could still spend... no', null],
  ['dormant2', 'Decline it as a dormant reactivation and keep checking the rest if three things come together: the customer was last active 180 or more days ago, their latest password reset was 30 minutes ago or less, and the method of their latest password reset is "CALL_CENTER".',
    { when: all(L('event.customer.last_active_days', 'gte', 180), L('f.mins_since_reset', 'lte', 30), L('f.last_reset_method', 'eq', 'CALL_CENTER')), then: T('DECLINE', 'DORMANT_REACTIVATION'), stop: false }],
  ['device people', 'If the number of different customers who logged in or made transfers on the same device in the 60 minutes before this one is 3 or more, hold it as an account takeover and keep checking the rest.',
    { when: L('f.dev_people_60m', 'gte', 3), then: T('HOLD', 'ACCOUNT_TAKEOVER'), stop: false }],
  ['devices 60', 'If the number of different devices the customer logged in from in the 60 minutes before this one is 2 or more, hold it as an account takeover and keep checking the rest.',
    { when: L('f.devices_60m', 'gte', 2), then: T('HOLD', 'ACCOUNT_TAKEOVER'), stop: false }],
  ['dev fail', 'If the number of failed logins on the same device in the 30 minutes before this one is 3 or more, hold it as an account takeover and keep checking the rest.',
    { when: L('f.dev_fail_30m', 'gte', 3), then: T('HOLD', 'ACCOUNT_TAKEOVER'), stop: false }],
  ['new device eq', 'If the new device of the customer\'s latest device change is equal to the device used, decline... ', null],
  ['last memo', 'If the memo of the latest earlier transfer from the same account contains any of these, ignoring case: "loan", hold it as a social engineering scam and keep checking the rest.',
    { when: L('f.last_memo', 'contains_any', ['loan']), then: T('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: false }],
  ['last out memo', 'If the memo of the latest earlier transfer or MFS cash-out from the same account is missing or null, approve it with no fraud reason and keep checking the rest.',
    { when: L('f.last_out_memo', 'is_missing'), then: T('APPROVE', 'NONE'), stop: false }],
  ['mins since out', 'If the minutes since the latest earlier outgoing payment (a transfer, MFS cash-out, card payment or bill payment) from the same account are less than 2, hold it as mule activity and keep checking the rest.',
    { when: L('f.mins_since_out', 'lt', 2), then: T('HOLD', 'MULE_ACTIVITY'), stop: false }],
  ['mins since fail / login', 'If the customer\'s latest failed login was 5 minutes ago or less and it is not the case that the customer\'s latest successful login was 5 minutes ago or less, hold it as an account takeover and keep checking the rest.',
    { when: all(L('f.mins_since_fail', 'lte', 5), not(L('f.mins_since_login', 'lte', 5))), then: T('HOLD', 'ACCOUNT_TAKEOVER'), stop: false }],
  ['out new sum', 'If the total amount of transfers from the same account to payees they had never paid before in the 90 minutes before this one is 100000 or more, decline it as an account takeover and keep checking the rest.',
    { when: L('f.out_new_sum_90m', 'gte', 100000), then: T('DECLINE', 'ACCOUNT_TAKEOVER'), stop: false }],
  ['cust amt', 'If the total amount of transfers or logins of the same customer in the 60 minutes before this one is 50000 or more, hold it as an account takeover and keep checking the rest.',
    { when: L('f.cust_amt_60m', 'gte', 50000), then: T('HOLD', 'ACCOUNT_TAKEOVER'), stop: false }],
  ['tr max', 'If the largest transfer amount from the same account in the 60 minutes before this one is at least 30000, hold it as mule activity and keep checking the rest.',
    { when: L('f.tr_max_60m', 'gte', 30000), then: T('HOLD', 'MULE_ACTIVITY'), stop: false }],
  ['bills 20', 'If the number of bill payments from the same account in the 20 minutes before this one is 5 or more, hold it as mule activity and keep checking the rest.',
    { when: L('f.bills_20m', 'gte', 5), then: T('HOLD', 'MULE_ACTIVITY'), stop: false }],
  ['out cnt 60', 'If the number of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 60 minutes before this one is 10 or more, hold it as mule activity and keep checking the rest.',
    { when: L('f.out_cnt_60m', 'gte', 10), then: T('HOLD', 'MULE_ACTIVITY'), stop: false }],
  ['first seen days + biller', 'If the customer first paid this payee 7 days ago or less and the merchant\'s category is "GAMBLING", hold it as a social engineering scam and keep checking the rest.',
    { when: all(L('counterparty.first_seen_days', 'lte', 7), L('event.merchant.category', 'eq', 'GAMBLING')), then: T('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: false }],
  ['geo + rail internal + hour', 'If either it is an internal transfer or the hour on a clock in Dhaka is 2 or less, approve it with no fraud reason and keep checking the rest.',
    { when: any(L('event.rail', 'eq', 'INTERNAL'), L('txn.hour', 'lte', 2)), then: T('APPROVE', 'NONE'), stop: false }],
  ['geo string', 'If the place the event was made in is "Dhaka" and the customer\'s home city is "Rajshahi", hold it as an account takeover and keep checking the rest.',
    { when: all(L('event.geo', 'eq', 'Dhaka'), L('event.customer.home_geo', 'eq', 'Rajshahi')), then: T('HOLD', 'ACCOUNT_TAKEOVER'), stop: false }],
  ['bool explicit false', 'If whether the payee is new is false, approve it with no fraud reason and keep checking the rest.',
    { when: L('counterparty.is_new', 'eq', false), then: T('APPROVE', 'NONE'), stop: false }],
  ['nested either both', 'Hold it as an account takeover and keep checking the rest if either both the amount is 10000 or more and the customer\'s SIM was swapped 30 minutes ago or less, or the customer\'s latest device change was 30 minutes ago or less.',
    { when: any(all(L('event.amount', 'gte', 10000), L('f.mins_since_sim_swap', 'lte', 30)), L('f.mins_since_device_change', 'lte', 30)), then: T('HOLD', 'ACCOUNT_TAKEOVER'), stop: false }],
  ['avg monthly 0', 'If the customer\'s average monthly outgoing amount is 0 and the amount is more than 5000, hold it as a dormant reactivation and keep checking the rest.',
    { when: all(L('event.customer.avg_monthly_out', 'eq', 0), L('event.amount', 'gt', 5000)), then: T('HOLD', 'DORMANT_REACTIVATION'), stop: false }],

  // ---- gaps found by running the compiler over Person B's paraphrases (fixed in compiler-part-c)
  ['new payee sum', 'If the total amount transferred from this account to payees it had never paid before in the 90 minutes before this one is 30000 or more, hold it as mule activity and keep checking the rest.',
    { when: L('f.out_new_sum_90m', 'gte', 30000), then: T('HOLD', 'MULE_ACTIVITY'), stop: false }],
  ['verb kind list', 'If 2 or more different people logged in or made transfers on this device in the 60 minutes before this one, hold it as an account takeover and keep checking the rest.',
    { when: L('f.dev_people_60m', 'gte', 2), then: T('HOLD', 'ACCOUNT_TAKEOVER'), stop: false }],
  ['mins before this one', 'If the customer\'s SIM was swapped no more than 60 minutes before this one, decline it as an account takeover and don\'t check any further rules.',
    { when: L('f.mins_since_sim_swap', 'lte', 60), then: T('DECLINE', 'ACCOUNT_TAKEOVER'), stop: true }],
  ['add up to', 'If the outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from this account in the 15 minutes before this one add up to 20000 Taka or more, hold it as mule activity and keep checking the rest.',
    { when: L('f.out_sum_15m', 'gte', 20000), then: T('HOLD', 'MULE_ACTIVITY'), stop: false }],
  ['risk level undefined', 'If the device\'s risk level is 3 or more, decline it as an account takeover and keep checking the rest.',
    { when: L('undefined.risk_level', 'gte', 3), then: T('DECLINE', 'ACCOUNT_TAKEOVER'), stop: false }],
  ['event type + amount', 'If the event is an MFS cash-out and the amount is at least 5000, hold it as mule activity and keep checking the rest.',
    { when: all(L('event.type', 'eq', 'MFS_CASHOUT'), L('event.amount', 'gte', 5000)), then: T('HOLD', 'MULE_ACTIVITY'), stop: false }],
  ['not event type', 'If it is not the case that the event is an MFS cash-out, approve it with no fraud reason and keep checking the rest.',
    { when: not(L('event.type', 'eq', 'MFS_CASHOUT')), then: T('APPROVE', 'NONE'), stop: false }],
  ['age band words', 'If the customer is in the 26 to 35 age band, approve it with no fraud reason and keep checking the rest.',
    { when: L('event.customer.age_band', 'eq', '26-35'), then: T('APPROVE', 'NONE'), stop: false }],
  ['first seen date', 'If the date the customer first paid this payee is missing or null, hold it as a social engineering scam and keep checking the rest.',
    { when: L('event.counterparty.first_seen', 'is_missing'), then: T('HOLD', 'SOCIAL_ENGINEERING_SCAM'), stop: false }],
  ['inc: with this one counted', 'If the sum of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 30 minutes before this one, with this one counted, is 50000 or more, hold it as mule activity and keep checking the rest.',
    { when: L('f.out_sum_30m_inc', 'gte', 50000), then: T('HOLD', 'MULE_ACTIVITY'), stop: false }],
]
let pass = 0, n = 0
const norm = (x: unknown) => JSON.stringify(x)
for (const [name, text, exp] of cases) {
  let got: any
  try { got = compileTextSync(text) } catch (e) { if (exp) { n++; console.log(`ERR   ${name}: ${(e as Error).message}`) } else console.log(`(info) ${name}: CompileError ${(e as Error).message}`); continue }
  const { unresolved, ...body } = got
  if (!exp) { console.log(`(info) ${name}: ${norm(body.when)}`); continue }
  n++
  const ok = norm(body) === norm(exp); if (ok) pass++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${unresolved.length ? '  (unresolved: ' + unresolved.join(' | ') + ')' : ''}`)
  if (!ok) { console.log('   exp', norm(exp)); console.log('   got', norm(body)) }
}
console.log(`\n${pass}/${n} passed`)
// ruleset: sorting + disabled rule that can't parse
const rs = await compileRuleset({ version: 'X', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [
  { id: 'R-b', priority: 20, enabled: true, text: 'If the amount is 5 or more, approve it with no fraud reason and keep checking the rest.' },
  { id: 'R-a', priority: 20, enabled: true, text: 'If the amount is 5 or more, approve it with no fraud reason and keep checking the rest.' },
  { id: 'R-0', priority: 5, enabled: false, text: 'gibberish' },
] } as any)
console.log('order:', rs.rules.map((r) => r.id).join(','))
const orderOk = rs.rules.map((r) => r.id).join(',') === 'R-0,R-a,R-b'

// never fail a whole ruleset: an enabled rule that can't be parsed never matches, the others still work
const rs2 = await compileRuleset({ version: 'Y', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [
  { id: 'R-ok', priority: 1, enabled: true, text: 'If the amount is 100 or more, hold it as mule activity and keep checking the rest.' },
  { id: 'R-bad', priority: 2, enabled: true, text: 'The amount is big so do something about it.' },
] } as any)
const no422Ok = norm(rs2.rules.map((r) => r.when)) === norm([L('event.amount', 'gte', 100), any()])
console.log(`${no422Ok ? 'PASS' : 'FAIL'}  broken enabled rule -> never matches, ruleset still compiles`)

// RULES_UPDATE: a rule that can't be parsed reuses the previous ruleset's rule with the same id;
// id/priority/enabled come from the new JSON; a rule with no previous version never matches
const prevRs = await compileRuleset({ version: 'P', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [
  { id: 'R-x', priority: 10, enabled: true, text: 'If the amount is 7000 or more, decline it as mule activity, freeze the account, and don\'t check any further rules.' },
] } as any)
const upd = await compileRuleset({ version: 'Q', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [
  { id: 'R-x', priority: 3, enabled: true, text: 'The amount is big again so do something about it.' },
  { id: 'R-new', priority: 4, enabled: true, text: 'Also unparseable, with no earlier version.' },
] } as any, undefined, prevRs)
const reuseOk = norm(upd.rules) === norm([
  { id: 'R-x', priority: 3, enabled: true, when: L('event.amount', 'gte', 7000), then: T('DECLINE', 'MULE_ACTIVITY', true), stop: true },
  { id: 'R-new', priority: 4, enabled: true, when: any(), then: T('APPROVE', 'NONE'), stop: false },
])
console.log(`${reuseOk ? 'PASS' : 'FAIL'}  RULES_UPDATE: broken rule reuses previous same-id rule, new rule never matches`)
// the reused rule must be a copy: changing the new ruleset must not touch the previous one
;(upd.rules[0].when as any).value = 1
const copyOk = (prevRs.rules[0].when as any).value === 7000
console.log(`${copyOk ? 'PASS' : 'FAIL'}  reused rule is a copy`)

// a failing case must fail `npm test` (node --test treats a script that exits 0 as passing)
if (pass !== n || !orderOk || !no422Ok || !reuseOk || !copyOk) process.exit(1)
