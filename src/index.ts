import { Hono } from 'hono'
export { Night } from './night.ts'

const app = new Hono<{ Bindings: Env }>()

app.get('/', (c) => c.text('Hello Hono!'))
app.get('/health', (c) => c.json({ status: 'ok' }))

app.post('/decide', async (c) => {
  let ev: unknown
  try {
    ev = JSON.parse(await c.req.text())
  } catch {
    return c.json({ error: 'MALFORMED_JSON' }, 400)
  }
  if (typeof ev !== 'object' || ev === null || Array.isArray(ev)) return c.json({ error: 'MALFORMED_JSON' }, 400)

  const sid = (ev as Record<string, unknown>).session_id
  // Checked here because idFromName needs a string; the rest of validation belongs in validate.ts (plan §4.1)
  if (sid === undefined || sid === null) return c.json({ error: 'MISSING_FIELD' }, 400)
  if (typeof sid !== 'string') return c.json({ error: 'INVALID_FIELD' }, 400)

  const night = c.env.NIGHT.get(c.env.NIGHT.idFromName(sid))
  const r = await night.decide(ev as Record<string, unknown>)
  return c.json(r.body as object, r.status as 200)
})

export default app
