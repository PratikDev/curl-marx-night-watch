// keywords.ts — Person C
// The keyword table of Night Watch Rule Language §2, as data the compiler can match against.
// Source of truth: RL §1.5 (built-ins), RL §2 (event fields, features).

// ---------- event types ----------
export const OUT4 = ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'] as const

// ---------- event fields (RL §2 "Event fields") ----------
export const EVENT_FIELDS: readonly string[] = [
  'event.type', 'event.amount', 'event.account_id', 'event.customer.id', 'event.customer.segment',
  'event.customer.age_band', 'event.customer.account_age_days', 'event.customer.last_active_days',
  'event.customer.avg_monthly_out', 'event.customer.home_geo', 'event.geo', 'event.device_id', 'event.rail',
  'event.memo', 'event.counterparty.account_id', 'event.counterparty.bank', 'event.counterparty.name',
  'event.counterparty.first_seen', 'event.agent_id', 'event.card_id', 'event.merchant.id',
  'event.merchant.category', 'event.merchant.country', 'event.entry_mode', 'event.biller_category',
  'event.source', 'event.source_country', 'event.success', 'event.old_device_id', 'event.new_device_id',
  'event.method', 'event.beneficiary.account_id', 'event.beneficiary.bank', 'event.beneficiary.name',
  'event.ref_seq', 'event.verdict',
]

// ---------- built-in facts (RL §1.5) ----------
export const BUILTINS: readonly string[] = [
  'account.balance', 'txn.hour', 'txn.geo_is_home', 'txn.amount_pct_of_monthly_avg',
  'counterparty.is_new', 'counterparty.first_seen_days', 'counterparty.confirmed_fraud',
  'counterparty.mins_since_beneficiary_add',
]

// ---------- features (RL §2 "Features") ----------
export type Agg = 'count' | 'sum' | 'max' | 'distinct' | 'last' | 'mins'
export type Key = 'acct' | 'cust' | 'card' | 'dev' | 'payee'
export type Filter = 'none' | 'amt_ge_10000' | 'amt_le_100' | 'fail' | 'success' | 'new_payee'
export type Field = 'none' | 'agent' | 'sender' | 'customer' | 'device' | 'memo' | 'method' | 'new_device'

export interface FeatureRow {
  name: string
  agg: Agg
  types: string[]          // event types that count
  key: Key
  window: number | null    // minutes; null = whole night
  inc: boolean             // current event also counts
  filter: Filter
  field: Field             // for distinct / last
}

const T = (...t: string[]) => t
const OUT = [...OUT4]

function rows(): FeatureRow[] {
  const r: FeatureRow[] = []
  const add = (name: string, agg: Agg, types: string[], key: Key, window: number | null,
               inc = false, filter: Filter = 'none', field: Field = 'none') =>
    r.push({ name, agg, types, key, window, inc, filter, field })

  add('f.agents_90m', 'distinct', T('MFS_CASHOUT'), 'acct', 90, true, 'none', 'agent')
  add('f.bills_20m', 'count', T('BILL_PAY'), 'acct', 20)
  add('f.card_30m', 'count', T('CARD_TXN'), 'card', 30)
  add('f.card_cnt_5m', 'count', T('CARD_TXN'), 'card', 5)
  add('f.card_count_10m', 'count', T('CARD_TXN'), 'card', 10)
  add('f.card_max_120m', 'max', T('CARD_TXN'), 'card', 120, true)
  add('f.card_max_30m', 'max', T('CARD_TXN'), 'card', 30)
  add('f.card_txn_15m', 'count', T('CARD_TXN'), 'card', 15)
  add('f.cash_count_60m', 'count', T('MFS_CASHOUT'), 'cust', 60)
  add('f.cash_max_45m', 'max', T('MFS_CASHOUT'), 'acct', 45)
  add('f.cashouts_10m', 'count', T('MFS_CASHOUT'), 'acct', 10)
  add('f.cp_senders_30m', 'distinct', T('TRANSFER'), 'payee', 30, true, 'none', 'sender')
  add('f.cust_amt_60m', 'sum', T('TRANSFER', 'LOGIN'), 'cust', 60)
  add('f.dev_big_60m', 'count', T('TRANSFER', 'MFS_CASHOUT'), 'dev', 60, false, 'amt_ge_10000')
  add('f.dev_fail_30m', 'count', T('LOGIN'), 'dev', 30, false, 'fail')
  add('f.dev_people_60m', 'distinct', T('LOGIN', 'TRANSFER'), 'dev', 60, false, 'none', 'customer')
  add('f.devices_60m', 'distinct', T('LOGIN'), 'cust', 60, false, 'none', 'device')
  add('f.failed_25m', 'count', T('LOGIN'), 'cust', 25, false, 'fail')
  for (const n of [20, 30, 45, 60]) add(`f.failed_logins_${n}m`, 'count', T('LOGIN'), 'cust', n, false, 'fail')
  add('f.last_memo', 'last', T('TRANSFER'), 'acct', null, false, 'none', 'memo')
  add('f.last_out_memo', 'last', T('TRANSFER', 'MFS_CASHOUT'), 'acct', null, false, 'none', 'memo')
  add('f.last_reset_method', 'last', T('PASSWORD_RESET'), 'cust', null, false, 'none', 'method')
  add('f.mins_since_device_change', 'mins', T('DEVICE_CHANGE'), 'cust', null)
  add('f.mins_since_fail', 'mins', T('LOGIN'), 'cust', null, false, 'fail')
  add('f.mins_since_login', 'mins', T('LOGIN'), 'cust', null, false, 'success')
  add('f.mins_since_out', 'mins', OUT, 'acct', null)
  add('f.mins_since_reset', 'mins', T('PASSWORD_RESET'), 'cust', null)
  add('f.mins_since_sim_swap', 'mins', T('SIM_SWAP'), 'cust', null)
  add('f.new_device', 'last', T('DEVICE_CHANGE'), 'cust', null, false, 'none', 'new_device')
  add('f.out_cnt_60m', 'count', OUT, 'acct', 60)
  for (const n of [10, 15, 20, 25, 30]) add(`f.out_count_${n}m`, 'count', OUT, 'acct', n)
  add('f.out_new_sum_90m', 'sum', T('TRANSFER'), 'acct', 90, false, 'new_payee')
  add('f.out_sum_30m_inc', 'sum', OUT, 'acct', 30, true)
  for (const n of [15, 30, 60, 90]) add(`f.out_sum_${n}m`, 'sum', OUT, 'acct', n)
  add('f.payers_60m', 'distinct', T('TRANSFER'), 'payee', 60, false, 'none', 'sender')
  add('f.senders_15m', 'distinct', T('TRANSFER'), 'payee', 15, true, 'none', 'sender')
  add('f.senders_to_cp_60m', 'distinct', T('TRANSFER'), 'payee', 60, true, 'none', 'sender')
  add('f.small_card_10m', 'count', T('CARD_TXN'), 'card', 10, false, 'amt_le_100')
  add('f.tr_max_60m', 'max', T('TRANSFER'), 'acct', 60)
  return r
}
export const FEATURES: readonly FeatureRow[] = rows()

