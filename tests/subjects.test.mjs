import { test } from 'node:test'
import assert from 'node:assert/strict'
import { matchSubject, FEATURE_ROWS } from '../src/subjects.ts'
import { FEATURE_NAMES, isKnownFact } from '../src/facts.ts'

const OUT = '(transfers, MFS cash-outs, card payments or bill payments)'
const fact = p => matchSubject(p)?.fact

function expectFacts(cases) {
  for (const [phrase, want] of cases) assert.equal(fact(phrase), want, phrase)
}

test('descriptor table has exactly the keywords facts.ts computes', () => {
  assert.deepEqual(FEATURE_ROWS.map(r => r.name).sort(), [...FEATURE_NAMES].sort())
})

test('Night 0 subjects (R-1 and R-2)', () => {
  expectFacts([
    ["the customer's SIM was swapped 60 minutes ago or less", 'f.mins_since_sim_swap'],
    ["the customer's latest SIM swap was 60 minutes ago or less", 'f.mins_since_sim_swap'],
    ['their SIM was swapped 60 minutes ago or less', 'f.mins_since_sim_swap'],
    ['the amount is 50000 Taka or more', 'event.amount'],
    ['the amount is at least 50000 Taka', 'event.amount'],
    [`the account has already sent 1 or more outgoing payments ${OUT} in the 10 minutes before this one`, 'f.out_count_10m'],
    ['this account already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before this one', 'f.out_count_10m'],
    ['the customer has failed to log in 2 or more times in the 45 minutes before this event', 'f.failed_logins_45m'],
  ])
  assert.deepEqual(matchSubject("it's a transfer to a payee they have never paid before"),
    { fact: 'counterparty.is_new', op: 'eq', value: true })
  assert.deepEqual(matchSubject("it's a transfer to a payee this customer has never paid before"),
    { fact: 'counterparty.is_new', op: 'eq', value: true })
})

test('look-alike features resolve to exactly one keyword', () => {
  expectFacts([
    // failed logins: 25 is its own keyword, device vs customer
    ['the number of failed logins by the customer in the 25 minutes before this one', 'f.failed_25m'],
    ['the number of failed logins by the customer in the 20 minutes before this one', 'f.failed_logins_20m'],
    ['the number of failed logins on the same device in the 30 minutes before this one', 'f.dev_fail_30m'],
    ['the number of failed logins by the customer in the 30 minutes before this one', 'f.failed_logins_30m'],
    // outgoing counts: 60 is out_cnt, the rest out_count
    [`the number of outgoing payments ${OUT} from the same account in the 60 minutes before this one`, 'f.out_cnt_60m'],
    [`the number of outgoing payments ${OUT} from the same account in the 25 minutes before this one`, 'f.out_count_25m'],
    // sums, with and without the current event
    [`the total amount of outgoing payments ${OUT} from the same account in the 30 minutes before this one`, 'f.out_sum_30m'],
    [`the total amount of outgoing payments ${OUT} from the same account in the 30 minutes before this one, including this one`, 'f.out_sum_30m_inc'],
    [`the total amount of outgoing payments ${OUT} from this account in the 90 minutes before this one`, 'f.out_sum_90m'],
    // payee senders: payers_60m excludes, senders_to_cp_60m includes
    ['the number of different accounts that sent transfers to the same payee in the 60 minutes before this one', 'f.payers_60m'],
    ['the number of different accounts that sent transfers to the same payee in the 60 minutes before this one, including this one', 'f.senders_to_cp_60m'],
    ['the number of different senders of transfers to the same payee account in the 30 minutes before this one, this one also counts', 'f.cp_senders_30m'],
    ['the number of different accounts sending transfers to this payee in the 15 minutes before this one, including this one', 'f.senders_15m'],
    // four card counters by window, plus the small-amount one
    ['the number of card payments on the same card in the 30 minutes before this one', 'f.card_30m'],
    ['the number of card payments on the same card in the 5 minutes before this one', 'f.card_cnt_5m'],
    ['the number of card payments on the same card in the 10 minutes before this one', 'f.card_count_10m'],
    ['the number of card payments on the same card in the 15 minutes before this one', 'f.card_txn_15m'],
    ['the number of card payments of 100 Taka or less on the same card in the 10 minutes before this one', 'f.small_card_10m'],
    ['the largest card payment on the same card in the 30 minutes before this one', 'f.card_max_30m'],
    ['the largest card payment on the same card in the 120 minutes before this one, including this one', 'f.card_max_120m'],
    // cash-outs: account vs customer
    ['the number of MFS cash-outs by the same customer in the 60 minutes before this one', 'f.cash_count_60m'],
    ['the number of MFS cash-outs from the same account in the 10 minutes before this one', 'f.cashouts_10m'],
    ['the largest MFS cash-out from the same account in the 45 minutes before this one', 'f.cash_max_45m'],
    ['the number of different agents who paid MFS cash-outs from the same account in the 90 minutes before this one, including this one', 'f.agents_90m'],
    // memos
    ['the memo of the latest transfer from the same account', 'f.last_memo'],
    ['the memo of the latest transfer or MFS cash-out from the same account', 'f.last_out_memo'],
  ])
})

