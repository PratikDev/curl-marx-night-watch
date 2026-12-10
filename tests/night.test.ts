import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Sequencer } from '../src/sequencer.ts'
import type { CompiledRuleset, Decision, Event, StoredResponse } from '../src/types.ts'

type Delivery = { event: Event; wave: string; status: number; body: Record<string, unknown> }
const night0: { waves: { kind: string; order: number[] }[]; deliveries: Delivery[] } = JSON.parse(
  readFileSync(new URL('../docs/Night_Watch_Night_0.json', import.meta.url), 'utf8'),
)

const withoutExplanation = ({ status, body }: StoredResponse) => {
  const { explanation: _, ...rest } = body as Record<string, unknown>
  return { status, body: rest }
}

test('Night 0 replays exactly, including the out-of-order wave', async () => {
  const night = new Sequencer(null)
  const { deliveries } = night0
  const send = (d: Delivery) => night.intake(structuredClone(d.event)).then((r) => [d, r] as const)

  const results: (readonly [Delivery, StoredResponse])[] = []
  for (let i = 0; i < deliveries.length; i++) {
    if (deliveries[i].wave !== 'ooo') {
      results.push(await send(deliveries[i]))
      continue
    }
    // The grader sends a wave's seqs in waves[].order, a few ms apart (PS §14)
    const wave = deliveries.slice(i).filter((d) => d.wave === 'ooo')
    const order = night0.waves.find((w) => w.kind === 'ooo')!.order
    const sent = order.map((seq) => send(wave.find((d) => d.event.seq === seq)!))
    results.push(...(await Promise.all(sent)))
    i += wave.length - 1
  }

  for (const [d, r] of results) {
    assert.deepEqual(withoutExplanation(r), withoutExplanation({ status: d.status, body: d.body }), `seq ${d.event.seq}`)
  }
})

// ---- synthetic nights ----
const CUSTOMER = {
  id: 'C-1', segment: 'SALARIED', age_band: '26-35', account_age_days: 1000,
  last_active_days: 1, avg_monthly_out: 30000, home_geo: 'Rajshahi',
}
const ts = (minute: number) => `2026-12-10T22:${String(minute).padStart(2, '0')}:00+06:00`
const ev = (seq: number, type: string, extra: Record<string, unknown> = {}): Event =>
  ({ session_id: 'S-T', seq, type, ts: ts(seq), received_at: ts(seq), ...extra }) as Event
const transfer = (seq: number, amount: number, extra: Record<string, unknown> = {}) => ev(seq, 'TRANSFER', {
  customer: CUSTOMER, account_id: 'A-1', amount, rail: 'NPSB', device_id: 'D-1', geo: 'Dhaka',
  counterparty: { account_id: 'X-9', bank: 'B', name: 'N', first_seen: null }, ...extra,
})
const internal = (seq: number, amount: number) =>
  transfer(seq, amount, { rail: 'INTERNAL', counterparty: { account_id: 'A-2', bank: 'B', name: 'N', first_seen: null } })
const salary = (seq: number, amount: number) =>
  ev(seq, 'SALARY_CREDIT', { customer: CUSTOMER, account_id: 'A-1', amount, source: 'ACME' })
const verdict = (seq: number, ref_seq: number, v: 'FRAUD' | 'LEGIT') => ev(seq, 'ANALYST_VERDICT', { ref_seq, verdict: v })

/** A started night: A-1 holds 1000, A-2 holds 0, no rules, the given default decision. */
async function startNight(decision: Decision = 'APPROVE', opts: { cap?: number; gap?: number } = {}) {
  const night = new Sequencer(null)
  const start = ev(1, 'SESSION_START', {
    config: {
      night_start: ts(0), night_end: ts(59), hold_capacity_per_hour: opts.cap ?? 5, gap_timeout_ms: opts.gap ?? 40,
      accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 1000 }, { account_id: 'A-2', customer_id: 'C-2', balance: 0 }],
      rules: { version: 'T', default: { decision, reason: 'NONE' }, rules: [] },
    },
  })
  assert.equal((await night.intake(start)).status, 200)
  return night
}
const bodyOf = async (p: Promise<StoredResponse>) => (await p).body as Record<string, unknown>
const balances = (night: Sequencer) => night.state!.balances

