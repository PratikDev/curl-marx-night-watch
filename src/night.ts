import { DurableObject } from 'cloudflare:workers'
import { Sequencer } from './sequencer.ts'
import type { Event, HistoryEntry, NightState, StoredResponse } from './types.ts'

export type Reply = StoredResponse

// Storage layout (plan §4.6): "s" holds the small fields, "e:<seq>" one processed event each.
type Small = Omit<NightState, 'history' | 'responses' | 'payloads'>
interface Row { entry: HistoryEntry; response: StoredResponse; payload: string }
const rowKey = (seq: number) => `e:${String(seq).padStart(9, '0')}` // zero-padded: list() sorts keys as text

// One instance per session_id, so nights are isolated and each night's events meet in one place (PS §6).
export class Night extends DurableObject<Env> {
  private night: Sequencer

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.night = new Sequencer(null, { env, persist: (state, seq) => this.save(state, seq) })
    // Requests wait until the night is reloaded, e.g. after the object was evicted between events
    void ctx.blockConcurrencyWhile(async () => {
      this.night.state = await this.load()
    })
  }

  async decide(ev: Record<string, unknown>): Promise<Reply> {
    return this.night.intake(ev as Event) // validated in index.ts before it got here
  }

  private save(state: NightState, seq: number | null): void {
    const { history, responses, payloads, ...small } = state
    const put: Record<string, Small | Row> = { s: small }
    if (seq !== null) {
      const entry = history.findLast((h) => h.seq === seq)
      if (entry) put[rowKey(seq)] = { entry, response: responses[seq], payload: payloads[seq] }
    }
    // Not awaited: the runtime holds the response until the write is durable
    void this.ctx.storage.put(put)
  }

  private async load(): Promise<NightState | null> {
    const small = await this.ctx.storage.get<Small>('s')
    if (!small) return null
    const state: NightState = { ...small, history: [], responses: {}, payloads: {} }
    for (const { entry, response, payload } of (await this.ctx.storage.list<Row>({ prefix: 'e:' })).values()) {
      state.history.push(entry)
      state.responses[entry.seq] = response
      state.payloads[entry.seq] = payload
    }
    return state
  }
}
