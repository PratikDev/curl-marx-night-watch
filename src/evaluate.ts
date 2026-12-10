// Rule engine (Rule Language §1.2-§1.4) and the facts echoed in responses (PS §8.2).
// Pure: reads the ruleset and night state, changes nothing.

import {
  MISSING,
  type CompiledRule, type CompiledRuleset, type Condition, type Decision,
  type EvalResult, type FactCtx, type Op, type Scalar,
} from './types.ts'
import { getFact, isKnownFact } from './facts.ts'

// ---------------------------------------------------------------------------
// Leaf operators
// ---------------------------------------------------------------------------

const norm = (s: string) => s.normalize('NFC').toLowerCase()
const sameTypeEq = (a: unknown, b: unknown) => typeof a === typeof b && a === b

/** Compare one fact value with a rule value. Missing, null or wrong type is false
 *  for every operator except is_missing, including neq and not_in. */
export function leaf(v: unknown, op: Op, value: unknown): boolean {
  const absent = v === MISSING || v === null || v === undefined
  if (op === 'is_missing') return absent
  if (absent || typeof v === 'object') return false    // objects/arrays never compare

  switch (op) {
    case 'eq': return sameTypeEq(v, value)
    case 'neq': return typeof v === typeof value && v !== value
    case 'gt': return typeof v === 'number' && typeof value === 'number' && v > value
    case 'gte': return typeof v === 'number' && typeof value === 'number' && v >= value
    case 'lt': return typeof v === 'number' && typeof value === 'number' && v < value
    case 'lte': return typeof v === 'number' && typeof value === 'number' && v <= value
    case 'in': return Array.isArray(value) && value.some(x => sameTypeEq(v, x))
    case 'not_in': return Array.isArray(value) && !value.some(x => sameTypeEq(v, x))
    case 'contains_any': {
      if (typeof v !== 'string' || !Array.isArray(value)) return false
      const hay = norm(v)
      return value.some(x => typeof x === 'string' && hay.includes(norm(x)))
    }
    default: return false
  }
}

// ---------------------------------------------------------------------------
// Conditions
// ---------------------------------------------------------------------------

type Reader = (name: string) => unknown

export function test(c: Condition, read: Reader): boolean {
  if ('fact' in c) return leaf(read(c.fact), c.op, c.value)
  if ('all' in c) return c.all.every(x => test(x, read))   // empty all: true
  if ('any' in c) return c.any.some(x => test(x, read))    // empty any: false
  if ('not' in c) return !test(c.not, read)
  return false
}

/** Every leaf fact name in a condition, depth first, in order. */
function collectFacts(c: Condition, out: string[]): void {
  if ('fact' in c) out.push(c.fact)
  else if ('all' in c) for (const x of c.all) collectFacts(x, out)
  else if ('any' in c) for (const x of c.any) collectFacts(x, out)
  else if ('not' in c) collectFacts(c.not, out)
}

// ---------------------------------------------------------------------------
// Ordering
// ---------------------------------------------------------------------------

/** Compare strings by Unicode code point (not UTF-16 unit). */
function cmpCodePoints(a: string, b: string): number {
  const A = [...a], B = [...b]
  for (let i = 0; i < Math.min(A.length, B.length); i++) {
    const d = A[i].codePointAt(0)! - B[i].codePointAt(0)!
    if (d !== 0) return d
  }
  return A.length - B.length
}

/** Priority ascending, ties by id in code-point order. The compiler already sorts;
 *  sorting again here is cheap and makes the engine safe on its own. */
export function sortRules(rules: readonly CompiledRule[]): CompiledRule[] {
  return [...rules].sort((a, b) => a.priority - b.priority || cmpCodePoints(a.id, b.id))
}

// ---------------------------------------------------------------------------
// combine(): several matched rules -> one decision  [GUESS: the spec is silent]
// ---------------------------------------------------------------------------

const SEVERITY: Record<Decision, number> = { APPROVE: 0, HOLD: 1, DECLINE: 2 }

/** Most severe decision wins. reason_codes: reasons of the matched rules that have
 *  that decision, in match order, without repeats; NONE dropped if a real reason
 *  is also there. matched_rules: every matched rule, in evaluation order.
 *  freeze: final is DECLINE and some matched DECLINE rule freezes (PS §10.2 step 6). */
export function combine(matched: readonly CompiledRule[], rs: CompiledRuleset): Omit<EvalResult, 'facts'> {
  if (matched.length === 0) {
    return { decision: rs.default.decision, reason_codes: [rs.default.reason], matched_rules: [], freeze: false }
  }
  let decision: Decision = 'APPROVE'
  for (const r of matched) if (SEVERITY[r.then.decision] > SEVERITY[decision]) decision = r.then.decision

  let reasons = [...new Set(matched.filter(r => r.then.decision === decision).map(r => r.then.reason as string))]
  if (reasons.length > 1) reasons = reasons.filter(x => x !== 'NONE')

  return {
    decision,
    reason_codes: reasons,
    matched_rules: matched.map(r => r.id),
    freeze: decision === 'DECLINE' && matched.some(r => r.then.decision === 'DECLINE' && r.then.freeze),
  }
}

// ---------------------------------------------------------------------------
// evaluate()
// ---------------------------------------------------------------------------

export function evaluate(rs: CompiledRuleset, ctx: FactCtx): EvalResult {
  const cache = new Map<string, unknown>()
  const read: Reader = name => {
    if (!cache.has(name)) cache.set(name, getFact(name, ctx))
    return cache.get(name)
  }

  const enabled = sortRules(rs.rules).filter(r => r.enabled)

  const matched: CompiledRule[] = []
  for (const r of enabled) {
    if (test(r.when, read)) {
      matched.push(r)
      if (r.stop) break
    }
  }

  // Facts of every enabled rule (also those after a stop), never event.*,
  // only names the keyword table defines; missing -> null.
  const names: string[] = []
  for (const r of enabled) collectFacts(r.when, names)
  const facts: Record<string, Scalar> = {}
  for (const n of names) {
    if (n.startsWith('event.') || !isKnownFact(n) || Object.hasOwn(facts, n)) continue
    const v = read(n)
    facts[n] = v === MISSING || v === undefined || typeof v === 'object' ? null : (v as Scalar)
  }

  return { ...combine(matched, rs), facts }
}