/** A ruleset that always matches with this outcome (bypasses the compiler, which has its own tests). */
const always = (decision: Decision, freeze = false): CompiledRuleset => ({
  version: 'T', default: { decision: 'APPROVE', reason: 'NONE' },
  rules: [{ id: 'R-1', priority: 1, enabled: true, when: { all: [] }, then: { decision, reason: 'MULE_ACTIVITY', freeze }, stop: true }],
})

test('events before SESSION_START are an unknown session', async () => {
  const r = await new Sequencer(null).intake(transfer(2, 10))
  assert.deepEqual(r, { status: 400, body: { error: 'UNKNOWN_SESSION' } })
})

test('unknown account is a 400 that does not take the seq turn', async () => {
  const night = await startNight()
  assert.deepEqual(await night.intake(transfer(2, 10, { account_id: 'A-404' })), { status: 400, body: { error: 'UNKNOWN_ACCOUNT' } })
  const internalToStranger = transfer(2, 10, { rail: 'INTERNAL', counterparty: { account_id: 'A-404', bank: 'B', name: 'N', first_seen: null } })
  assert.equal((await night.intake(internalToStranger)).status, 400)
  assert.equal((await bodyOf(night.intake(transfer(2, 10)))).decision, 'APPROVE')
})

test('a duplicate repeats the first answer, even after the rules change', async () => {
  const night = await startNight()
  const first = await night.intake(transfer(2, 100))
  night.state!.ruleset = always('DECLINE')
  assert.deepEqual(await night.intake(transfer(2, 100)), first)
  assert.equal(balances(night)['A-1'], 900, 'the duplicate moved no money')
})

test('same seq with a different payload is a mismatch; received_at alone is not', async () => {
  const night = await startNight()
  await night.intake(transfer(2, 100))
  assert.deepEqual(await night.intake(transfer(2, 999)), { status: 409, body: { error: 'PAYLOAD_MISMATCH' } })
  assert.equal((await night.intake({ ...transfer(2, 100), received_at: ts(30) })).status, 200)
})

test('out-of-order events wait for their turn; a duplicate of a waiting event shares its answer', async () => {
  const night = await startNight()
  const later = night.intake(transfer(3, 100))
  const laterAgain = night.intake(transfer(3, 100))
  const earlier = night.intake(salary(2, 500))
  assert.equal((await bodyOf(earlier)).balance_after, 1500)
  assert.equal((await bodyOf(later)).balance_after, 1400, 'seq 3 ran after seq 2')
  assert.deepEqual(await laterAgain, await later)
})

/** Fails instead of hanging when a request never gets its answer. */
const answered = (p: Promise<StoredResponse>) =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('request hung')), 500))])

test('a duplicate that arrives while its original is processed shares its answer', async () => {
  const night = await startNight('APPROVE', { gap: 30 })
  const first = night.intake(transfer(2, 100))
  const again = night.intake(transfer(2, 100)) // same tick: the original is mid-processing
  assert.deepEqual(await answered(again), await first)
  assert.equal(balances(night)['A-1'], 900, 'processed once')
  await new Promise((r) => setTimeout(r, 60)) // past the gap timeout
  assert.deepEqual(night.state!.givenUp, [], 'no seq given up: nothing is missing')
})

test('a duplicate SESSION_START that arrives while the first is processed shares its answer', async () => {
  const night = new Sequencer(null)
  const start = ev(1, 'SESSION_START', {
    config: {
      night_start: ts(0), night_end: ts(59), hold_capacity_per_hour: 5, gap_timeout_ms: 30,
      accounts: [], rules: { version: 'T', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] },
    },
  })
  const [a, b] = [night.intake(start), night.intake(structuredClone(start))]
  assert.deepEqual(await answered(b), await a)
  assert.equal(night.state!.history.length, 1, 'the night started once')
})

test('a lost event is given up after the gap timeout; its late copy is stale', async () => {
  const night = await startNight('APPROVE', { gap: 30 })
  const t0 = Date.now()
  assert.equal((await bodyOf(night.intake(transfer(3, 100)))).balance_after, 900)
  assert.ok(Date.now() - t0 >= 25, 'waited for the gap timeout')
  assert.deepEqual(night.state!.givenUp, [2])
  assert.deepEqual(await night.intake(salary(2, 500)), { status: 409, body: { error: 'STALE_SEQ' } })
})

