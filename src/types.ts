// Shared contract (Team Plan §3). Change only after telling the others.

// ---------- values ----------
export const MISSING: unique symbol = Symbol('MISSING')
export type Missing = typeof MISSING
export type Scalar = string | number | boolean | null
export type FactValue = Scalar | Missing          // MISSING is sent as null in facts

// ---------- enums ----------
export type EventType =
  | 'SESSION_START' | 'RULES_UPDATE' | 'SESSION_END'
  | 'LOGIN' | 'SIM_SWAP' | 'DEVICE_CHANGE' | 'PASSWORD_RESET' | 'BENEFICIARY_ADD' | 'ANALYST_VERDICT'
  | 'TRANSFER' | 'MFS_CASHOUT' | 'CARD_TXN' | 'BILL_PAY'
  | 'SALARY_CREDIT' | 'REMITTANCE_IN'
export const MONEY_IN: ReadonlySet<string> = new Set(['SALARY_CREDIT', 'REMITTANCE_IN'])
export const MONEY_OUT: ReadonlySet<string> = new Set(['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'])
export const OUTGOING = MONEY_OUT  // "outgoing payments" in features = these four

export type Decision = 'APPROVE' | 'HOLD' | 'DECLINE'
export type Reason =
  | 'ACCOUNT_TAKEOVER' | 'MULE_ACTIVITY' | 'SOCIAL_ENGINEERING_SCAM'
  | 'CARD_TESTING' | 'DORMANT_REACTIVATION' | 'NONE'
export type SystemCode = 'ACCOUNT_FROZEN' | 'INSUFFICIENT_FUNDS' | 'HOLD_CAPACITY_EXCEEDED'

// ---------- events ----------
export type Event = {
  session_id: string; seq: number; type: EventType; ts: string; received_at: string
  [k: string]: unknown
}

// ---------- rules ----------
export type Op = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'in' | 'not_in' | 'contains_any' | 'is_missing'
export type Condition =
  | { fact: string; op: Op; value?: unknown }
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition }

export interface RawRule { id: string; priority: number; enabled: boolean; text: string }
export interface RawRuleset { version: string; default: { decision: Decision; reason: Reason }; rules: RawRule[] }

export interface CompiledRule {
  id: string; priority: number; enabled: boolean          // copied from JSON
  when: Condition
  then: { decision: Decision; reason: Reason; freeze: boolean }
  stop: boolean
}
export interface CompiledRuleset {
  version: string
  default: { decision: Decision; reason: Reason }
  rules: CompiledRule[]      // ALREADY SORTED: priority asc, then id by code point
}

// ---------- night state (must be JSON-serialisable for DO storage) ----------
export interface HistoryEntry {
  seq: number; type: EventType; t: number   // t = ts in epoch seconds
  ev: Event                                  // the full original event
  decision: string                           // final decision or 'ACK'
}
export interface Hold {
  seq: number; account_id: string; amount: number
  creditTo: string | null                    // INTERNAL payee A- account, else null
  open: boolean
}
export interface StoredResponse { status: number; body: unknown }

export interface NightState {
  config: { night_start: string; night_end: string; hold_capacity_per_hour: number; gap_timeout_ms: number
            accounts: { account_id: string; customer_id: string; balance: number }[] }
  ruleset: CompiledRuleset                   // on SESSION_START compile failure: {version, default, rules: []}
  balances: Record<string, number>           // AVAILABLE balance per A- account
  frozen: string[]
  holds: Record<number, Hold>                // by seq
  holdsUsed: Record<string, number>          // key "YYYY-MM-DDTHH" (Dhaka) -> count
  confirmedFraud: string[]                   // payee account ids
  history: HistoryEntry[]                    // processed events in seq order
  responses: Record<number, StoredResponse>  // by seq, includes 422s
  payloads: Record<number, string>           // canonical payload per processed seq (dup check)
  nextSeq: number                            // next seq the processor wants
  givenUp: number[]                          // seqs skipped by the gap timer
}

// ---------- B's interface ----------
export interface FactCtx {
  ev: Event; t: number                       // current event and its epoch seconds
  state: NightState                          // read-only for B; history excludes current event
}
export interface EvalResult {
  decision: Decision
  reason_codes: string[]
  matched_rules: string[]
  freeze: boolean                            // some matched DECLINE rule has freeze, and final is DECLINE
  facts: Record<string, Scalar>
}
// evaluate.ts:  export function evaluate(rs: CompiledRuleset, ctx: FactCtx): EvalResult
// facts.ts:     export function getFact(name: string, ctx: FactCtx): FactValue

// ---------- C's interface ----------
export class CompileError extends Error {}
// compiler.ts:  export async function compileRuleset(raw: RawRuleset, env: Env): Promise<CompiledRuleset>
//               (throws CompileError; must sort rules; must finish well inside 8 s)
