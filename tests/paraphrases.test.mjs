// Desk-style paraphrases (Rule Language §1.7): many wordings per keyword.
// Each entry is [expected keyword, leaf phrase]. 'undefined' means a window the
// table does not define, which must come back as { undefined } and read as missing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { matchSubject } from '../src/subjects.ts'

const O = '(transfers, MFS cash-outs, card payments or bill payments)'
const O1 = '(a transfer, MFS cash-out, card payment or bill payment)'
const cases = [
 // agents_90m
 ['f.agents_90m', 'the cash-outs from this account in the 90 minutes before this one, this one included, were paid by 3 or more different MFS agents'],
 ['f.agents_90m', 'how many different agents paid out MFS cash-outs for the same account in the 90 minutes before this event, including this one'],
 // bills
 ['f.bills_20m', 'the account paid 2 or more bills in the 20 minutes before this one'],
 ['f.bills_20m', 'this account made at least 3 bill payments in the 20 minutes before this payment'],
 // card counts
 ['f.card_cnt_5m', 'the same card was used for 4 or more card payments in the 5 minutes before this one'],
 ['f.card_txn_15m', 'there were at least 5 card payments with this card in the 15 minutes before this one'],
 ['f.card_30m', 'the card has made 6 or more card payments in the 30 minutes before this one'],
 ['f.card_count_10m', 'the number of earlier card payments on the same card in the 10 minutes before this one'],
 ['f.small_card_10m', 'the same card made 3 or more small card payments of 100 Taka or less in the 10 minutes before this one'],
 ['f.small_card_10m', 'the number of card payments of no more than 100 Taka on this card in the 10 minutes before this one'],
 ['f.card_max_30m', 'the biggest earlier card payment on the same card in the 30 minutes before this one is 100 or less'],
 ['f.card_max_120m', 'the highest amount among card payments on this card in the 120 minutes before this one, this one also counts'],
 // cash
 ['f.cash_count_60m', 'the customer made 2 or more MFS cash-outs in the 60 minutes before this one'],
 ['f.cashouts_10m', 'this account made at least 2 MFS cash-outs in the 10 minutes before this one'],
 ['f.cash_max_45m', 'the largest MFS cash-out amount from this account in the 45 minutes before this one'],
 // payee features
 ['f.cp_senders_30m', '3 or more different accounts sent transfers to this same payee in the 30 minutes before this one, counting this one'],
 ['f.senders_15m', 'the number of different accounts that transferred money to the same payee account in the 15 minutes before this one, including this one'],
 ['f.senders_to_cp_60m', 'the payee received transfers from 4 or more different accounts in the 60 minutes before this one, including this one'],
 ['f.payers_60m', 'the payee received transfers from 4 or more different accounts in the 60 minutes before this one'],
 // customer amounts
 ['f.cust_amt_60m', 'the total amount over the transfers or logins of the same customer in the 60 minutes before this one'],
 // device
 ['f.dev_big_60m', 'the same device was used for 2 or more transfers or MFS cash-outs of at least 10000 Taka each in the 60 minutes before this one'],
 ['f.dev_fail_30m', 'there were 3 or more failed logins from this device in the 30 minutes before this one'],
 ['f.dev_people_60m', '2 or more different customers used the same device for logins or transfers in the 60 minutes before this one'],
 ['f.devices_60m', 'the customer logged in from 3 or more different devices in the 60 minutes before this one'],
 // failed logins
 ['f.failed_25m', 'the customer failed to log in 3 or more times in the 25 minutes before this one'],
 ['f.failed_logins_60m', 'there were at least 4 failed logins by this customer in the 60 minutes before this one'],
 ['f.failed_logins_30m', 'the number of logins by the customer that did not succeed in the 30 minutes before this one'],
 // last_*
 ['f.last_memo', "the memo of this account's previous transfer contains any of these, ignoring case: \"loan\""],
 ['f.last_out_memo', 'the memo on the latest earlier transfer or MFS cash-out of the same account'],
 ['f.last_reset_method', 'the customer\'s most recent password reset was done by "CALL_CENTER"'],
 ['f.last_reset_method', 'the way the customer\'s latest password reset was done is "CALL_CENTER"'],
 ['f.new_device', 'the new device in the customer\'s latest device change is "D-9"'],
 // mins since
 ['f.mins_since_device_change', 'the customer moved the account to a new device 30 minutes ago or less'],
 ['f.mins_since_fail', "the customer's latest failed login was 10 minutes ago or less"],
 ['f.mins_since_login', "the customer's latest successful login was 5 minutes ago or less"],
 ['f.mins_since_out', `this account's latest outgoing payment ${O1} was 1 minutes ago or less`],
 ['f.mins_since_reset', 'the password was reset 20 minutes ago or less'],
 ['f.mins_since_sim_swap', 'the number of minutes since the customer last had their SIM swapped is less than 30'],
 // out counts / sums
 ['f.out_cnt_60m', `this account made 5 or more outgoing payments ${O} in the 60 minutes before this one`],
 ['f.out_count_20m', `the account sent at least 3 outgoing payments ${O} in the 20 minutes before this one`],
 ['f.out_count_15m', `the number of earlier outgoing payments ${O} from this account in the 15 minutes before this one`],
 ['f.out_sum_15m', `the outgoing payments ${O} from this account in the 15 minutes before this one add up to 20000 Taka or more`],
 ['f.out_sum_60m', `the total of outgoing payments ${O} from the same account in the 60 minutes before this one is 50000 or more`],
 ['f.out_sum_30m_inc', `the outgoing payments ${O} from this account in the 30 minutes before this one, this one included, total 30000 Taka or more`],
 ['f.out_new_sum_90m', 'the total amount transferred from this account to payees it had never paid before in the 90 minutes before this one'],
 ['f.tr_max_60m', 'the largest earlier transfer from the same account in the 60 minutes before this one is 40000 or more'],
 // undefined windows
 ['undefined', 'the customer failed to log in 2 or more times in the 15 minutes before this one'],
 ['undefined', `the account made 2 or more outgoing payments ${O} in the 5 minutes before this one`],
 // built-ins
 ['account.balance', "the account's available balance is less than the amount"],
 ['account.balance', 'what the customer could still spend from the account is 5000 or less'],
 ['txn.hour', 'it happened at 1 o\'clock or later'],
 ['txn.hour', 'the hour shown by a clock in Dhaka when it happened is one of these: 1, 2, 3'],
 ['txn.geo_is_home', 'the event was made in the customer\'s home city'],
 ['txn.amount_pct_of_monthly_avg', 'the amount is 500 percent or more of the customer\'s average monthly outgoing amount'],
 ['counterparty.first_seen_days', 'the customer first paid this payee 7 days ago or less'],
 ['counterparty.is_new', "the payee is someone this customer has never paid before"],
 ['counterparty.confirmed_fraud', "the bank's analysts have confirmed the payee as a fraudster"],
 ['counterparty.mins_since_beneficiary_add', 'the customer added this payee as a beneficiary 15 minutes ago or less'],
 // fields
 ['event.amount', 'the amount is less than 500'],
 ['event.amount', 'it is for 10000 Taka or more'],
 ['event.customer.segment', 'the customer belongs to the expat family segment'],
 ['event.customer.age_band', 'the customer is aged 46 to 59'],
 ['event.rail', 'it is sent by BEFTN'],
 ['event.entry_mode', 'the card payment was made online'],
 ['event.customer.account_age_days', 'the account is 30 days old or less'],
 ['event.customer.last_active_days', 'the customer had been inactive for 180 days or more before tonight'],
 ['event.customer.avg_monthly_out', "the customer's average monthly outgoing amount is 0"],
 ['event.memo', 'the memo is missing or null'],
 ['event.merchant.category', 'the merchant category is one of these: "GAMBLING", "CRYPTO"'],
 ['event.merchant.country', 'the merchant is based in a country that is none of these: "BD"'],
 ['event.biller_category', 'the biller category is "ELECTRICITY"'],
 ['event.geo', 'the place where it was made is "Dhaka"'],
 ['event.counterparty.bank', 'the payee\'s bank is one of these: "Eastern Bank"'],
 ['event.device_id', 'the device used is "D-1"'],
 ['event.agent_id', 'the agent who paid the cash out is "AG-1"'],
 ['event.card_id', 'the card used is "K-1"'],
 ['event.type', 'the event is an MFS cash-out'],
 // round 2: minutes-before wording, inclusion wording, typed values, enum words, home/away, undefined scores
 ['f.mins_since_sim_swap', "the customer's SIM was swapped no more than 60 minutes before this one"],
 ['f.mins_since_sim_swap', 'a SIM swap happened 30 minutes or less before this transfer'],
 ['f.mins_since_reset', "the customer's password was reset less than 15 minutes before this event"],
 ['f.out_sum_30m_inc', `the total of outgoing payments ${O} from this account in the 30 minutes before this one, with this one counted`],
 ['f.out_sum_30m_inc', `the sum of outgoing payments ${O} from the same account in the 30 minutes before this one, the current one included`],
 ['f.senders_15m', 'the number of distinct accounts that sent transfers to the same receiving account in the 15 minutes before this one, including this one'],
 ['f.dev_people_60m', '2 or more different people logged in or made transfers on this device in the 60 minutes before this one'],
 ['f.devices_60m', 'the number of different devices the customer used to log in in the 60 minutes before this one'],
 ['f.failed_logins_45m', 'the customer had 2 or more failed logins in the last 45 minutes'],
 ['f.failed_logins_45m', 'the customer failed to log in 2 or more times in the 45 minutes before this event (both ends of the window included)'],
 ['f.out_count_30m', `the outgoing payments ${O} made from the same account in the 30 minutes before this one number 4 or more`],
 ['f.out_new_sum_90m', 'the total sent by transfer from this account to new payees in the 90 minutes before this one'],
 ['f.cust_amt_60m', "the sum of the amounts of the customer's transfers and logins in the 60 minutes before this one"],
 ['counterparty.is_new', 'whether the payee is new equals the number 1'],
 ['counterparty.is_new', 'it is a transfer to a new payee'],
 ['event.counterparty.first_seen', 'the date the customer first paid this payee is missing or null'],
 ['event.rail', "it's an RTGS transfer"],
 ['event.rail', 'the transfer rail is none of these: NPSB'],
 ['event.customer.segment', 'the customer is elderly'],
 ['event.customer.segment', 'the customer is a student'],
 ['event.customer.age_band', 'the customer is in the 26 to 35 age band'],
 ['event.entry_mode', 'the card was used at a point of sale'],
 ['txn.geo_is_home', "the transfer was made in the customer's usual district"],
 ['txn.geo_is_home', "it was made outside the customer's home city"],
 ['event.customer.last_active_days', 'the customer was last active 400 days ago or more'],
 ['account.balance', "the account's balance is less than 1000"],
 ['undefined', "the device's risk level is 3 or more"],
 ['undefined', 'the velocity score is 90 or more'],
 ['event.memo', 'the memo contains any of these, ignoring case: "জরুরি", "Bkash agent", "OTP"'],
 ['event.memo', 'the memo is the string "7000"'],
 ['event.amount', 'the amount is the string "7000"'],
 ['event.merchant.country', 'the merchant is located in a country that is one of these: "AE", "MY"'],
 ['f.last_out_memo', 'the memo of the most recent earlier transfer or MFS cash-out from this account is missing or null'],
 ['f.mins_since_login', 'it has been 5 minutes or less since the customer last logged in successfully'],
 ['f.mins_since_fail', 'it has been 3 minutes or less since the customer last failed to log in'],
 ['f.mins_since_out', `the account's latest outgoing payment ${O} happened 1 minutes or less before this one`],
 ['f.card_max_120m', 'the largest card payment on this card in the 120 minutes before this one, this one too'],
]

for (const [want, phrase] of cases) {
  test(`${want} <= ${phrase.slice(0, 70)}`, () => {
    const m = matchSubject(phrase)
    const got = m == null ? 'null' : 'undefined' in m ? 'undefined' : m.fact
    assert.equal(got, want, phrase)
  })
}
