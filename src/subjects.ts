// Subject matcher (Team Plan §6.3): turns the subject phrase of one leaf of a spoken
// rule into one keyword of the table (Rule Language §2).
//
// Contract with compiler.ts:
//   matchSubject(phrase) -> { fact, op?, value? } | { undefined: name } | null
//   - phrase: the leaf's English. It may still contain the comparator and value
//     ("the amount is 50000 Taka or more"); they are ignored here except where the
//     words themselves are the value.
//   - fact: the keyword.
//   - op/value: only set when the subject words ARE the comparison, in its positive
//     form: plain enum words ("elderly customers" -> eq "ELDERLY", "sent by NPSB or
//     RTGS" -> in ["NPSB","RTGS"], "aged 60 or more" -> eq "60+") and yes/no states
//     ("a payee they have never paid before" -> eq true). The compiler applies any
//     negation ("is not", "none of", "it is not the case that") itself, and an explicit
//     typed value in the text ("the number 1", a quoted string, true/false/null) wins
//     over the value given here.
//   - { undefined }: the phrase clearly names a feature over a window the table does
//     not define (or a score the bank does not have). Use the name as the fact: it is
//     not a keyword, so it reads as missing (Rule Language §1.6 item 5).
//   - null: not recognised, or more than one keyword fits. Hand the rule to the
//     fallback, never guess.

import type { Op, Scalar } from './types.ts'

export type SubjectMatch =
  | { fact: string; op?: Op; value?: Scalar | Scalar[] }
  | { undefined: string }

// ---------------------------------------------------------------------------
// Feature descriptor table: one row per keyword, same facts as src/facts.ts
// ---------------------------------------------------------------------------

type Kind = 'TRANSFER' | 'MFS_CASHOUT' | 'CARD_TXN' | 'BILL_PAY' | 'LOGIN' | 'SIM_SWAP' | 'DEVICE_CHANGE' | 'PASSWORD_RESET'
type Key = 'acct' | 'cust' | 'card' | 'device' | 'payee'
type Agg = 'count' | 'sum' | 'max' | 'distinct' | 'last' | 'minsSince'
type Field = 'agent' | 'account' | 'customer' | 'device' | 'memo' | 'method' | 'newDevice'
type Filter = 'failed' | 'success' | 'big' | 'small' | 'newPayee'

interface Row {
  name: string; types: Kind[]; key: Key; agg: Agg
  window?: number; field?: Field; inc?: boolean; filter?: Filter
}

const OUT: Kind[] = ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY']

