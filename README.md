# Night Watch

Fraud decision service for the Night Watch problem, built with Hono and TypeScript on Cloudflare Workers.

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
