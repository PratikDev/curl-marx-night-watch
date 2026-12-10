// Replays night files against a running service and compares every response
// with the expected one, field by field, the way the grader scores (PS §11).
//
//   node scripts/replay.mjs [night.json ...] [--url http://localhost:8787] [--stagger 20]
//
// Defaults: docs/Night_Watch_Night_0.json against $REPLAY_URL or http://localhost:8787.
// Several files run at the same time, like the grader's parallel nights.
//
// File format: the Night 0 format. Deliveries are sent in file order; a run of
// deliveries sharing a `block` is one wave, sent concurrently in the order given
// by waves[block].order (seqs), `stagger` ms apart. Extensions for our own scenarios:
//   delay_ms  wait this long before sending the delivery (e.g. a late copy after 4 s)
//   raw       send this string as the body instead of the event (malformed JSON)
// Every session_id gets a random suffix, so reruns never collide with old nights.

import { readFileSync } from 'node:fs'

const TIMEOUT_MS = 8000 // PS §6.2
const FIELDS = ['decision', 'reason_codes', 'matched_rules', 'actions', 'balance_after']

function parseArgs(argv) {
  const opts = { url: process.env.REPLAY_URL || 'http://localhost:8787', stagger: 20, files: [] }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--url') opts.url = argv[++i]
    else if (argv[i] === '--stagger') opts.stagger = Number(argv[++i])
    else opts.files.push(argv[i])
  }
  if (opts.files.length === 0) opts.files.push('docs/Night_Watch_Night_0.json')
  opts.url = opts.url.replace(/\/+$/, '')
  return opts
}

const sleep = ms => new Promise(r => setTimeout(r, ms))
const show = v => (v === undefined ? 'absent' : JSON.stringify(v))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

async function health(url) {
  try {
    const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(TIMEOUT_MS) })
    const body = await res.json().catch(() => null)
    if (res.status === 200 && body?.status === 'ok') return null
    return `GET /health gave ${res.status} ${show(body)}, expected 200 {"status":"ok"}`
  } catch (e) {
    return `GET /health failed: ${e.message}`
  }
}

async function post(url, body) {
  const start = performance.now()
  try {
    const res = await fetch(`${url}/decide`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const text = await res.text()
    let json
    try { json = JSON.parse(text) } catch { json = undefined }
    return { status: res.status, body: json, text, ms: performance.now() - start }
  } catch (e) {
    const timedOut = e.name === 'TimeoutError'
    return { status: timedOut ? 'TIMEOUT' : 'ERROR', error: e.message, ms: performance.now() - start }
  }
}

/** One check per graded field, as in PS §11. Returns { checks, failed: [messages], warnings }. */
function compare(expected, got) {
  const failed = []
  const warnings = []
  let checks = 0
  const check = (name, want, have) => {
    checks++
    if (!same(want, have)) failed.push(`${name} ${show(have)}, want ${show(want)}`)
  }

  check('status', expected.status, got.status)
  if (got.body === undefined) {
    failed.push(got.error ? `no response: ${got.error}` : `body is not JSON: ${String(got.text).slice(0, 80)}`)
    return { checks, failed, warnings }
  }
  const want = expected.body ?? {}
  if ('error' in want) {
    check('error', want.error, got.body.error)
    return { checks, failed, warnings }
  }
  for (const f of FIELDS) if (f in want) check(f, want[f], got.body[f])
  if (want.facts) {
    const have = got.body.facts ?? {}
    for (const [name, value] of Object.entries(want.facts)) check(`facts.${name}`, value, have[name])
    const extra = Object.keys(have).filter(k => !(k in want.facts))
    if (extra.length) warnings.push(`extra facts ${extra.join(', ')}`)
  }
  return { checks, failed, warnings }
}

/** Splits deliveries into steps: a single delivery, or a concurrent wave in send order. */
function steps(night) {
  const out = []
  const ds = night.deliveries
  for (let i = 0; i < ds.length;) {
    if (ds[i].block === undefined) { out.push([ds[i++]]); continue }
    const block = ds[i].block
    const group = []
    while (i < ds.length && ds[i].block === block) group.push(ds[i++])
    const ordered = []
    for (const seq of night.waves?.[block]?.order ?? []) {
      const k = group.findIndex(d => d.event?.seq === seq && !ordered.includes(d))
      if (k >= 0) ordered.push(group[k])
    }
    out.push([...ordered, ...group.filter(d => !ordered.includes(d))])
  }
  return out
}

async function replayNight(file, opts) {
  const night = JSON.parse(readFileSync(file, 'utf8'))
  const suffix = Math.random().toString(36).slice(2, 8)
  const lines = []
  const total = { checks: 0, failedChecks: 0, deliveries: 0, badDeliveries: 0, maxMs: 0 }

  const send = async d => {
    if (d.delay_ms) await sleep(d.delay_ms)
    let body = d.raw
    if (body === undefined) {
      const ev = { ...d.event }
      if (typeof ev.session_id === 'string') ev.session_id = `${ev.session_id}-${suffix}`
      body = JSON.stringify(ev)
    }
    const got = await post(opts.url, body)
    const r = compare(d, got)
    total.checks += r.checks
    total.failedChecks += r.failed.length
    total.deliveries++
    total.maxMs = Math.max(total.maxMs, got.ms)
    const label = `seq ${d.event?.seq ?? '?'} ${d.event?.type ?? '(raw)'}`.padEnd(24)
    const ms = `${Math.round(got.ms)}ms`
    if (r.failed.length) {
      total.badDeliveries++
      lines.push(`  ✘ ${label} ${ms}`)
      for (const m of r.failed) lines.push(`      ${m}`)
      if (got.body !== undefined) lines.push(`      got ${JSON.stringify(got.body)}`)
    } else {
      lines.push(`  ✔ ${label} ${ms}  ${got.body.decision ?? got.body.error ?? ''}`)
    }
    for (const w of r.warnings) lines.push(`      note: ${w}`)
  }

  for (const step of steps(night)) {
    if (step.length === 1) await send(step[0])
    else await Promise.all(step.map((d, k) => sleep(k * opts.stagger).then(() => send(d))))
  }

  const ok = total.failedChecks === 0
  const head = `${ok ? '✔' : '✘'} ${night.night ?? file} (${file}): ` +
    `${total.checks - total.failedChecks}/${total.checks} checks, ` +
    `${total.deliveries - total.badDeliveries}/${total.deliveries} deliveries, slowest ${Math.round(total.maxMs)}ms`
  return { ok, text: [head, ...lines].join('\n') }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const down = await health(opts.url)
  if (down) {
    console.error(`✘ ${opts.url}: ${down}`)
    process.exit(2)
  }
  const results = await Promise.all(opts.files.map(f => replayNight(f, opts)))
  for (const r of results) console.log(r.text + '\n')
  process.exit(results.every(r => r.ok) ? 0 : 1)
}

main()
