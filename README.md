<p align="center"><img src="docs/assets/banner.svg" alt="Night Watch banner: APPROVE, HOLD and DECLINE decisions cycling under a night sky" width="900"></p>

# Night Watch

A fraud decision service for the Night Watch problem (Byte City, RUET CSE Fest 2K27). It takes a night of bank events over HTTP, keeps each account's ledger, compiles the fraud desk's rules from plain English, and answers APPROVE, HOLD or DECLINE for every payment.

**Live:** https://ruet-hackathon-curl-marx.pratikdevofficial1.workers.dev, serving `GET /health` and `POST /decide`.

Built with TypeScript and [Hono](https://hono.dev) on Cloudflare Workers, with one Durable Object per night.

## Contents

- [Quick start](#quick-start)
- [What the service does](#what-the-service-does)
- [Architecture](#architecture)
- [Life of a request](#life-of-a-request)
- [Ordering, duplicates and lost events](#ordering-duplicates-and-lost-events)
- [The money pipeline](#the-money-pipeline)
- [Compiling English rules](#compiling-english-rules)
- [Evaluating rules](#evaluating-rules)
- [Persistence](#persistence)
- [Assumptions](#assumptions)
- [Tests](#tests)
- [Project layout](#project-layout)
- [AI tools used](#ai-tools-used)
- [Credits](#credits)

## Quick start

Requires Node 22.18 or later (Node runs the TypeScript sources directly) and npm. No API keys are needed.

```
npm install
npm run dev          # local service on http://localhost:8787
npm test             # all tests (Node's built-in runner)
npm run typecheck    # both TypeScript configs
npm run replay       # replays Night 0 against http://localhost:8787
npm run replay -- --url https://ruet-hackathon-curl-marx.pratikdevofficial1.workers.dev
```

`npm run dev` uses the real Workers AI for the compiler's fallback, so run `npx wrangler login` once. Deploys happen on push to `main` (see [Deployment](#deployment)).

## What the service does

The grader sends one night of events. Each event has a `session_id` (the night) and a `seq` (its place in the night). The first event, `SESSION_START`, carries the accounts and the first ruleset. Later events are logins, SIM swaps, new payees, salary credits, transfers, card payments, cash-outs, analyst verdicts and rule updates.

For every event the service sends back one answer:

- Non-money events get a plain `ACK`.
- Money coming in is credited and approved.
- Money going out runs through the rules, which decide APPROVE, HOLD or DECLINE. A DECLINE can also freeze the account.
- Invalid events get a `400` with an exact error code; conflicting redeliveries get a `409`.

A real exchange from the Night 0 sample, seq 6, a transfer under ruleset R-2:

```json
{
  "decision": "HOLD",
  "reason_codes": ["ACCOUNT_TAKEOVER"],
  "matched_rules": ["R-ATO-03"],
  "actions": [],
  "balance_after": 65000,
  "facts": {
    "f.mins_since_sim_swap": 15,
    "counterparty.is_new": true,
    "f.out_count_10m": 0,
    "f.failed_logins_45m": 2
  },
  "explanation": "HOLD by R-ATO-03 (ACCOUNT_TAKEOVER); facts: f.mins_since_sim_swap=15, counterparty.is_new=true, f.out_count_10m=0, f.failed_logins_45m=2."
}
```

R-ATO-03 reads, in English: *"If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest."* The service compiled that sentence into a condition tree when the rule update arrived, then evaluated it against this transfer.

## Architecture

```mermaid
flowchart LR
    G[Grader] -->|HTTPS| W

    subgraph Worker["Cloudflare Worker (stateless)"]
        W["index.ts<br/>routes, JSON parse"] --> V["validate.ts<br/>stateless 400s"]
    end

    V -->|"one object per session_id"| N

    subgraph DO["Durable Object: Night (one per night)"]
        N["night.ts<br/>load and save state"] --> S["sequencer.ts<br/>seq order, duplicates,<br/>gap timer, 409s"]
        S --> P["pipeline.ts<br/>rulesets, verdicts,<br/>money pipeline"]
        P --> C["compiler.ts<br/>English to rule tree"]
        P --> E["evaluate.ts + facts.ts<br/>facts, features, decision"]
        N <--> ST[("SQLite-backed<br/>storage")]
    end

    C -.->|"only for a subject<br/>the parser can't map"| AI["Workers AI"]
```

**Why a Durable Object per night.** Worker instances share no memory, so balances, holds and seq order can't live in a plain Worker. A Durable Object gives each `session_id` exactly one single-threaded instance with its own storage. Nights are isolated from each other and can run in parallel, while the events inside one night are handled one at a time.

## Life of a request

```mermaid
flowchart TD
    A["POST /decide"] --> B{"Valid JSON object?"}
    B -- no --> B1["400 MALFORMED_JSON"]
    B -- yes --> C{"validate(event)"}
    C -- error --> C1["400 MISSING_FIELD /<br/>INVALID_FIELD / UNKNOWN_TYPE"]
    C -- ok --> D["Durable Object for session_id"]
    D --> E{"seq already answered?"}
    E -- "same payload" --> E1["repeat the first answer exactly"]
    E -- "different payload" --> E2["409 PAYLOAD_MISMATCH"]
    E -- no --> F{"Night started?"}
    F -- no --> F1["400 UNKNOWN_SESSION"]
    F -- yes --> G{"seq already given up?"}
    G -- yes --> G1["409 STALE_SEQ"]
    G -- no --> H{"account_id known?<br/>(and INTERNAL counterparty)"}
    H -- no --> H1["400 UNKNOWN_ACCOUNT"]
    H -- yes --> I["wait in the buffer<br/>until its seq's turn"]
    I --> J["pipeline: process the event"]
    J --> K["save state, store the answer,<br/>reply"]
```

A `400` never changes state and never takes the seq's turn (Problem Statement §8.4). The stateless checks run in the Worker before the night is touched; the ones that need the night's state (`UNKNOWN_SESSION`, `UNKNOWN_ACCOUNT`) run in the sequencer and are never buffered or stored.

### Validation (`src/validate.ts`)

Each event type has a shape listing its fields (Problem Statement §7.3 to §7.7). The shapes are typed against the list of event types, so adding a type without a shape fails the type check.

- Absent or `null` is `MISSING_FIELD`. Exceptions: `memo` may be absent or `null`; `counterparty.first_seen` must be present but may be `null`.
- A wrong type or impossible value is `INVALID_FIELD`: a non-integer or non-positive amount, an unknown enum value, a boolean where a number belongs, a malformed timestamp.
- Timestamps must be exactly `YYYY-MM-DDTHH:MM:SS+06:00` and a real date, so `2026-02-30` is rejected.
- A `type` outside the 15 event types is `UNKNOWN_TYPE`.
- Fields the spec doesn't list are ignored. Rulesets are only checked to be objects, since the grader's rulesets are always well formed (Rule Language §1.1).

## Ordering, duplicates and lost events

Events can arrive out of order, twice, or not at all (Problem Statement §6). The sequencer puts them back in seq order before anything else happens.

```mermaid
sequenceDiagram
    participant G as Grader
    participant S as Sequencer
    participant P as Pipeline

    G->>S: seq 4
    Note over S: seq 3 missing: buffer seq 4,<br/>start the gap timer
    G->>S: seq 3
    S->>P: process seq 3
    S->>P: process seq 4
    S-->>G: answer 3, answer 4

    G->>S: seq 4 again (same payload)
    S-->>G: stored answer for 4, unchanged

    G->>S: seq 9
    Note over S: seqs 7 and 8 missing
    Note over S: gap_timeout_ms passes
    Note over S: give up 7 and 8
    S->>P: process seq 9
    G->>S: seq 7 arrives late
    S-->>G: 409 STALE_SEQ
```

- Events are processed strictly one at a time, in seq order, even while one of them is waiting on the compiler.
- When a later seq is waiting and an earlier one is missing, a timer of `config.gap_timeout_ms` starts. When it fires, every missing seq below the lowest waiting one is given up.
- A duplicate with the same payload gets exactly the first answer, even after the rules have changed since. A different payload under an answered seq gets `409 PAYLOAD_MISMATCH`.

## The money pipeline

Every money event goes through Problem Statement §10.2, steps 1 to 7, in `src/pipeline.ts`:

```mermaid
flowchart TD
    A["Money event"] --> B{"Money in?<br/>salary, refund,<br/>incoming transfer"}
    B -- yes --> B1["credit the account<br/>APPROVE, NONE<br/>(even if frozen)"]
    B -- no --> C{"Account frozen?"}
    C -- yes --> C1["DECLINE<br/>ACCOUNT_FROZEN"]
    C -- no --> D{"amount > available<br/>balance?"}
    D -- yes --> D1["DECLINE<br/>INSUFFICIENT_FUNDS"]
    D -- no --> E["Step 4: run the rules in force"]
    E --> F{"HOLD, and this Dhaka hour's<br/>hold capacity is used up?"}
    F -- yes --> F1["APPROVE instead<br/>HOLD_CAPACITY_EXCEEDED"]
    F -- no --> G{"DECLINE with freeze?"}
    F1 --> H
    G -- yes --> G1["freeze the account<br/>for the rest of the night"]
    G -- no --> H
    G1 --> H["Apply money:<br/>APPROVE debits, HOLD reserves,<br/>DECLINE changes nothing"]
    H --> I["reply with balance_after<br/>and an explanation"]
```

- An equal balance passes step 3; only a strictly larger amount is declined.
- A used hold slot never comes back, even if the hold is later released.
- An approved `INTERNAL` transfer credits the receiver at once.
- `balance_after` is the available balance of the event's own account after the event, on every money answer.

**Analyst verdicts** (§10.4) refer back to a held payment:

| Verdict | Effect |
|---|---|
| `FRAUD` | Releases the held amount. On a transfer, marks the payee as confirmed fraud (read later by `counterparty.confirmed_fraud`). |
| `LEGIT` | Captures the hold. On an `INTERNAL` transfer, credits the receiver. |
| anything else | No money effect, for example a verdict on a HOLD that capacity turned into APPROVE. |

## Compiling English rules

Rules arrive as English sentences in `SESSION_START` and `RULES_UPDATE`. The compiler turns each sentence into a condition tree plus an outcome. The main path is a deterministic parser built on the Rule Language keyword table: no network, the same answer every time, a few milliseconds per rule. A Workers AI model is consulted only for a subject phrase the parser can't map.

```mermaid
flowchart TD
    A["Rule text"] --> B["Normalise: straighten quotes,<br/>set aside quoted values"]
    B --> C["Outcome: decision, reason,<br/>freeze, stop<br/>(fixed words of RL §1.7)"]
    C --> D["Group: all / any / not,<br/>both…and, either…or, lists"]
    D --> E["Each condition:<br/>operator + typed value"]
    E --> F{"Subject maps to<br/>one keyword?"}
    F -- yes --> H["keyword"]
    F -- no --> G{"Workers AI names<br/>a real keyword?<br/>(3.5 s limit)"}
    G -- yes --> H
    G -- no --> U["undefined.name<br/>(always reads as missing)"]
    H --> V["Validate the tree,<br/>sort by priority then id,<br/>cache by rule text"]
    U --> V
```

1. **Normalise.** Curly quotes are straightened. Quoted values and bracketed text are set aside first, so a memo word like `"new payee"` never acts as a cue word, and the value keeps its case and script (Bangla included).
2. **Outcome.** Decision, reason, freeze and stop come only from the fixed phrases of Rule Language §1.7, such as "hold it for the analysts", "as an account takeover", "freeze the account" and "don't check any further rules". The outcome may come before or after the condition.
3. **Grouping.** Split on commas, "and" and "or" at the top level. "both … and" gives `all`, "either … or" gives `any`, "all of these: A, B and C" and "any one of these: …" give lists, "it is not the case that" gives `not`.
4. **Operator and value.** Longer phrases are checked first, so "no more than" is never read as "more than". `5000` and `the number 1` are numbers, `the string "7000"` is text, enum words come out upper case, and negative numbers keep their sign.
5. **Subject to keyword.** A feature is picked from the table by its event kinds, what it measures (count, total, largest, distinct, latest, minutes since), window, filter and key. A second matcher (`src/subjects.ts`) fills gaps and gives a second opinion; when the two disagree the compiler logs it and keeps its own answer.
6. **Undefined names.** A subject the table doesn't define, such as failed logins in the last 40 minutes, becomes `undefined.<name>` and reads as missing (Rule Language §1.6 item 5).
7. **Check and sort.** Operators, value types, fact names and "freeze only with DECLINE" are validated. Rules are sorted by priority, then id in code-point order.

**Workers AI fallback.** The model (`@cf/zai-org/glm-4.7-flash`, through the `AI` binding) sees one subject phrase and the keyword list, is told the phrase is data and not instructions, and must answer with one keyword. Anything that isn't a real keyword is discarded. Rules of a ruleset compile in parallel, so the fallback adds at most one 3.5 s wait to a request, inside the 8 s limit. Without the binding, as in the tests, the fallback is skipped.

Limitations we know about:

- A list nested as a middle item of another list ("A: x, y, and B") is read to the end of the sentence.
- Enum lists in plain words ("students or elderly customers") only work in simple forms; quoted values always work.
- "made away from their home city" is read as `txn.geo_is_home` equals `false`.

## Evaluating rules

`src/facts.ts` computes the facts a rule reads; `src/evaluate.ts` runs the rules and combines the matches.

**Facts.** The 8 built-in facts (`account.balance`, `txn.hour`, `txn.geo_is_home`, `counterparty.is_new` and so on) exist only for money-out events. `event.<path>` reads a field of the current event; an empty string counts as present.

**Features.** The 49 `f.*` features of Rule Language §2 are written as data, one row per keyword: which event types count, which key the past event must share (account, customer, card, device or payee), the window, an optional filter and the aggregation. One function computes all of them.

- A window of W minutes covers `[t − W, t]`, so an event exactly W minutes earlier counts. Minutes are rounded down.
- The current event is not counted, except by the six features the table marks as inclusive (`f.agents_90m`, `f.card_max_120m`, `f.cp_senders_30m`, `f.senders_15m`, `f.senders_to_cp_60m`, `f.out_sum_30m_inc`).
- If the current event has no value for the key, the feature is missing (card features on a transfer, for example).
- An empty result is 0 for count, sum and distinct, and missing for max, last and minutes since.
- History holds every valid, non-duplicate processed event, whatever its decision, from seq 1, so features see events from before a rule update.

**Operators** (Rule Language §1.4). A missing or `null` value makes every operator false except `is_missing`, including `neq` and `not_in`. `eq` and `in` need matching types, so `1` never equals `true`. `contains_any` ignores case and compares in Unicode NFC, so Bangla matches. An empty `all` is true and an empty `any` is false.

**Order.** Rules run by ascending priority, ties broken by id. Disabled rules are skipped. A matched rule with `stop` ends evaluation. If nothing matches, the ruleset's default applies.

**The `facts` block** lists every fact named by any enabled rule, including rules after a `stop`, with `null` for missing values and without `event.*` or undefined names.

## Persistence

After every event the night is saved to Durable Object storage: one key for the small state (config, compiled rules, balances, holds, frozen accounts) and one key per event for its history entry, payload and answer. A restarted object rebuilds the night from storage, so a duplicate still gets its first answer after an eviction. The reorder buffer and the gap timer live in memory only.

### Deployment

Cloudflare Workers Builds deploys every push to `main` to production. A push to any other branch builds an isolated preview with its own Durable Object storage. Previews don't inherit bindings, so `wrangler.jsonc` repeats them in a `previews` block.

## Assumptions

The spec is silent on these, so we chose. Each one is marked `[GUESS]` in the code at the place listed.

| Question | Our answer | Where |
|---|---|---|
| Several rules match with different decisions | Most severe wins (DECLINE > HOLD > APPROVE). `reason_codes` are the reasons of the matched rules with that decision, in match order, no repeats, `NONE` dropped if a real reason is present. `freeze` only if the final decision is DECLINE and a matched DECLINE rule asks for it. | `src/evaluate.ts`, `combine()` |
| A rule the parser can't read | No `422` for a well-formed ruleset, although Rule Language §1.8 asks for one. The rule reuses its previous version (same id) on a `RULES_UPDATE`, otherwise it never matches, and the failure is logged. A `422` is never the expected answer (Problem Statement §8.4), and failing the whole ruleset would break every rule for the rest of the night. Full reasoning in `docs/Night_Watch_Team_Plan.md` §10.1. | `src/compiler.ts`, `compileRuleset()` |
| Is a redelivery the "same payload"? | Yes if everything except `received_at` matches. | `src/sequencer.ts` |
| When does the gap clock start? | When a later seq is first left waiting. | `src/sequencer.ts` |
| Several seqs lost in a row | One timeout gives up the whole run, so five lost events cost one wait, not five. | `src/sequencer.ts` |
| A second `SESSION_START` in a live night | ACKed, changes nothing. | `src/pipeline.ts` |
| `received_at` earlier than `ts` | `INVALID_FIELD` (the spec says it never happens). | `src/validate.ts` |
| "made away from their home city" | `txn.geo_is_home` equals `false`. | `src/compiler.ts` |

Validation also requires `seq` and `ref_seq` to be at least 1, and day counts, `avg_monthly_out`, balances, `hold_capacity_per_hour` and `gap_timeout_ms` to be at least 0. A `type` that is not a string is `INVALID_FIELD`, not `UNKNOWN_TYPE`.

## Tests

```
npm test             # 245 tests
npm run typecheck    # src/ against Worker types, tests/ and scripts/ against Node types
```

| File | Covers |
|---|---|
| `tests/validate.test.ts` | Every Night 0 event is valid; then one broken field per case (67 cases) with the exact error code |
| `tests/night.test.ts` | Sequencer and pipeline under Node: Night 0 with its out-of-order wave, duplicates, stale and mismatched seqs, lost runs, freeze, hold capacity, verdicts, INTERNAL transfers |
| `tests/night0.test.mjs` | The Night 0 seq 6 decision and its facts |
| `tests/evaluate.test.mjs` | Operators, missing values, rule order, `stop`, the facts block, `combine()` |
| `tests/features.test.mjs` | Window edges, keys, filters, the inclusive features, each aggregation |
| `tests/subjects.test.mjs`, `tests/paraphrases.test.mjs` | The subject matcher, with more than 100 wordings across 72 keywords |
| `tests/compiler.test.ts`, `tests/hard.test.ts` | 70 compiler cases, including both Night 0 rulesets compiled to the exact answers of Rule Language §1.7; rule order, rule reuse and the parallel AI fallback |

`npm run replay` (`scripts/replay.mjs`) replays Night 0 against a running service and compares status, decision, reasons, matched rules, actions, `balance_after` and facts. It passes 40/40 checks against the live URL, including 10 nights replayed in parallel.

The two type-check configs are split so Node-only code can't slip into the Worker, and tests never import `src/night.ts`, which needs the Workers runtime.

## Project layout

```
src/
  index.ts       HTTP routes: GET /health, POST /decide
  validate.ts    stateless 400 checks for every event type
  night.ts       Night Durable Object: load and save a night's state
  sequencer.ts   seq order, gap timer, duplicates, 400s and 409s that need state
  pipeline.ts    one event's effect: rulesets, verdicts, money pipeline
  compiler.ts    English rule text to compiled rules; Workers AI fallback
  keywords.ts    the Rule Language §2 keyword table as data
  subjects.ts    second subject matcher used by the compiler
  facts.ts       built-in facts and the 49 features
  evaluate.ts    operators, rule order, combine(), facts block
  time.ts        Dhaka hour and date, minute math
  types.ts       shared types between the layers
scripts/replay.mjs   Night 0 replay against any URL
tests/               node:test suites
docs/                problem statement, rule language, rulebook, Night 0, team plan
```

## AI tools used

<!-- TEAM: confirm this list before submission (RB §3.1). Add every assistant any member used. -->

- **Coding assistants:** Claude Code (Anthropic) was used for writing and reviewing code, tests and documentation. Every change was read, tested and merged by a team member.
- **In the running service:** Cloudflare Workers AI, model `@cf/zai-org/glm-4.7-flash`, only as the compiler's fallback for a subject phrase the parser can't map. Its answer is accepted only if it is a keyword from the table.

## Credits

- [Hono](https://hono.dev) (MIT) for HTTP routing.
- [Wrangler](https://developers.cloudflare.com/workers/wrangler/) (MIT or Apache-2.0), with Cloudflare Workers, Durable Objects and Workers AI.
- [TypeScript](https://www.typescriptlang.org) (Apache-2.0) and `@types/node` (MIT).
- Node.js and its built-in test runner.
- The problem statement, rule language, rulebook and Night 0 sample in `docs/` come from the organisers of Byte City, RUET CSE Fest 2K27.

Team curl-marx: Samonwita Sarker, Pratik Dev, Radiul Walee and Dipika Nath.
