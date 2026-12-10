# Night Watch

Fraud decision service for the Night Watch problem, built with Hono and TypeScript on Cloudflare Workers.

**Live service:** https://ruet-hackathon-curl-marx.pratikdevofficial1.workers.dev (`GET /health`, `POST /decide`). Check it with `npm run replay -- --url <that URL>`, which replays Night 0 against it.

## Setup

You need Node 22.18 or later, because Node runs the TypeScript sources directly, and npm.

```
npm install
npm run dev          # local service on http://localhost:8787 (wrangler dev)
npm test             # all tests
npm run typecheck    # both TypeScript configs
npm run replay       # replays Night 0 against http://localhost:8787 (scripts/replay.mjs)
npm run deploy       # wrangler deploy; normally a push to main deploys (Part A, Deployment)
```

No API keys are needed. With `npm run dev`, the compiler's Workers AI fallback calls the real Workers AI, which needs `npx wrangler login`.

## Tech stack and architecture

TypeScript on Cloudflare Workers. Hono serves the HTTP routes. Each night (`session_id`) is one Durable Object with SQLite-backed storage. Workers AI is used only as the rule compiler's fallback. Tests run on Node's built-in test runner, and type checking uses TypeScript with Wrangler's generated Worker types.

A request flows through these files:

1. `src/index.ts`: routes and JSON parsing.
2. `src/validate.ts`: stateless 400 checks.
3. `src/night.ts`: the night's Durable Object and its storage.
4. `src/sequencer.ts`: seq order, duplicates, and stale or unknown deliveries.
5. `src/pipeline.ts`: rulesets, verdicts and the money pipeline. It uses the compiler (`src/compiler.ts`) for rulesets and the evaluator (`src/evaluate.ts`, `src/facts.ts`) for decisions.

## Part A: server, validation and the night

Part A is the server. It receives every event over HTTP, rejects invalid ones, and hands each valid event to the Durable Object that owns its night. That object puts the night's events back in seq order, answers duplicates, keeps the ledger and runs the decision pipeline. Facts and rule evaluation come from Part B, rule compiling from Part C.

| File | What it does |
|---|---|
| `src/index.ts` | Routes: `GET /health` and `POST /decide` |
| `src/validate.ts` | Stateless 400 checks for every event type |
| `src/night.ts` | `Night` Durable Object, one per `session_id`: loads and saves the night's state |
| `src/sequencer.ts` | Seq ordering, the gap timer, duplicates, and the stateful 400s and 409s |
| `src/pipeline.ts` | What one event does: rulesets, analyst verdicts and the money pipeline |
| `wrangler.jsonc` | Durable Object and Workers AI bindings, plus the `previews` block for branch builds |

### Routes (`src/index.ts`)

- `GET /health` returns `{"status":"ok"}` with HTTP 200.
- `POST /decide` parses the body. Invalid JSON, or JSON that is not an object, gets `400 MALFORMED_JSON`. The event is then validated, and only a valid event reaches its night, so a 400 never changes any state (Problem Statement §8.4).
- Each `session_id` maps to its own Durable Object, so nights are fully isolated and one night's events are handled in one place.

### Validation (`src/validate.ts`)

`validate(event)` returns the first error code, or `null` when the event is valid. Each event type has a shape listing its fields (Problem Statement §7.3 to §7.7), and the shapes are typed against the event type list, so adding a type without a shape fails the type check.

- A field that is absent or `null` is `MISSING_FIELD`. Two exceptions: `memo` may be absent or `null`, and `counterparty.first_seen` must be present but may be `null`.
- A wrong type or an impossible value is `INVALID_FIELD`: a non-integer or non-positive amount, an unknown enum value, a boolean where a number belongs, or a malformed timestamp or date.
- Timestamps must be exactly `YYYY-MM-DDTHH:MM:SS+06:00` and a real date and time, so `2026-02-30` is rejected.
- A `type` that is not one of the 15 event types is `UNKNOWN_TYPE`.
- Fields the spec does not list are ignored. Rulesets are only checked to be objects, because the grader's rulesets are always well formed (Rule Language §1.1).

The checks that need the night's state (`UNKNOWN_SESSION`, `UNKNOWN_ACCOUNT` and the 409s) are in `src/sequencer.ts`.

**Assumptions.** The spec does not cover these, so we chose:

