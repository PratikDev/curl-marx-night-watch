// Puts one night's deliveries back in seq order, one event at a time, and answers
// duplicates, stale and unknown deliveries (PS §6, §6.2, §8.4; plan §4.2, §4.3).
import { handle } from './pipeline.ts'
import { MONEY_IN, MONEY_OUT, type Event, type NightState, type StoredResponse } from './types.ts'

const error = (status: number, code: string): StoredResponse => ({ status, body: { error: code } })
const UNKNOWN_SESSION = error(400, 'UNKNOWN_SESSION')
const UNKNOWN_ACCOUNT = error(400, 'UNKNOWN_ACCOUNT')
const PAYLOAD_MISMATCH = error(409, 'PAYLOAD_MISMATCH')
const STALE_SEQ = error(409, 'STALE_SEQ')

/** Key-sorted JSON of an event, without received_at: two deliveries of one seq compare equal on it. */
export function canonical(ev: Event): string {
  // [GUESS] a redelivery may carry a new received_at; nothing ever reads it (PS §7.2), so it is not compared
  const { received_at: _, ...rest } = ev
  return JSON.stringify(rest, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v)
}

function hasUnknownAccount(state: NightState, ev: Event): boolean {
  if (!MONEY_IN.has(ev.type) && !MONEY_OUT.has(ev.type)) return false
  const known = (id: unknown) => state.config.accounts.some((a) => a.account_id === id)
  const cp = (ev.counterparty as { account_id?: unknown } | undefined)?.account_id
  return !known(ev.account_id) || (ev.rail === 'INTERNAL' && !known(cp))
}

interface Waiting {
  ev: Event
  payload: string
  done: Promise<StoredResponse>
  resolve: (r: StoredResponse) => void
  reject: (e: unknown) => void
}

export interface SequencerOptions {
  env?: unknown
  /** Called after every state change: `seq` is the event just processed, or null when a seq was given up. */
  persist?: (state: NightState, seq: number | null) => void
}

export class Sequencer {
  private waiting = new Map<number, Waiting>()
  private running = false
  private timer: ReturnType<typeof setTimeout> | undefined
  state: NightState | null
  private options: SequencerOptions

  constructor(state: NightState | null, options: SequencerOptions = {}) {
    this.state = state
    this.options = options
  }

  /** Answer one validated delivery. Resolves when its turn in the night has come and gone. */
  intake(ev: Event): Promise<StoredResponse> {
    const { state } = this
    const payload = canonical(ev)

    // A duplicate gets exactly the first answer, even after the rules changed (PS §6)
    if (state && Object.hasOwn(state.responses, ev.seq)) {
      return Promise.resolve(state.payloads[ev.seq] === payload ? state.responses[ev.seq] : PAYLOAD_MISMATCH)
    }
    const queued = this.waiting.get(ev.seq)
    if (queued) return queued.payload === payload ? queued.done : Promise.resolve(PAYLOAD_MISMATCH)

    if (!state) {
      // Only a SESSION_START opens a night, and only one may be waiting
      const starting = [...this.waiting.values()].some((w) => w.ev.type === 'SESSION_START')
      if (ev.type !== 'SESSION_START' || starting) return Promise.resolve(UNKNOWN_SESSION)
    } else {
      if (ev.seq < state.nextSeq) return Promise.resolve(STALE_SEQ) // its slot was given up
      if (hasUnknownAccount(state, ev)) return Promise.resolve(UNKNOWN_ACCOUNT) // 400: stores nothing
    }

    let resolve!: (r: StoredResponse) => void
    let reject!: (e: unknown) => void
    const done = new Promise<StoredResponse>((res, rej) => { resolve = res; reject = rej })
    this.waiting.set(ev.seq, { ev, payload, done, resolve, reject })
    void this.pump()
    return done
  }

  /** The seq that must be processed next: the night's next seq, or the waiting SESSION_START. */
  private next(): Waiting | undefined {
    if (this.state) return this.waiting.get(this.state.nextSeq)
    return [...this.waiting.values()].find((w) => w.ev.type === 'SESSION_START')
  }

  // Processes waiting events strictly one at a time: other requests may arrive while an event awaits.
  private async pump(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      for (let w = this.next(); w; w = this.next()) {
        this.clearTimer() // progress: a new gap starts its own clock
        try {
          const { state, response } = await handle(this.state, w.ev, this.options.env)
          state.responses[w.ev.seq] = response
          state.payloads[w.ev.seq] = w.payload
          state.nextSeq = w.ev.seq + 1
          this.state = state
          this.options.persist?.(state, w.ev.seq)
          w.resolve(response)
        } catch (e) {
          w.reject(e) // a bug, not a spec case: the request fails and the gap timer moves past this seq
        } finally {
          // Only now: a duplicate that arrives while the event is processed must find it and share its answer
          this.waiting.delete(w.ev.seq)
        }
      }
      this.armTimer()
    } finally {
      this.running = false
    }
  }

  // [GUESS] the gap clock starts when a later seq is first left waiting (plan §4.3)
  private armTimer(): void {
    const { state } = this
    if (!state || this.timer !== undefined || this.waiting.size === 0) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      // [GUESS] give up the whole run of missing seqs at once, so a run of lost events costs one
      // gap_timeout_ms, not one per event (plan §4.3). Nothing still missing now can arrive in time:
      // a wave is staggered by at most 100 ms, and a late copy comes 4 s after its slot (PS §6.2).
      const lowestWaiting = Math.min(...this.waiting.keys())
      if (state.nextSeq < lowestWaiting) {
        for (let seq = state.nextSeq; seq < lowestWaiting; seq++) state.givenUp.push(seq)
        state.nextSeq = lowestWaiting // never waits forever for a lost event (PS §3)
        this.options.persist?.(state, null)
      }
      void this.pump()
    }, state.config.gap_timeout_ms)
  }

  private clearTimer(): void {
    clearTimeout(this.timer)
    this.timer = undefined
  }
}