test('a run of lost events is given up in one gap timeout, not one per event', async () => {
  const night = await startNight('APPROVE', { gap: 100 })
  const t0 = Date.now()
  assert.equal((await bodyOf(night.intake(transfer(6, 100)))).balance_after, 900)
  const waited = Date.now() - t0
  assert.ok(waited >= 90 && waited < 200, `waited ${waited} ms: one gap, not four`)
  assert.deepEqual(night.state!.givenUp, [2, 3, 4, 5])
  for (const seq of [2, 3, 4, 5]) {
    assert.deepEqual(await night.intake(salary(seq, 1)), { status: 409, body: { error: 'STALE_SEQ' } })
  }
})

test('a missing seq between two waiting ones is given up alone; the waiting ones run in order', async () => {
  const night = await startNight('APPROVE', { gap: 30 })
  const [b, a] = [night.intake(transfer(4, 100)), night.intake(transfer(2, 100))]
  assert.equal((await bodyOf(a)).balance_after, 900)
  assert.equal((await bodyOf(b)).balance_after, 800)
  assert.deepEqual(night.state!.givenUp, [3])
})

test('insufficient funds declines without touching the balance; an equal balance passes', async () => {
  const night = await startNight()
  const r = await bodyOf(night.intake(transfer(2, 1001)))
  assert.deepEqual([r.decision, r.reason_codes, r.balance_after], ['DECLINE', ['INSUFFICIENT_FUNDS'], 1000])
  assert.equal((await bodyOf(night.intake(transfer(3, 1000)))).decision, 'APPROVE')
})

test('a freezing decline freezes the account; later debits are declined, credits still land', async () => {
  const night = await startNight()
  night.state!.ruleset = always('DECLINE', true)
  const r = await bodyOf(night.intake(transfer(2, 100)))
  assert.deepEqual(r.actions, [{ type: 'FREEZE', account_id: 'A-1' }])
  night.state!.ruleset = always('APPROVE')
  const frozen = await bodyOf(night.intake(transfer(3, 100)))
  assert.deepEqual([frozen.decision, frozen.reason_codes, frozen.matched_rules], ['DECLINE', ['ACCOUNT_FROZEN'], []])
  assert.equal((await bodyOf(night.intake(salary(4, 50)))).balance_after, 1050)
})

test('holds reserve money; capacity per hour turns extra holds into approvals', async () => {
  const night = await startNight('HOLD', { cap: 1 })
  const held = await bodyOf(night.intake(transfer(2, 100)))
  assert.deepEqual([held.decision, held.balance_after], ['HOLD', 900])
  const over = await bodyOf(night.intake(transfer(3, 100)))
  assert.deepEqual([over.decision, over.reason_codes], ['APPROVE', ['HOLD_CAPACITY_EXCEEDED']])
  assert.equal(over.balance_after, 800)
})

test('FRAUD releases a hold and confirms the payee; LEGIT on an INTERNAL hold credits the payee', async () => {
  const night = await startNight('HOLD')
  await night.intake(transfer(2, 100))
  await night.intake(internal(3, 200))
  assert.deepEqual([balances(night)['A-1'], balances(night)['A-2']], [700, 0])

  await night.intake(verdict(4, 2, 'FRAUD'))
  assert.equal(balances(night)['A-1'], 800, 'released')
  assert.deepEqual(night.state!.confirmedFraud, ['X-9'])

  await night.intake(verdict(5, 3, 'LEGIT'))
  assert.deepEqual([balances(night)['A-1'], balances(night)['A-2']], [800, 200], 'captured and credited')

  await night.intake(verdict(6, 2, 'LEGIT'))
  assert.equal(balances(night)['A-1'], 800, 'a resolved hold has no second effect')
})

test('an approved INTERNAL transfer credits the payee at once', async () => {
  const night = await startNight()
  await night.intake(internal(2, 300))
  assert.deepEqual([balances(night)['A-1'], balances(night)['A-2']], [700, 300])
})

test('a burst of 30 debits on one account, delivered in reverse, never overdraws', async () => {
  const night = await startNight()
  const seqs = Array.from({ length: 30 }, (_, i) => i + 2).reverse()
  const replies = await Promise.all(seqs.map((s) => bodyOf(night.intake(transfer(s, 100)))))
  assert.equal(replies.filter((r) => r.decision === 'APPROVE').length, 10)
  assert.equal(balances(night)['A-1'], 0)
})