test('other features', () => {
  expectFacts([
    ['the number of bill payments from the same account in the 20 minutes before this one', 'f.bills_20m'],
    ['the total amount of transfers or logins by the same customer in the 60 minutes before this one', 'f.cust_amt_60m'],
    ['the number of transfers or MFS cash-outs of 10000 Taka or more made from the same device in the 60 minutes before this one', 'f.dev_big_60m'],
    ['the number of different customers who logged in or made a transfer on the same device in the 60 minutes before this one', 'f.dev_people_60m'],
    ['the number of different devices the customer logged in from in the 60 minutes before this one', 'f.devices_60m'],
    ['the method of the latest password reset of the customer', 'f.last_reset_method'],
    ["the customer's latest password reset was 30 minutes ago or less", 'f.mins_since_reset'],
    ['the customer changed their device 15 minutes ago or less', 'f.mins_since_device_change'],
    ['the customer last failed to log in 5 minutes ago or less', 'f.mins_since_fail'],
    ['the customer last logged in successfully 120 minutes ago or more', 'f.mins_since_login'],
    [`the account's latest outgoing payment ${OUT} was 2 minutes ago or less`, 'f.mins_since_out'],
    ['the new device of the latest device change of the customer', 'f.new_device'],
    ['the total amount of transfers to payees the account has never paid before in the 90 minutes before this one', 'f.out_new_sum_90m'],
    ['the largest transfer from the same account in the 60 minutes before this one', 'f.tr_max_60m'],
  ])
})

test('free wording: "since" far from "minutes", "this transfer" as the current event, "changed to"', () => {
  expectFacts([
    ["it has been 10 minutes or less since the customer's SIM was swapped", 'f.mins_since_sim_swap'],
    ["fewer than 2 minutes have passed since the customer's latest device change", 'f.mins_since_device_change'],
    ['the customer had 3 or more unsuccessful login attempts in the 20 minutes before this transfer', 'f.failed_logins_20m'],
    [`the number of outgoing payments ${OUT} from this account in the 10 minutes before this card payment`, 'f.out_count_10m'],
    ['the device the customer most recently changed to is "D-1"', 'f.new_device'],
    ["the customer's SIM card was replaced 30 minutes ago or less", 'f.mins_since_sim_swap'],
    ['the number of times the customer failed to log in during the 60 minutes before this one', 'f.failed_logins_60m'],
    ['the memo of the most recent transfer or MFS cash-out by this account', 'f.last_out_memo'],
    ['the amount of this transfer is 50000 Taka or more', 'event.amount'],
    ['the memo of this transfer contains any of these, ignoring case: "loan"', 'event.memo'],
  ])
})

test('windows the table does not define are deliberately undefined (read as missing)', () => {
  for (const p of ['the number of failed logins by the customer in the 40 minutes before this one',
                   `the number of outgoing payments ${OUT} from the same account in the 45 minutes before this one`,
                   `the total amount of outgoing payments ${OUT} from the same account in the 120 minutes before this one`]) {
    const m = matchSubject(p)
    assert.ok(m && 'undefined' in m, p)
    assert.equal(isKnownFact(m.undefined), false, p)
  }
  const risk = matchSubject("the customer's risk score is 80 or more")
  assert.ok(risk && 'undefined' in risk)
})

test('built-in facts', () => {
  expectFacts([
    ['the balance the customer could still spend is less than 1000', 'account.balance'],
    ['the account balance before this payment', 'account.balance'],
    ['the hour on a clock in Dhaka is 2 or less', 'txn.hour'],
    ['the amount is 300 percent of their monthly average or more', 'txn.amount_pct_of_monthly_avg'],
    ['they first paid this payee 3 days ago or less', 'counterparty.first_seen_days'],
    ['the payee was added as a beneficiary 10 minutes ago or less', 'counterparty.mins_since_beneficiary_add'],
  ])
  assert.deepEqual(matchSubject('the payee has been confirmed as a fraudster'), { fact: 'counterparty.confirmed_fraud', op: 'eq', value: true })
  assert.deepEqual(matchSubject("it's made from the customer's home city"), { fact: 'txn.geo_is_home', op: 'eq', value: true })
  assert.deepEqual(matchSubject('it is made away from their usual district'), { fact: 'txn.geo_is_home', op: 'eq', value: false })
  assert.deepEqual(matchSubject('the payee is one they have already paid before'), { fact: 'counterparty.is_new', op: 'eq', value: false })
})

