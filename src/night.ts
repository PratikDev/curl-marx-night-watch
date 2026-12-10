import { DurableObject } from 'cloudflare:workers'

export type Reply = { status: number; body: unknown }

const ACK = { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] }

// One instance per session_id: everything for one night runs here, one request at a time per await-free block.
export class Night extends DurableObject<Env> {
  async decide(ev: Record<string, unknown>): Promise<Reply> {
    // shortcut: plain ACK for everything, until ordering, ledger and pipeline land (plan §4)
    return { status: 200, body: ACK }
  }
}
