# Tideline

**Read the audit before the audit.** Tideline forecasts what a workers' compensation premium audit will find while the policy is still in force, says why, cites the evidence, and turns completed audits into underwriting rules.

Live: https://tideline.sudeepgowda.tech · Desk: https://tideline.sudeepgowda.tech/desk/ · Walkthrough on YouTube: https://youtu.be/5BTYa3R8sHM

https://github.com/user-attachments/assets/6a1688ad-8154-420d-a06f-b0d673b94cad

A workers' comp policy is priced on payroll the business *estimates* at submission. The premium audit finds out what really happened, typically two or three months after the policy ends, and the carrier then bills (or refunds) the difference. In between, the business may hire a crew, start a riskier kind of work, or pay subcontractors who have no insurance of their own. Tideline watches that gap.

> Independent prototype. It is built around the outputs NeuralMetrics' public product pages say GIA, Classification, Risk Intelligence, ARKUS and CHRIS produce. It is not affiliated with NeuralMetrics and uses none of its data. Every business, person and figure in the demo book is synthetic.

## What it does

| | |
|---|---|
| **Nowcast** | For every policy in force: the audit premium as P10 / P50 / P90, as of any date, refreshed as signals arrive. |
| **Explain** | Names the driver (under-declared payroll, new operations, misclassification, uninsured subcontractors, return premium) and cites each piece of evidence. Model-written notes are checked: citations to ids that don't exist are removed. |
| **Choose audits** | Ranks expiring policies by expected premium movement and recommends a field audit, a mail/phone audit, or a waiver. |
| **Learn** | Explains each completed audit from the audit itself, tests segments of the book (broker, trade, "Classification disagreed", "declared no subs"), and emits a guideline rule only when its 95% Wilson lower bound beats the book's rate. Output is CSV, a file type GIA accepts for guidelines (the column layout is mine). |

## How it works

```
events (submission, policy_bound, signal, audit_completed)
  └─ append-only log (node:sqlite, idempotent by id, cursors on arrival order)
       ├─ resolver: which policy is this signal about?    -> matches
       └─ reader:   what class of work does its text say? -> readings
            └─ nowcast(policy, asOf): Monte Carlo over five modules -> P10/P50/P90 + evidence
                 ├─ explain   (LLM phrases computed facts; template fallback)
                 ├─ queue     (expected |audit - estimate|)
                 └─ feedback  (audit findings -> Wilson-gated rules -> GIA CSV)
```

- **Entity resolution** (`src/engine/match.ts`): a weighted vote over FEIN, website domain, phone, Jaro-Winkler name-token similarity, city and street, with a margin check against the runner-up. Look-alike businesses (same trade, similar name, sometimes the same city) are planted in every book and must not attach.
- **Reading text** (`src/engine/classify.ts`): a model returns class codes, each with a quote that must appear in the source (case- and spacing-insensitive) or the code is dropped. A keyword reader always runs as a safety net and can only add codes. Without any key, keywords alone.
- **Audit rules** (`src/domain/rules.ts`): overtime premium excluded (one third at time and a half), officer pay held between state minimum and maximum, payments to subcontractors without a certificate counted as payroll, clerical/sales only for exclusive duties. Rates and limits are illustrative.
- **Nowcast** (`src/engine/nowcast.ts`): modules for headcount growth (with change-point timing), new operations (a class first seen after binding, not on the policy), misclassification (Classification's code at submission plus supporting evidence), uninsured subcontractors (permits naming subs with no certificate), and pay-as-you-go actuals (overtime excluded, recency-weighted projection, off-policy classes split out). 400 seeded samples per forecast.
- **LLM** (`src/engine/llm.ts`): one OpenAI-compatible client for Groq, Mistral or OpenAI. The live site runs with `LLM_CACHE=off`: every note, signal reading and pasted-text reading is a real model call, made server-side by a Vercel function (`api/index.mjs`) that runs the engine's own source; the key is an encrypted server environment variable and never reaches the browser. Calls are rate limited per address, and a posted signal is applied to a fresh copy of the book. Offline evaluation runs can cache answers on disk (`data/llm-cache.json`) so a report is reproducible.

## Results (synthetic, with caveats)

Ten re-draws of the same 48-policy scenario mix with different random seeds, none of them used for tuning; keyword reader (`npm run heldout`, `data/heldout.json`):

| | mean | range |
|---|---|---|
| Right driver the day before expiry | 46.8 / 48 | 46 to 48 |
| Forecast error at expiry (vs the carrier's estimate) | 4.6% (vs 22.4%) | 3.3% to 6.0% |
| Alert precision / recall at expiry | 98.9% / 97.3% | |
| Audits inside the P10–P90 range | 40.4 / 48 | 37 to 43 |
| In-term changes flagged before expiry | 19.2 / 20 | 18 to 20 |
| Median warning before the audit (in-term changes) | 234 days | 190 to 272 |
| Premium movement in the top quarter Tideline would audit | 73% (by premium size: 31%) | 66% to 78% |
| False alarms on overtime-heavy accounts | 0 (naive payroll diff: 1 per book) | |
| Entity-resolution precision | 99.7% | 99.4% to 100% |

What these do **not** show: real-world accuracy (that needs a carrier's audited book), real signal coverage (synthetic businesses all have websites, job posts and permits), or filed rates. I wrote both the generator and the engine. Misclassification is mostly visible at binding (Classification disagrees with the application), so it is reported apart from the in-term figures. On this data the language model adds little to classification (keywords alone find the true class in about 92% of texts; with the model, 100% on the demo book) and nothing to driver accuracy; its main job is the underwriter note.

## Run it

Node 22.18+.

```bash
npm install
npm test                       # 21 tests: rules, matching, quotes, replay, forecast modules, end to end
npm run typecheck
LLM_PROVIDER=none node src/cli.ts build     # offline reports: metrics against the planted truth, guidelines
node src/cli.ts heldout                     # the ten-book evaluation
npm run api                                 # REST on :8790
npm run mcp                                 # MCP server on stdio
cd web && npm install && npm run dev        # the site on :4410 (proxies /api to the API on :8790)
```

To use a model, copy `.env.example` to `.env` and set `LLM_PROVIDER` (groq | mistral | openai) and its key.

### REST

```
GET  /v1/book?asOf=2025-10-01
GET  /v1/policies?asOf=
GET  /v1/policies/:id/nowcast?asOf=
GET  /v1/policies/:id/explain?asOf=
GET  /v1/audit-queue?asOf=
GET  /v1/policies/:id/detail         forecast series, evidence, audit
GET  /v1/story                       the homepage policy, month by month
GET  /v1/guidelines?asOf=            (and /v1/guidelines.csv)
POST /v1/classify                    read the class of work in a text (model call)
POST /v1/signals                     validated with zod, then matched, read and re-forecast
```

### MCP tools

`list_alerts`, `get_nowcast`, `explain_policy`, `audit_queue`, `suggested_guidelines`, `ingest_signal`. Example client config:

```json
{ "mcpServers": { "tideline": { "command": "node", "args": ["src/mcp/server.ts"], "cwd": "/path/to/tideline" } } }
```

## Layout

```
src/domain      class codes, audit remuneration rules, record types
src/data        synthetic book generator (scenarios, decoys, CHRIS-style audits)
src/engine      match, classify, nowcast, explain, queue, feedback, llm
src/pipeline    event store, consumers, engine read model
src/eval        metrics against planted truth
src/api src/mcp REST and MCP servers
web/            the site (Vite, three.js, GSAP, Lenis)
data/           book, truth, cached model answers, metrics, held-out results
```