export const FEATURE_ROWS: readonly Row[] = [
  { name: 'f.agents_90m', types: ['MFS_CASHOUT'], key: 'acct', window: 90, agg: 'distinct', field: 'agent', inc: true },
  { name: 'f.bills_20m', types: ['BILL_PAY'], key: 'acct', window: 20, agg: 'count' },
  { name: 'f.card_30m', types: ['CARD_TXN'], key: 'card', window: 30, agg: 'count' },
  { name: 'f.card_cnt_5m', types: ['CARD_TXN'], key: 'card', window: 5, agg: 'count' },
  { name: 'f.card_count_10m', types: ['CARD_TXN'], key: 'card', window: 10, agg: 'count' },
  { name: 'f.card_max_120m', types: ['CARD_TXN'], key: 'card', window: 120, agg: 'max', inc: true },
  { name: 'f.card_max_30m', types: ['CARD_TXN'], key: 'card', window: 30, agg: 'max' },
  { name: 'f.card_txn_15m', types: ['CARD_TXN'], key: 'card', window: 15, agg: 'count' },
  { name: 'f.cash_count_60m', types: ['MFS_CASHOUT'], key: 'cust', window: 60, agg: 'count' },
  { name: 'f.cash_max_45m', types: ['MFS_CASHOUT'], key: 'acct', window: 45, agg: 'max' },
  { name: 'f.cashouts_10m', types: ['MFS_CASHOUT'], key: 'acct', window: 10, agg: 'count' },
  { name: 'f.cp_senders_30m', types: ['TRANSFER'], key: 'payee', window: 30, agg: 'distinct', field: 'account', inc: true },
  { name: 'f.cust_amt_60m', types: ['TRANSFER', 'LOGIN'], key: 'cust', window: 60, agg: 'sum' },
  { name: 'f.dev_big_60m', types: ['TRANSFER', 'MFS_CASHOUT'], key: 'device', window: 60, agg: 'count', filter: 'big' },
  { name: 'f.dev_fail_30m', types: ['LOGIN'], key: 'device', window: 30, agg: 'count', filter: 'failed' },
  { name: 'f.dev_people_60m', types: ['LOGIN', 'TRANSFER'], key: 'device', window: 60, agg: 'distinct', field: 'customer' },
  { name: 'f.devices_60m', types: ['LOGIN'], key: 'cust', window: 60, agg: 'distinct', field: 'device' },
  { name: 'f.failed_25m', types: ['LOGIN'], key: 'cust', window: 25, agg: 'count', filter: 'failed' },
  ...[20, 30, 45, 60].map((n): Row =>
    ({ name: `f.failed_logins_${n}m`, types: ['LOGIN'], key: 'cust', window: n, agg: 'count', filter: 'failed' })),
  { name: 'f.last_memo', types: ['TRANSFER'], key: 'acct', agg: 'last', field: 'memo' },
  { name: 'f.last_out_memo', types: ['TRANSFER', 'MFS_CASHOUT'], key: 'acct', agg: 'last', field: 'memo' },
  { name: 'f.last_reset_method', types: ['PASSWORD_RESET'], key: 'cust', agg: 'last', field: 'method' },
  { name: 'f.mins_since_device_change', types: ['DEVICE_CHANGE'], key: 'cust', agg: 'minsSince' },
  { name: 'f.mins_since_fail', types: ['LOGIN'], key: 'cust', agg: 'minsSince', filter: 'failed' },
  { name: 'f.mins_since_login', types: ['LOGIN'], key: 'cust', agg: 'minsSince', filter: 'success' },
  { name: 'f.mins_since_out', types: OUT, key: 'acct', agg: 'minsSince' },
  { name: 'f.mins_since_reset', types: ['PASSWORD_RESET'], key: 'cust', agg: 'minsSince' },
  { name: 'f.mins_since_sim_swap', types: ['SIM_SWAP'], key: 'cust', agg: 'minsSince' },
  { name: 'f.new_device', types: ['DEVICE_CHANGE'], key: 'cust', agg: 'last', field: 'newDevice' },
  { name: 'f.out_cnt_60m', types: OUT, key: 'acct', window: 60, agg: 'count' },
  ...[10, 15, 20, 25, 30].map((n): Row =>
    ({ name: `f.out_count_${n}m`, types: OUT, key: 'acct', window: n, agg: 'count' })),
  { name: 'f.out_new_sum_90m', types: ['TRANSFER'], key: 'acct', window: 90, agg: 'sum', filter: 'newPayee' },
  { name: 'f.out_sum_30m_inc', types: OUT, key: 'acct', window: 30, agg: 'sum', inc: true },
  ...[15, 30, 60, 90].map((n): Row =>
    ({ name: `f.out_sum_${n}m`, types: OUT, key: 'acct', window: n, agg: 'sum' })),
  { name: 'f.payers_60m', types: ['TRANSFER'], key: 'payee', window: 60, agg: 'distinct', field: 'account' },
  { name: 'f.senders_15m', types: ['TRANSFER'], key: 'payee', window: 15, agg: 'distinct', field: 'account', inc: true },
  { name: 'f.senders_to_cp_60m', types: ['TRANSFER'], key: 'payee', window: 60, agg: 'distinct', field: 'account', inc: true },
  { name: 'f.small_card_10m', types: ['CARD_TXN'], key: 'card', window: 10, agg: 'count', filter: 'small' },
  { name: 'f.tr_max_60m', types: ['TRANSFER'], key: 'acct', window: 60, agg: 'max' },
]

// ---------------------------------------------------------------------------
// Text normalisation
// ---------------------------------------------------------------------------

/** Lower case, straight apostrophes, quoted values blanked out (memo words like
 *  "new payee" must never act as cue words), single spaces. */
export function normalise(phrase: string): { t: string; hasQuote: boolean } {
  const s = phrase.normalize('NFC').replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"')
  const hasQuote = /"[^"]*"/.test(s)
  const t = s.replace(/"[^"]*"/g, ' <q> ').toLowerCase().replace(/\s+/g, ' ').trim()
  return { t, hasQuote }
}