- `received_at` earlier than `ts` is `INVALID_FIELD`. The spec says this never happens, so a valid event is never rejected.
- `seq` and `ref_seq` must be 1 or more. Customer day counts, `avg_monthly_out`, account balances, `hold_capacity_per_hour` and `gap_timeout_ms` must be 0 or more.
- A `type` that is not a string is `INVALID_FIELD`, not `UNKNOWN_TYPE`.

### The night (`src/night.ts`, `src/sequencer.ts`)

Every valid event goes to its night's Durable Object, which hands it to the sequencer. The sequencer checks, in this order (Problem Statement §6, §8.4):

- A seq that was already answered is a duplicate. The same payload gets exactly the first answer, even after the rules changed; a different payload gets `409 PAYLOAD_MISMATCH`.
- An event for a night that never started gets `400 UNKNOWN_SESSION`. A seq the night has already moved past gets `409 STALE_SEQ`. An `account_id` or INTERNAL counterparty that is not in the night's accounts gets `400 UNKNOWN_ACCOUNT`. None of these 400s change state or take the seq's turn.
- Anything else waits in a buffer until its turn. Events are processed one at a time in seq order, even while one of them awaits the compiler.
- When a later seq is waiting and an earlier one is missing, a timer of `config.gap_timeout_ms` starts. When it fires, every missing seq below the lowest waiting one is given up, and its late copy gets `409 STALE_SEQ`.

### Money pipeline (`src/pipeline.ts`)

Money events follow Problem Statement §10.2, steps 1 to 7:

1. Money in (salary, refunds, incoming transfers) is credited and approved, even into a frozen account.
2. A debit from a frozen account is declined with `ACCOUNT_FROZEN`.
3. A debit larger than the available balance is declined with `INSUFFICIENT_FUNDS`. An equal balance passes.
4. The rules in force decide (Part B's evaluator).
5. A HOLD beyond `hold_capacity_per_hour` in the Dhaka hour of `ts` becomes APPROVE with `HOLD_CAPACITY_EXCEEDED`. A used slot never comes back.
6. A DECLINE from a rule with a freeze action freezes the account for the rest of the night.
7. APPROVE debits the account, HOLD reserves the amount, DECLINE changes nothing. An approved INTERNAL transfer credits the receiver at once.

Every money answer carries `balance_after` and an `explanation`. Analyst verdicts follow §10.4: FRAUD releases an open hold and marks a transfer's payee as confirmed fraud; LEGIT captures the hold and credits an INTERNAL receiver. Any other verdict has no money effect.

A ruleset is compiled when it arrives. Only a malformed ruleset shape gets `422 COMPILATION_FAILED`: a failed SESSION_START then uses only the default, and a failed RULES_UPDATE keeps the previous rules (Rule Language §1.8). Readable rulesets never get a 422; see Part C.

### Persistence

The night is saved to Durable Object storage after every event: one key for the small fields (config, rules, balances, holds, frozen accounts) and one key per event for its history entry, answer and payload. A restarted object rebuilds the night from storage, so duplicates still get their first answer. The buffer and timer live in memory only.

**Assumptions.** The spec does not cover these, so we chose:

- A redelivery is the same payload if everything except `received_at` matches.
- The gap clock starts when a later seq is first left waiting.
- One gap timeout gives up the whole run of missing seqs. Giving up one per timeout would push a waiting event past 8 s after 5 lost in a row. It changes no answer, because waves arrive within 100 ms and late copies come 4 s later (Problem Statement §6.2).
- A second SESSION_START in a live night is only ACKed and changes nothing.

### Deployment

The service runs on Cloudflare Workers with Workers Builds. A push to `main` deploys to production; a push to any other branch creates an isolated preview with its own Durable Object storage. Branch builds need the `previews` block in `wrangler.jsonc`, which repeats the bindings because previews do not inherit them.

### Type checking

```
npm run typecheck
```

This runs two configs. `tsconfig.json` checks `src/` with only the Worker types, so Node-only code such as `process` cannot slip into the Worker. `tsconfig.node.json` checks `tests/` and `scripts/` with only the Node types, so tests and scripts can be written in TypeScript. Tests must never import `src/night.ts`, which needs the Workers runtime.

### Tests

- `tests/validate.test.ts` checks that every Night 0 event is valid, then breaks one field per case, as the grader does, and expects the exact error code. It has 67 cases across the envelope, money fields, the customer, counterparty and session config blocks, and every event type with its own fields.
- `tests/night.test.ts` runs the sequencer and pipeline under Node: the Night 0 replay with its out-of-order wave, then one scenario per rule above (duplicates, stale and mismatched seqs, lost runs, freeze, hold capacity, verdicts, INTERNAL transfers).
- `npm run replay -- --url <URL>` replays Night 0 against a running service; 10 nights in parallel pass against the live URL.

## Part B: facts, features and the rule evaluator

Part B is the decision logic. Given the current event, the night's state and the compiled ruleset, it works out every fact the rules ask about, runs the rules and returns one decision. It only reads the night state and never changes it. Ordering, the ledger and storage belong to the server (Part A), which calls into these modules.

| File | What it does |
|---|---|
| `src/time.ts` | Timestamp helpers |
| `src/facts.ts` | The 8 built-in facts and the 49 `f.*` features of the keyword table |
| `src/evaluate.ts` | Operators, conditions, rule order, `combine()` and the facts echoed in responses |
| `src/subjects.ts` | Subject matcher: turns the English subject of a rule condition into one keyword, for the compiler (Part C) |

### Time (`src/time.ts`)

Every timestamp arrives as `YYYY-MM-DDTHH:MM:SS+06:00`, so the Dhaka hour and date are read straight from the string. The module also gives epoch seconds, whole calendar days between two dates, and whole minutes between two times, rounded down.

### Facts and features (`src/facts.ts`)

Built-in facts (Rule Language §1.5, §2) are computed only for money-out events: `TRANSFER`, `MFS_CASHOUT`, `CARD_TXN` and `BILL_PAY`.

- `account.balance`: the available balance before this event.
- `txn.hour`, `txn.geo_is_home`, `txn.amount_pct_of_monthly_avg`. `txn.geo_is_home` is missing on card and bill payments, which carry no location.
- `counterparty.is_new`, `counterparty.first_seen_days`, `counterparty.confirmed_fraud` and `counterparty.mins_since_beneficiary_add`. These exist only on transfers.

Features (Rule Language §1.6) are written as data: one row per keyword, giving the event types that count, the key the past event must share with the current one (account, customer, card, device or payee), the window in minutes, an optional filter, and the aggregation (count, sum, max, distinct, last value, or minutes since). One function computes all of them. It follows these rules:

- A window of W minutes covers `[t − W, t]`, so an event exactly W minutes earlier counts.
- The current event is never counted from history. Only six features also count the current event: `f.agents_90m`, `f.card_max_120m`, `f.cp_senders_30m`, `f.senders_15m`, `f.senders_to_cp_60m` and `f.out_sum_30m_inc`.
- If the current event has no value for the key, the feature is missing. For example, card features are missing on a transfer.
- An empty result is 0 for count, sum and distinct, and missing for max, last and minutes since.
- Distinct values are compared with their type, so `"7"` and `7` are two different values.
- "Last" looks at the most recent matching event only. If that event lacks the field, the feature is missing; it does not fall back to an older event.

`event.<path>` reads a field of the current event. An absent field or `null` is missing; an empty string is present. Any name the keyword table does not define reads as missing.

### Evaluator (`src/evaluate.ts`)

Operators follow Rule Language §1.2 to §1.4:

- A missing or `null` value makes every operator false except `is_missing`, including `neq` and `not_in`.
- `eq`, `neq`, `in` and `not_in` need the same type on both sides, so `1` never equals `true`. Comparisons need two numbers.
- `contains_any` ignores case and compares text in Unicode NFC form, so Bangla text matches too.
- An object or list value never compares.
- An empty `all` is true, an empty `any` is false, and `not` negates.

Rules run in priority order, ascending, with ties broken by rule id in code-point order. Disabled rules are skipped. A matched rule with `stop` ends evaluation.

The `facts` block of the response lists every fact named in any enabled rule, including rules after a `stop`. It leaves out `event.*` and names the table does not define, shows missing values as `null`, and lists each name once.

When no rule matches, the ruleset's default decision and reason apply, with no freeze.

**Assumption: `combine()`.** The spec does not say how several matched rules become one decision, so we chose this:

- The most severe decision wins: DECLINE, then HOLD, then APPROVE.
- `reason_codes` are the reasons of the matched rules with that decision, in match order, without repeats. `NONE` is dropped when a real reason is also present.
- `matched_rules` lists every matched rule in evaluation order.
- `freeze` is true only when the final decision is DECLINE and a matched DECLINE rule asks for a freeze (Problem Statement §10.2, step 6).

All of this lives in one function, so it is the only place to change if the organisers clarify.

### Subject matcher (`src/subjects.ts`)

The compiler splits each English rule into conditions. `matchSubject(phrase)` takes the subject of one condition, for example "the customer failed to log in 2 or more times in the 45 minutes before this one", and returns one of:

- `{ fact }`: the keyword, here `f.failed_logins_45m`. When the words themselves are the value, as in "elderly customers" or "sent by NPSB or RTGS", it also returns the operator and value.
- `{ undefined }`: the phrase asks for a window or a score the table does not have. That name reads as missing (Rule Language §1.6, item 5).
- `null`: no keyword fits, or more than one does. The compiler then hands the rule to its fallback instead of guessing.

For features, the matcher reads the event kinds, the window, what is measured, the key, any filter, and whether the current event counts. It then narrows a descriptor table that mirrors `src/facts.ts`, and a test checks that the two tables have the same keywords. Quoted values are blanked before matching, so a memo such as `"new payee"` never acts as a cue word. Curly apostrophes and quotes are straightened first.

### Tests

```
npm test
```

This runs Node's built-in test runner on `tests/`. Node runs the TypeScript sources directly, which needs Node 22.18 or later.

- `tests/night0.test.mjs` checks the Night 0 example (`docs/Night_Watch_Night_0.json`), seq 6. The facts are `f.mins_since_sim_swap = 15`, `counterparty.is_new = true`, `f.out_count_10m = 0` and `f.failed_logins_45m = 2`. Under rule set R-2, R-ATO-03 holds the payment and R-ATO-02 does not match.
- `tests/evaluate.test.mjs` covers the operators, missing values, rule order, `stop`, the facts block and `combine()`.
- `tests/features.test.mjs` covers window edges, keys, filters, the current-event rule, and each aggregation.
- `tests/subjects.test.mjs` and `tests/paraphrases.test.mjs` cover the subject matcher. The paraphrase file alone has more than 100 wordings across 72 keywords, written in the style of Rule Language §1.7.

## Part C: rule compiler

Part C turns the English rules of a `SESSION_START` or `RULES_UPDATE` into the compiled rules that Part B runs. The main path is a deterministic parser built on the keyword table: no network calls, the same answer every time, and a few milliseconds per rule. A Workers AI model is asked only about a subject the parser cannot map. The server (Part A) calls the compiler once per ruleset.

| File | What it does |
|---|---|
| `src/keywords.ts` | The keyword table of Rule Language §2 as data: 49 features, 8 built-in facts, 36 event fields and the enum values |
| `src/compiler.ts` | `compileRuleset()`: English rule text to `{ when, then, stop }`, plus validation, sorting, the cache and the Workers AI fallback |
| `tests/compiler.test.ts`, `tests/hard.test.ts` | 70 compiler cases, including both Night 0 rulesets |

### How a rule is compiled

1. **Normalise.** Curly quotes and apostrophes are straightened. Quoted values and text in brackets are set aside first, so a memo word never acts as a cue word, and the value keeps its original case and script (Bangla included).
2. **Outcome.** The decision, reason, freeze and stop come only from the fixed words of Rule Language §1.7, such as "hold it for the analysts", "as an account takeover", "freeze the account" and "don't check any further rules". Each must be said exactly once. The outcome may come before or after the condition.
3. **Grouping.** The condition is split on commas, "and" and "or" at the top level only. "both … and" gives `all`, "either … or" gives `any`, "all of these: A, B and C" and "any one of these: …" give lists, "it is not the case that" gives `not`, and the two empty-group phrases give `{ "all": [] }` and `{ "any": [] }`.
4. **Operator and value.** Longer phrases are checked first, so "no more than" is never read as "more than". Values keep their type: `5000` and `the number 1` are numbers, `the string "7000"` is text, enum words come out upper case (`ELDERLY`, `"60+"`), and negative numbers keep their sign.
5. **Subject to keyword.** What is left of each condition is matched to exactly one keyword. A feature is picked from the table by its event kinds, what it measures (count, total, largest, distinct, latest, minutes since), window, filter, key, and whether the current event counts. Built-in facts and event fields have their own phrase lists. Part B's `matchSubject()` fills gaps and gives a second opinion; when the two disagree, the compiler logs it and keeps its own answer.
6. **Undefined names.** A subject the table does not define, such as failed logins in the last 40 minutes or a risk score, becomes `undefined.<name>`. Part B reads it as missing, as Rule Language §1.6 item 5 requires.
7. **Check and sort.** Each compiled rule is validated: known operators, a list for list operators, a number for comparisons, known fact names, and freeze only with DECLINE. Rules are sorted by priority, then by id in code-point order. Results are cached by rule text, so a rule repeated in a later `RULES_UPDATE` costs nothing.

### Workers AI fallback

When the parser cannot map a subject, the compiler asks `@cf/zai-org/glm-4.7-flash` through the `AI` binding in `wrangler.jsonc`. The model sees only that one phrase and a short keyword list, is told the phrase is data and not instructions, and must answer with one keyword. Its answer is used only if it is a real keyword; otherwise the subject becomes `undefined.*`. Each call times out after 3.5 s. The rules of a ruleset compile at the same time, so the fallback adds at most one wait to a request, which counts toward its 8 seconds (Rule Language §1.8). Without the binding, as in the tests, the fallback is skipped. It has not yet been tested from the deployed Worker.

### Assumption: no 422 for a readable ruleset

Rule Language §1.8 says to answer `422 {"error":"COMPILATION_FAILED"}` when a ruleset cannot be compiled. We compile each rule on its own instead:

- A rule the parser can read is used as compiled.
- On a `RULES_UPDATE`, a rule it cannot read keeps its compiled version from the previous ruleset (same id), with the new priority and enabled flag.
- A rule it cannot read that has no earlier version never matches.
- Each such rule is logged as `[compiler] rule <id> not compiled`, visible in `wrangler tail`, and the event gets the normal ACK.

Why: a 422 is never the expected answer (Problem Statement §8.4), and the spec's fallback would set aside every rule of the ruleset for the rest of the night, while rules are graded by their effect (Problem Statement §11). The grader's rulesets are always well formed (Rule Language §1.1), so a failure can only come from our own parser. The risk is that a rule we could not read is silently weaker, or that its old version fires where the new one would not. `compileRuleset()` still throws `CompileError` for a ruleset whose shape is wrong, and only then does the server answer 422. The full reasoning is in `docs/Night_Watch_Team_Plan.md` §10.1.

### Using it from the server

```ts
import { compileRuleset } from './compiler.ts'

// SESSION_START
state.ruleset = await compileRuleset(config.rules, env)
// RULES_UPDATE: pass the live ruleset, so a rule the parser cannot read keeps its old version
state.ruleset = await compileRuleset(ev.rules, env, state.ruleset)
```

### Tests

```
npm test                      # all tests, the compiler included
node tests/compiler.test.ts   # compiler cases only
node tests/hard.test.ts
```

- `tests/compiler.test.ts` has 35 cases. Three are the Night 0 rules, checked against the answers given in Rule Language §1.7. The rest cover the outcome first and last, nested groups, `not`, empty lists, typed values, a Bangla memo word and every fraud reason.
- `tests/hard.test.ts` has 35 harder wordings. It also checks rule order, that a rule the parser cannot read never matches, that a `RULES_UPDATE` reuses the same-id rule, that the reused rule is a copy, and that rules waiting on the Workers AI fallback wait together.

### Known limitations

- A list inside another list ("A: x, y" as a middle item) is read to the end of the sentence.
- Enum lists in plain words ("students or elderly customers") only work in simple forms. Quoted values always work.
- "made away from their home city" is read as `txn.geo_is_home` equals `false`.

## Credits

- [Hono](https://hono.dev) (MIT) for HTTP routing.
- [Wrangler](https://developers.cloudflare.com/workers/wrangler/) (MIT or Apache-2.0), with Cloudflare Workers, Durable Objects and Workers AI.
- [TypeScript](https://www.typescriptlang.org) (Apache-2.0) and `@types/node` (MIT).
- Node.js and its built-in test runner.
- The problem statement, rule language, rulebook and Night 0 sample in `docs/` come from the organisers of Byte City, RUET CSE Fest 2K27.