export const ALL_KEYWORDS: ReadonlySet<string> = new Set([
  ...EVENT_FIELDS, ...BUILTINS, ...FEATURES.map((f) => f.name),
])

/** Prefix for facts a rule mentions on purpose but the table does not define (RL §1.6 item 5).
 *  They are never computed: the evaluator reads them as MISSING, and they are left out of `facts`. */
export const UNDEFINED_PREFIX = 'undefined.'

// ---------- enums (PS §7.4, §7.5) ----------
export const ENUMS: Record<string, readonly string[]> = {
  'event.rail': ['NPSB', 'BEFTN', 'RTGS', 'INTERNAL'],
  'event.entry_mode': ['ONLINE', 'POS'],
  'event.verdict': ['FRAUD', 'LEGIT'],
  'event.customer.segment': ['STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL'],
  'event.customer.age_band': ['18-25', '26-35', '36-45', '46-59', '60+'],
  'event.type': ['ANALYST_VERDICT', 'BENEFICIARY_ADD', 'BILL_PAY', 'CARD_TXN', 'DEVICE_CHANGE', 'LOGIN',
    'MFS_CASHOUT', 'PASSWORD_RESET', 'REMITTANCE_IN', 'RULES_UPDATE', 'SALARY_CREDIT', 'SESSION_END',
    'SESSION_START', 'SIM_SWAP', 'TRANSFER'],
}

/** Compact one-line keyword list, used only in the LLM fallback prompt. */
export function compactKeywordList(): string {
  const lines: string[] = []
  lines.push('Event fields (current event): ' + EVENT_FIELDS.join(', '))
  lines.push('account.balance: what the customer could still spend just before this event')
  lines.push('txn.hour: Dhaka clock hour 0-23 of the event')
  lines.push('txn.geo_is_home: boolean, event geo equals customer home_geo')
  lines.push('txn.amount_pct_of_monthly_avg: amount*100/max(1,avg_monthly_out)')
  lines.push('counterparty.is_new: boolean, transfer to a payee never paid before')
  lines.push('counterparty.first_seen_days: days since the customer first paid this payee')
  lines.push('counterparty.confirmed_fraud: boolean, analysts confirmed this payee as a fraudster')
  lines.push('counterparty.mins_since_beneficiary_add: minutes since the customer last added this payee as a beneficiary')
  for (const f of FEATURES) {
    lines.push(`${f.name}: ${f.agg} of ${f.types.join('/')} by same ${f.key}` +
      (f.window ? ` in ${f.window} min before` : ' (whole night)') +
      (f.inc ? ', current counts' : '') + (f.filter !== 'none' ? `, filter ${f.filter}` : '') +
      (f.field !== 'none' ? `, field ${f.field}` : ''))
  }
  return lines.join('\n')
}