// ---------------------------------------------------------------------------
// Attribute detection for features
// ---------------------------------------------------------------------------

const RX = {
  outgoing: /\boutgoing (payments?|transactions?)\b/,
  transfer: /\btransfers?\b|\btransferred\b|\bsent money\b|\bsending money\b/,
  cashout: /\bcash[- ]?outs?\b|\bcashed out\b|\bmfs\b/,
  card: /\bcard (payments?|transactions?|purchases?|charges?|txns?)\b|\b(payments?|charges?|purchases?) (on|with) (the|this|that|a|one|the same) card\b/,
  bill: /\bbills?\b/,
  login: /\blog ?ins?\b|\blogged in\b|\blog in\b|\blogging in\b|\bsign(ed)?[- ]?ins?\b/,
  sim: /\bsim\b/,
  deviceChange: /\bdevice changes?\b|\bchanged (their |the |his |her )?(phone|device)s?\b|\bdevice was changed\b|\bmoved .*to a new device\b|\bswitched (to a new )?(phone|device)s?\b|\bnew device\b|\b(changed|switched|moved) to\b/,
  reset: /\bpassword\b|\bresets?\b/,

  window: /\bthe (?:last |past |previous |preceding )?(\d+) minutes\b(?! ago)/,
  // "60 minutes ago", "since ... minutes", and "60 minutes (or less) before this one" when
  // the number is not a window ("in the 60 minutes before this one").
  minsSince: /\bminutes?\b[^,;]*\b(ago|since)\b|\bsince\b[^,;]*\bminutes?\b|\bminutes? (have |had )?(passed|elapsed)\b|\bhow many minutes\b|\bminutes from\b|(?<!\bthe (?:last |past |previous |preceding )?)\b\d+ minutes (?:or (?:less|more) )?(?:before|earlier|prior)\b/,
  max: /\blargest\b|\bbiggest\b|\bhighest\b|\bmaximum\b|\bmax\b/,
  sum: /\btotal(s|led|ling)?\b|\bsum\b|\badd(s|ed)? up\b|\bcombined\b|\baltogether\b/,
  distinct: /\bdifferent\b|\bdistinct\b|\bunique\b|\bseparate\b/,
  last: /\blatest\b|\bmost recent(ly)?\b|\blast\b|\bprevious\b/,
  countCue: /\bnumber of\b|\bhow many\b|\btimes\b|\bcount\b|\balready\b|\bearlier\b/,

  keyPayee: /\b(same|this|that|the|one) (payee|recipient|receiving account)\b|\bpayee('s)? account\b|\bto the same account\b/,
  keyDevice: /\b(same|this|that|one|a single) (device|phone)\b(?! change)/,
  keyCard: /\b(same|this|that|the|one) card\b/,
  keyAcct: /\b(same|this|that|the|their|customer's) account\b|\baccount (has|had|made|sent)\b/,
  keyCust: /\bcustomer\b|\bthey\b|\btheir\b|\bthem\b|\bperson\b/,

  incNo: /\bnot counting\b|\bexcluding\b|\bthis one (does not|doesn't) count\b|\bwithout (counting )?this one\b/,
  incYes: /\bincluding (this|the current)\b|\b(this|the current) (one|event|payment|transfer|cash-out) (also |too )?(counts|is counted|is included|included|counted)\b|\bcounting this one\b|\bplus this one\b|\b(along|together) with this one\b|\bwith this one (counted|included)\b|\bthis one too\b/,

  failed: /\bfail|\bunsuccessful\b|\bdid not (succeed|work)\b|\bdidn't (succeed|work)\b|\bwrong password\b/,
  success: /\bsucce|\bworked\b/,
  newPayee: /\bnever (been )?paid\b|\bnew payees?\b|\bnot paid before\b|\bha(s|ve)n't paid\b|\bha(s|ve) not paid\b|\bnever sent money to\b|\bfirst[- ]time payees?\b/,
  big: /\b10000( taka)? or more\b|\bat least 10000\b|\b10000 taka\b|\bbig\b/,
  small: /\b100( taka)? or less\b|\bno more than 100\b|\bat most 100\b|\bsmall\b/,

  fAgent: /\bagents?\b/,
  fCustomer: /\b(different|distinct|unique|separate) (customers|people|persons|users|account holders)\b|\b(customers|people) (who|that)\b/,
  fAccount: /\bsenders?\b|\bsending accounts?\b|\baccounts? (that|which|who)? ?(sent|send|sending|paid|pay|paying)\b|\bpayers?\b|\b(different|distinct|unique|separate) accounts\b/,
  fDevice: /\b(different|distinct|unique|separate) (devices|phones)\b/,
  fMemo: /\bmemos?\b|\bnotes?\b|\bmessages?\b/,
  fMethod: /\bmethod\b|\bhow .*reset\b|\breset (by|through|via|using)\b|\b(done|made|carried out) (by|through|via|using)\b|\bthe way\b/,
  fNewDevice: /\bnew device\b|\b(changed|switched|moved) to\b/,
}

interface Detected {
  types: Kind[] | null; window: number | null; agg: Agg | null; key: Key | null
  field: Field | null; inc: boolean | null; filter: Filter | null
}

function detectTypes(t: string): { types: Kind[] | null; rest: string } {
  if (RX.outgoing.test(t)) return { types: [...OUT], rest: t.replace(/\([^)]*\)/g, ' ') }
  const k: Kind[] = []
  if (RX.transfer.test(t)) k.push('TRANSFER')
  if (RX.cashout.test(t)) k.push('MFS_CASHOUT')
  if (RX.card.test(t)) k.push('CARD_TXN')
  if (RX.bill.test(t)) k.push('BILL_PAY')
  if (RX.login.test(t)) k.push('LOGIN')
  if (RX.sim.test(t)) k.push('SIM_SWAP')
  if (RX.deviceChange.test(t)) k.push('DEVICE_CHANGE')
  if (RX.reset.test(t)) k.push('PASSWORD_RESET')
  return { types: k.length ? k : null, rest: t }
}

function detectField(t: string): Field | null {
  if (RX.fMemo.test(t)) return 'memo'
  if (RX.fMethod.test(t)) return 'method'
  if (RX.fAgent.test(t)) return 'agent'
  if (RX.fCustomer.test(t)) return 'customer'
  if (RX.fDevice.test(t)) return 'device'
  if (RX.fAccount.test(t)) return 'account'
  if (RX.fNewDevice.test(t)) return 'newDevice'
  return null
}

/** "before this transfer" names the current event, not a kind of past event. */
const CURRENT = /\b(this|the current) (mfs cash-out|cash-out|card payment|bill payment|transfer|payment|transaction|event)\b/g

function detect(t0: string): Detected {
  const { types, rest: t } = detectTypes(t0.replace(CURRENT, 'this one'))
  const w = RX.window.exec(t)
  const field = detectField(t)

  let agg: Agg | null = null
  if (RX.minsSince.test(t)) agg = 'minsSince'
  else if (RX.max.test(t)) agg = 'max'
  else if (RX.sum.test(t)) agg = 'sum'
  else if (RX.distinct.test(t)) agg = 'distinct'
  else if (RX.last.test(t) && (field === 'memo' || field === 'method' || field === 'newDevice')) agg = 'last'
  else if (field === 'memo' || field === 'method') agg = 'last'

  let key: Key | null = null
  const newPayee = RX.newPayee.test(t)
  if (!newPayee && RX.keyPayee.test(t)) key = 'payee'
  else if (RX.keyDevice.test(t)) key = 'device'
  else if (RX.keyCard.test(t)) key = 'card'
  else if (RX.keyAcct.test(t)) key = 'acct'
  else if (RX.keyCust.test(t)) key = 'cust'

  let filter: Filter | null = null
  if (RX.failed.test(t)) filter = 'failed'
  else if (RX.success.test(t)) filter = 'success'
  else if (newPayee) filter = 'newPayee'
  else if (RX.small.test(t)) filter = 'small'
  else if (RX.big.test(t)) filter = 'big'

  const inc = RX.incNo.test(t) ? false : RX.incYes.test(t) ? true : null

  return { types, window: w ? Number(w[1]) : null, agg, key, field, inc, filter }
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every(x => b.includes(x))

/** Narrow only if something survives (a soft preference). */
function prefer<T>(rows: T[], pred: (r: T) => boolean): T[] {
  const n = rows.filter(pred)
  return n.length ? n : rows
}

function matchFeature(d: Detected): SubjectMatch | null {
  let rows = [...FEATURE_ROWS]

  // Event kinds: exact set first, else rows that cover every kind said.
  if (d.types) {
    const exact = rows.filter(r => sameSet(r.types, d.types!))
    rows = exact.length ? exact : rows.filter(r => d.types!.every(k => r.types.includes(k)))
  }
  if (!rows.length) return null

  // What is measured: count when nothing else is said.
  if (d.agg) rows = rows.filter(r => r.agg === d.agg)
  else rows = prefer(rows, r => r.agg === 'count')
  if (!rows.length) return null

  // Key: device, card and payee are always said; account/customer are a preference.
  if (d.key === 'device' || d.key === 'card' || d.key === 'payee') rows = rows.filter(r => r.key === d.key)
  else {
    rows = prefer(rows, r => r.key === 'acct' || r.key === 'cust')
    if (d.key) rows = prefer(rows, r => r.key === d.key)
  }
  if (!rows.length) return null

  if (d.field) rows = prefer(rows, r => r.field === undefined || r.field === d.field)
  rows = d.filter ? prefer(rows, r => r.filter === d.filter) : prefer(rows, r => r.filter === undefined)

  // Window: a window the table does not have is a deliberately undefined feature.
  if (d.window !== null) {
    const withW = rows.filter(r => r.window === d.window)
    if (!withW.length) {
      const family = rows.find(r => r.window !== undefined)
      if (!family) return null
      return { undefined: `undefined.${family.name.slice(2).replace(/_\d+m(_inc)?$/, '')}_${d.window}m` }
    }
    rows = withW
  } else {
    rows = prefer(rows, r => r.window === undefined)
  }

  rows = d.inc === null ? prefer(rows, r => !r.inc) : rows.filter(r => !!r.inc === d.inc)
  return rows.length === 1 ? { fact: rows[0].name } : null
}

// ---------------------------------------------------------------------------
// Built-in facts and event fields
// ---------------------------------------------------------------------------

const SEGMENTS: [RegExp, string][] = [
  [/\bstudents?\b/, 'STUDENT'], [/\bsalaried\b/, 'SALARIED'], [/\bbusiness(es)?\b/, 'BUSINESS'],
  [/\belderly\b|\bseniors?\b/, 'ELDERLY'], [/\bexpat(riate)?s?\b/, 'EXPAT_FAMILY'], [/\bgeneral\b/, 'GENERAL'],
]
const RAILS: [RegExp, string][] = [
  [/\bnpsb\b/, 'NPSB'], [/\bbeftn\b/, 'BEFTN'], [/\brtgs\b/, 'RTGS'], [/\binternal\b|\bwithin the bank\b|\bsame bank\b/, 'INTERNAL'],
]
const ENTRY: [RegExp, string][] = [
  [/\bonline\b|\binternet\b|\be-?commerce\b/, 'ONLINE'],
  [/\bpoint of sale\b|\bpos\b|\bin person\b|\bin[- ]store\b|\bcard terminal\b/, 'POS'],
]
const TYPES: [RegExp, string][] = [
  [/\bmfs cash[- ]?outs?\b|\bcash[- ]?outs?\b/, 'MFS_CASHOUT'], [/\bcard payments?\b/, 'CARD_TXN'],
  [/\bbill payments?\b/, 'BILL_PAY'], [/\btransfers?\b/, 'TRANSFER'],
  [/\bsalary credits?\b/, 'SALARY_CREDIT'], [/\bremittances?\b/, 'REMITTANCE_IN'],
]

/** Enum words in the order they are said. */
function enumWords(t: string, table: [RegExp, string][]): string[] {
  const hits: [number, string][] = []
  for (const [rx, v] of table) {
    const m = new RegExp(rx.source, 'g')
    let x: RegExpExecArray | null
    while ((x = m.exec(t))) hits.push([x.index, v])
  }
  return [...new Set(hits.sort((a, b) => a[0] - b[0]).map(h => h[1]))]
}

function enumMatch(fact: string, vals: string[]): SubjectMatch {
  if (vals.length === 0) return { fact }
  if (vals.length === 1) return { fact, op: 'eq', value: vals[0] }
  return { fact, op: 'in', value: vals }
}

function ageBands(t: string): string[] {
  const out: string[] = []
  const rx = /\b(18|26|36|46)\s*(?:to|-|and|through)\s*(25|35|45|59)\b|\b60\s*(?:\+|or more|and (?:over|above|older)|or older|plus)/g
  let m: RegExpExecArray | null
  while ((m = rx.exec(t))) out.push(m[1] ? `${m[1]}-${m[2]}` : '60+')
  return [...new Set(out)]
}

const NOT_HOME = /\baway from\b|\boutside\b|\bnot (in|from|at)\b|\bother than\b|\bdifferent (from|than)\b|\belsewhere\b/
const OLD_PAYEE = /\b(already|previously) paid\b|\bpaid (them|this payee|the payee|that payee) before\b|\bknown payee\b|\bexisting payee\b|\bpaid before\b/
const UNDEFINED_THINGS = /\b(risk|fraud|credit|trust) (score|rating|level)\b|\bscore\b/

function matchBuiltinOrField(t: string, hasQuote: boolean): SubjectMatch | null {
  const has = (rx: RegExp) => rx.test(t)

  // ---- built-in facts ----
  if (has(/\bbeneficiar|\bsaved .*payee\b|\badded .*payee\b/) && has(/\bminutes?\b/))
    return { fact: 'counterparty.mins_since_beneficiary_add' }
  if (has(/\bfraudsters?\b|\bconfirmed (as )?(a )?fraud|\bknown fraud/))
    return { fact: 'counterparty.confirmed_fraud', op: 'eq', value: true }
  if (has(/\bfirst (paid|sent)\b|\bfirst payment to\b/) && has(/\bdays?\b/))
    return { fact: 'counterparty.first_seen_days' }
  if (RX.newPayee.test(t) || has(/\bpayee is new\b/))
    return { fact: 'counterparty.is_new', op: 'eq', value: true }
  if (has(OLD_PAYEE)) return { fact: 'counterparty.is_new', op: 'eq', value: false }
  if (has(/\bpercent\b|%|\bper ?cent\b/)) return { fact: 'txn.amount_pct_of_monthly_avg' }
  if (has(/\bhour\b|\bo'?clock\b|\btime of day\b/)) return { fact: 'txn.hour' }
  if (has(/\bbalance\b|\bcould still spend\b|\bcan still spend\b|\bavailable\b/)) return { fact: 'account.balance' }
  if (has(/\bhome\b|\busual (city|district|town|place|area)\b/)) {
    if (hasQuote) return { fact: 'event.customer.home_geo' }
    return { fact: 'txn.geo_is_home', op: 'eq', value: !NOT_HOME.test(t) }
  }

  // ---- event fields ----
  // Rail before event type: "an internal transfer" is about the rail.
  if (has(/\brail\b|\bsent (by|via|over|through)\b/) || enumWords(t, RAILS).length) return enumMatch('event.rail', enumWords(t, RAILS))
  if (has(/\b(the )?event (is|was)\b|\bevent type\b|\btype of (the )?event\b|\bkind of event\b|^(it's|it is|this is) an? /))
    return enumMatch('event.type', enumWords(t, TYPES))
  if (has(/\bsegment\b/) || enumWords(t, SEGMENTS).length) return enumMatch('event.customer.segment', enumWords(t, SEGMENTS))
  if (has(/\bage band\b|\baged?\b|\byears old\b/)) return enumMatch('event.customer.age_band', ageBands(t))
  if (has(/\bentry mode\b/) || enumWords(t, ENTRY).length) return enumMatch('event.entry_mode', enumWords(t, ENTRY))
  if (has(/\b(account (was )?opened|account age|account is \d* ?days old|opened the account)\b/))
    return { fact: 'event.customer.account_age_days' }
  if (has(/\blast active\b|\binactive\b|\bdormant\b|\blast (activity|used)\b|\bsince .*\bactiv/))
    return { fact: 'event.customer.last_active_days' }
  if (has(/\b(average|usual|typical) monthly\b|\bmonthly average\b/)) return { fact: 'event.customer.avg_monthly_out' }
  if (has(/\bmerchant\b/)) {
    if (has(/\bcountry\b|\bbased\b|\blocated\b/)) return { fact: 'event.merchant.country' }
    if (has(/\bcategory\b|\bsells?\b|\bkind\b|\btype\b/)) return { fact: 'event.merchant.category' }
    return { fact: 'event.merchant.id' }
  }
  if (has(/\bbiller\b|\b(kind|type|category) of bill\b|\bbill (category|type|kind)\b/)) return { fact: 'event.biller_category' }
  // Beneficiary add fields: before the payee block, since "saved payee" says payee.
  if (has(/\bbeneficiar|\bsaved\b.*\bpayee\b|\bpayee\b.*\bsaved\b/)) {
    if (has(/\bbank\b/)) return { fact: 'event.beneficiary.bank' }
    if (has(/\bname\b|\bcalled\b/)) return { fact: 'event.beneficiary.name' }
    return { fact: 'event.beneficiary.account_id' }
  }
  if (has(/\b(payee|recipient|counterparty)('s)?\b/)) {
    if (has(/\bbank\b/)) return { fact: 'event.counterparty.bank' }
    if (has(/\bname\b|\bcalled\b/)) return { fact: 'event.counterparty.name' }
    if (has(/\bfirst (paid|seen)\b|\bdate\b/)) return { fact: 'event.counterparty.first_seen' }
    if (has(/\baccount\b/)) return { fact: 'event.counterparty.account_id' }
  }
  if (has(/\bmemo\b|\bnote\b|\bmessage\b/)) return { fact: 'event.memo' }
  if (has(/\bagent\b/)) return { fact: 'event.agent_id' }
  if (has(/\bcard (id|number)\b|\bthe card (used )?is\b/)) return { fact: 'event.card_id' }
  if (has(/\breset method\b|\bmethod\b|\breset (by|through|via|using)\b/)) return { fact: 'event.method' }
  if (has(/\bremittance\b|\bsource country\b|\bsent from abroad\b|\bcame from\b/)) return { fact: 'event.source_country' }
  if (has(/\bsalary\b|\bemployer\b/)) return { fact: 'event.source' }
  if (has(/\bref(erenced)?[ _-]?seq\b|\bverdict (is )?about\b|\breferenced event\b/)) return { fact: 'event.ref_seq' }
  if (has(/\bverdict\b/)) return { fact: 'event.verdict' }
  if (has(/\blog ?in\b|\blog ?on\b/) && has(/\bsucce|\bworked\b|\bfail|\bunsuccessful\b|\bdid(n't| not) work\b/))
    return { fact: 'event.success', op: 'eq', value: !has(/\bfail|\bunsuccessful\b|\bdid(n't| not) work\b/) }
  if (has(/\b(old|previous|former|original) (device|phone)\b|\bchanged from\b/)) return { fact: 'event.old_device_id' }
  if (has(/\bnew (device|phone)\b|\bchanged to\b|\bswitched to\b/)) return { fact: 'event.new_device_id' }
  if (has(/\bdevice\b|\bphone\b/)) return { fact: 'event.device_id' }
  if (has(/\bcustomer (id|number)\b/)) return { fact: 'event.customer.id' }
  if (has(/\baccount (id|number)\b/)) return { fact: 'event.account_id' }
  if (has(/\bcity\b|\bdistrict\b|\bplace\b|\blocation\b|\bgeo\b|\bmade (in|from)\b|\bwhere\b/)) return { fact: 'event.geo' }
  if (has(/\bamount\b|\btaka\b|\bhow much\b/)) return { fact: 'event.amount' }
  return null
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** Is this phrase about the night's history (a feature) rather than the current event? */
function isFeaturePhrase(t: string, d: Detected): boolean {
  if (d.window !== null || d.agg === 'minsSince') return true
  if (d.agg === 'last' && RX.last.test(t)) return true
  if (!d.types) return false
  return d.agg !== null || RX.countCue.test(t)
}

export function matchSubject(phrase: string): SubjectMatch | null {
  const { t, hasQuote } = normalise(phrase)
  if (!t) return null

  // Payee-added-as-beneficiary minutes is a built-in, even though it says "minutes ago".
  if (/\bbeneficiar|\bsaved .*payee\b|\badded .*payee\b/.test(t) && /\bminutes?\b/.test(t))
    return { fact: 'counterparty.mins_since_beneficiary_add' }

  const d = detect(t)
  if (isFeaturePhrase(t, d)) return matchFeature(d)

  // Scores and risk levels the bank does not have: checked before the field lexicon,
  // so "the device's risk level" does not read as the device id.
  if (UNDEFINED_THINGS.test(t)) return { undefined: `undefined.${t.match(UNDEFINED_THINGS)![0].replace(/\W+/g, '_')}` }
  return matchBuiltinOrField(t, hasQuote)
}
