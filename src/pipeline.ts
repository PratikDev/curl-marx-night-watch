// What one event does to its night: rulesets (RL §1.8, plan §10.1), verdicts (PS §10.4)
// and the money pipeline (PS §10.2). Events arrive here in seq order, already validated.
import { compileRuleset } from './compiler.ts'
import { evaluate } from './evaluate.ts'
import { toEpoch } from './time.ts'
import {
  CompileError, MONEY_IN, MONEY_OUT,
  type CompiledRuleset, type Event, type NightState, type RawRuleset, type StoredResponse,
} from './types.ts'

const ACK = { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] }
const ok = (body: object): StoredResponse => ({ status: 200, body })
const COMPILATION_FAILED: StoredResponse = { status: 422, body: { error: 'COMPILATION_FAILED' } }

type Config = NightState['config']
// Field views of validated events (validate.ts checked every one of these, PS §7.3)
type StartFields = { config: Config & { rules: RawRuleset } }
type MoneyFields = { account_id: string; amount: number; rail?: string; counterparty?: { account_id: string } }
type VerdictFields = { ref_seq: number; verdict: 'FRAUD' | 'LEGIT' }

/** Compile a ruleset. Only a malformed ruleset shape throws (plan §10.1); it then gets the 422 of RL §1.8. */
async function compile(raw: RawRuleset, env: unknown, previous: CompiledRuleset | null): Promise<CompiledRuleset | null> {
  try {
    return await compileRuleset(raw, env, previous)
  } catch (e) {
    if (e instanceof CompileError) return null
    throw e
  }
}

/** SESSION_START: a new night. A failed compile leaves no rules, so every decision is the default (RL §1.8). */
async function startNight(ev: Event & StartFields, env: unknown): Promise<{ state: NightState; response: StoredResponse }> {
  const { night_start, night_end, hold_capacity_per_hour, gap_timeout_ms, accounts, rules } = ev.config
  const compiled = await compile(rules, env, null)
  const state: NightState = {
    config: { night_start, night_end, hold_capacity_per_hour, gap_timeout_ms, accounts },
    ruleset: compiled ?? { version: rules.version, default: rules.default, rules: [] },
    balances: Object.fromEntries(accounts.map((a) => [a.account_id, a.balance])),
    frozen: [], holds: {}, holdsUsed: {}, confirmedFraud: [],
    history: [], responses: {}, payloads: {},
    nextSeq: ev.seq, givenUp: [],
  }
  return { state, response: compiled ? ok(ACK) : COMPILATION_FAILED }
}

/** RULES_UPDATE replaces the whole ruleset; a failed compile keeps the previous one (RL §1.8). */
async function updateRules(state: NightState, ev: Event, env: unknown): Promise<StoredResponse> {
  const compiled = await compile(ev.rules as RawRuleset, env, state.ruleset)
  if (!compiled) return COMPILATION_FAILED
  state.ruleset = compiled
  return ok(ACK)
}

// PS §10.4
function applyVerdict(state: NightState, ev: Event & VerdictFields): StoredResponse {
  const hold = state.holds[ev.ref_seq]
  if (hold?.open) {
    hold.open = false
    if (ev.verdict === 'FRAUD') state.balances[hold.account_id] += hold.amount // released
    else if (hold.creditTo) state.balances[hold.creditTo] += hold.amount // captured; INTERNAL payee credited
  }
  if (ev.verdict === 'FRAUD') {
    // The payee is a confirmed fraudster whatever we decided about that transfer
    const ref = state.history.find((h) => h.seq === ev.ref_seq)
    const payee = ref?.type === 'TRANSFER' ? (ref.ev as Event & MoneyFields).counterparty?.account_id : undefined
    if (payee !== undefined && !state.confirmedFraud.includes(payee)) state.confirmedFraud.push(payee)
  }
  return ok(ACK)
}

function moneyBody(
  decision: string, reason_codes: string[], matched_rules: string[], actions: object[],
  balance_after: number, facts: object, explanation: string,
) {
  return { decision, reason_codes, matched_rules, actions, balance_after, facts, explanation }
}

