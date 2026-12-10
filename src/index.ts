import { Hono } from 'hono'
import { isObject, validate } from './validate.ts'
export { Night } from './night.ts'

const app = new Hono<{ Bindings: Env }>()

app.get('/', (c) => c.text('Hello World!'))
app.get('/health', (c) => c.json({ status: 'ok' }))

app.post('/decide', async (c) => {
  let ev: unknown
  try {
    ev = JSON.parse(await c.req.text())
  } catch {
    return c.json({ error: 'MALFORMED_JSON' }, 400)
  }
  if (!isObject(ev)) return c.json({ error: 'MALFORMED_JSON' }, 400)

  // 400s change no state, so they are answered before the night is touched (PS §8.4)
  const err = validate(ev)
  if (err) return c.json({ error: err }, 400)

  const night = c.env.NIGHT.get(c.env.NIGHT.idFromName(String(ev.session_id)))
  const r = await night.decide(ev)
  return c.json(r.body as object, r.status as 200)
})

export default app