test('event fields and enum words (fact plus value)', () => {
  assert.deepEqual(matchSubject('the customer is in the elderly segment'), { fact: 'event.customer.segment', op: 'eq', value: 'ELDERLY' })
  assert.deepEqual(matchSubject('the customer is a student or salaried'), { fact: 'event.customer.segment', op: 'in', value: ['STUDENT', 'SALARIED'] })
  assert.deepEqual(matchSubject('the customer is aged 60 or more'), { fact: 'event.customer.age_band', op: 'eq', value: '60+' })
  assert.deepEqual(matchSubject('the customer is aged 18 to 25'), { fact: 'event.customer.age_band', op: 'eq', value: '18-25' })
  assert.deepEqual(matchSubject('it was sent by RTGS'), { fact: 'event.rail', op: 'eq', value: 'RTGS' })
  assert.deepEqual(matchSubject('it was sent by NPSB or BEFTN'), { fact: 'event.rail', op: 'in', value: ['NPSB', 'BEFTN'] })
  assert.deepEqual(matchSubject('it is an internal transfer'), { fact: 'event.rail', op: 'eq', value: 'INTERNAL' })
  assert.deepEqual(matchSubject('the card was used online'), { fact: 'event.entry_mode', op: 'eq', value: 'ONLINE' })
  assert.deepEqual(matchSubject('the card was used at a point of sale'), { fact: 'event.entry_mode', op: 'eq', value: 'POS' })
  assert.deepEqual(matchSubject("it's a card payment"), { fact: 'event.type', op: 'eq', value: 'CARD_TXN' })
  expectFacts([
    ['the memo contains any of these, ignoring case: "invest", "বোনাস"', 'event.memo'],
    ['the merchant category is "GAMBLING"', 'event.merchant.category'],
    ['the merchant\'s country is none of these: "BD"', 'event.merchant.country'],
    ['the kind of bill is "ELECTRICITY"', 'event.biller_category'],
    ['the account was opened 30 days ago or less', 'event.customer.account_age_days'],
    ['the customer was last active 365 days ago or more', 'event.customer.last_active_days'],
    ["the customer's average monthly outgoing amount is 0", 'event.customer.avg_monthly_out'],
    ["the customer's home city is \"Dhaka\"", 'event.customer.home_geo'],
    ['the city it was made in is "Dhaka"', 'event.geo'],
    ["the payee's bank is \"Eastern Bank\"", 'event.counterparty.bank'],
    ["the payee's name contains any of these, ignoring case: \"traders\"", 'event.counterparty.name'],
    ['the MFS agent is "AG-77"', 'event.agent_id'],
  ])
})

test('event fields of non-money events (always missing on payments, but must compile)', () => {
  assert.deepEqual(matchSubject('the login succeeded'), { fact: 'event.success', op: 'eq', value: true })
  assert.deepEqual(matchSubject('the login was successful'), { fact: 'event.success', op: 'eq', value: true })
  assert.deepEqual(matchSubject('the login worked'), { fact: 'event.success', op: 'eq', value: true })
  assert.deepEqual(matchSubject('the login failed'), { fact: 'event.success', op: 'eq', value: false })
  expectFacts([
    ['whether the login worked is true', 'event.success'],
    ['the old device is "D-1"', 'event.old_device_id'],
    ['the previous device is "D-1"', 'event.old_device_id'],
    ['the new device is "D-2"', 'event.new_device_id'],
    ['the device it was changed to is "D-2"', 'event.new_device_id'],
    ["the beneficiary's bank is \"City Bank\"", 'event.beneficiary.bank'],
    ["the saved payee's name is \"Rakib\"", 'event.beneficiary.name'],
    ['the beneficiary account is "X-1"', 'event.beneficiary.account_id'],
    ['the account saved as a payee is "X-1"', 'event.beneficiary.account_id'],
    ['the verdict is about seq 4', 'event.ref_seq'],
    ['the referenced seq is 4', 'event.ref_seq'],
    ['the verdict is "FRAUD"', 'event.verdict'],
    // look-alikes that must keep their old meaning
    ['the device is "D-1"', 'event.device_id'],
    ["the payee's bank is \"Eastern Bank\"", 'event.counterparty.bank'],
  ])
})

test('quoted values never act as cue words', () => {
  // "new payee" and "failed" sit inside the quoted memo words
  assert.equal(fact('the memo contains any of these, ignoring case: "new payee", "failed"'), 'event.memo')
})

test('curly apostrophes are normalised', () => {
  assert.equal(fact('the customer’s SIM was swapped 60 minutes ago or less'), 'f.mins_since_sim_swap')
})

test('unrecognisable phrases return null', () => {
  assert.equal(matchSubject('the moon is full'), null)
  assert.equal(matchSubject(''), null)
})