// PS §10.2 steps 1 to 7
function applyMoney(state: NightState, ev: Event & MoneyFields): StoredResponse {
  const { account_id: acct, amount } = ev
  const { balances } = state

  if (MONEY_IN.has(ev.type)) {
    balances[acct] += amount // even into a frozen account (PS §10.1)
    return ok(moneyBody('APPROVE', ['NONE'], [], [], balances[acct], {}, `APPROVE: ${amount} credited to ${acct}.`))
  }
  if (state.frozen.includes(acct)) {
    return ok(moneyBody('DECLINE', ['ACCOUNT_FROZEN'], [], [], balances[acct], {}, `DECLINE: ${acct} is frozen.`))
  }
  if (balances[acct] < amount) {
    return ok(moneyBody('DECLINE', ['INSUFFICIENT_FUNDS'], [], [], balances[acct], {},
      `DECLINE: available ${balances[acct]} is lower than ${amount}.`))
  }

  const r = evaluate(state.ruleset, { ev, t: toEpoch(ev.ts), state })
  let decision: string = r.decision
  let reasons = r.reason_codes

  if (decision === 'HOLD') {
    const hour = ev.ts.slice(0, 13) // "YYYY-MM-DDTHH": the Dhaka hour the event happened in (PS §10.3)
    const used = state.holdsUsed[hour] ?? 0
    if (used >= state.config.hold_capacity_per_hour) {
      decision = 'APPROVE'
      reasons = ['HOLD_CAPACITY_EXCEEDED'] // matched_rules stays (PS §10.2 step 5)
    } else {
      state.holdsUsed[hour] = used + 1
    }
  }

  const actions: object[] = []
  if (decision === 'DECLINE' && r.freeze) {
    actions.push({ type: 'FREEZE', account_id: acct })
    if (!state.frozen.includes(acct)) state.frozen.push(acct)
  }

  const internalPayee = ev.rail === 'INTERNAL' ? (ev.counterparty?.account_id ?? null) : null
  if (decision === 'APPROVE') {
    balances[acct] -= amount
    if (internalPayee) balances[internalPayee] += amount // credited at once, even if frozen (PS §10.1)
  } else if (decision === 'HOLD') {
    balances[acct] -= amount // reserved until a verdict
    state.holds[ev.seq] = { seq: ev.seq, account_id: acct, amount, creditTo: internalPayee, open: true }
  }

  const facts = Object.entries(r.facts).map(([k, v]) => `${k}=${v}`).join(', ')
  const by = r.matched_rules.length ? r.matched_rules.join(', ') : 'default'
  const explanation = `${decision} by ${by} (${reasons.join(', ')})${facts ? `; facts: ${facts}` : ''}.`
  return ok(moneyBody(decision, reasons, r.matched_rules, actions, balances[acct], r.facts, explanation))
}

async function respond(state: NightState, ev: Event, env: unknown): Promise<StoredResponse> {
  switch (ev.type) {
    case 'RULES_UPDATE':
      return updateRules(state, ev, env)
    case 'ANALYST_VERDICT':
      return applyVerdict(state, ev as Event & VerdictFields)
    default:
      if (MONEY_IN.has(ev.type) || MONEY_OUT.has(ev.type)) return applyMoney(state, ev as Event & MoneyFields)
      // [GUESS] a second SESSION_START in a live night is only ACKed; the spec has exactly one, at seq 1
      return ok(ACK)
  }
}

/**
 * Process one event in order. `state` is null only for the night's SESSION_START.
 * Appends the event to the history after answering, so features only see earlier events (RL §1.6 item 1).
 */
export async function handle(
  state: NightState | null, ev: Event, env?: unknown,
): Promise<{ state: NightState; response: StoredResponse }> {
  let night: NightState
  let response: StoredResponse
  if (state === null) ({ state: night, response } = await startNight(ev as Event & StartFields, env))
  else [night, response] = [state, await respond(state, ev, env)]

  const body = response.body as { decision?: string }
  night.history.push({ seq: ev.seq, type: ev.type, t: toEpoch(ev.ts), ev, decision: body.decision ?? 'ACK' })
  return { state: night, response }
}
