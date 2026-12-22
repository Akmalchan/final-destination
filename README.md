# Final Destination

**Live your launch day before it happens.**

Built at The Founder Wishlist hackathon, December 21, 2026. It grants two wishes from the wall:

> "I wish my vibe-coded app were safe to launch."
>
> "I wish my startup could survive the next big AI launch."

Final Destination simulates your whole company on launch day: visitors, servers, database, OpenAI, payments and support. It plays the day minute by minute, shows what breaks first, how it spreads and what it costs, then tries about 1,000 plans and writes the winner as a code change.

## The demo

PocketChef ([`demo-app/`](demo-app)) is a small Next.js, OpenAI and Postgres app. 50,000 people come, and OpenAI gets slow at 9:05.

| | Today | With the fix |
|---|--:|--:|
| Minutes down | 45 | 0 |
| Money lost | $5,960 | $560 |
| Signups lost | 2,027 | 0 |

1. **Launch day.** Chats wait for OpenAI and hold every database connection. At 9:08 nobody can log in. By 9:24 support is flooded.
2. **What broke.** The chain from the first cause to the last effect, and the lines of code behind it.
3. **The fix.** 1,008 plans. Every plan that keeps the connection open during the AI call fails (0 of 504). Every plan that closes it first survives (504 of 504).
4. **The code.** A patch for the real files, ready for `git apply`.

## The GitHub bot

It simulates launch day before and after a pull request, and comments with what breaks, the line that causes it and the fix. It reads your code as text and never runs it.

```yaml
name: Launch check
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  simulate:
    runs-on: ubuntu-latest
    steps:
      - uses: Akmalchan/final-destination@main
        with:
          visitors: '50000'
          scenario: ai-slow
```

All options are in [`action.yml`](action.yml).

## Real projects have had this bug

| Project | What happened | Source |
|---|---|---|
| Dify (163k stars) | Chat requests hold a database connection for the whole model call. In the reporter's test of 60 chats at once, 0 of 60 were answered (streaming, pool of 30 + 10). Open. | [dify#46278](https://github.com/langgenius/dify/issues/46278) |
| paperless-ngx (49k stars) | AI calls held a pooled connection for "seconds to minutes", so normal pages could time out. Fixed by releasing it around the call, which is the same fix we write. | [paperless-ngx#12983](https://github.com/paperless-ngx/paperless-ngx/pull/12983) |
| Local Deep Research (9.8k stars) | About 2 hours into one long AI run, all 60 connections were gone and a restart was needed. The report points to a connection leak. | [local-deep-research#5202](https://github.com/LearningCircuit/local-deep-research/issues/5202) |

OpenAI slows down often enough to trigger it: [Nov 25, 2024](https://status.openai.com/incidents/01JMYB4BYHJWDV9A51ZPA86YBQ/write-up) (API timeouts and 503s), [June 10, 2025](https://status.openai.com/incidents/01JXCAW3K3JAE0EP56AEZ7CBG3/write-up) (15 hours until everything was back), and the [March 2025 image launch](https://www.nbcnewyork.com/news/business/money-report/chatgpts-viral-image-generation-ai-is-melting-openais-gpus/6202614/), when OpenAI had to limit its own feature.

These are Python projects. Our reader handles JavaScript and TypeScript, so we show them as proof of the problem, not as apps we scanned.

## How it works

```mermaid
flowchart LR
  repo["Your repo"] --> reader["Code reader<br/>settings + file:line"]
  launch["Your launch<br/>people, price, day"] --> model["Company model"]
  reader --> model
  model --> engine["Engine<br/>every request, 1,440 minutes"]
  engine --> out["What broke, your limit, the cost"]
  engine --> plans["About 1,000 plans<br/>fast queue model"]
  plans --> crowds["Best 8 replayed by the engine<br/>on 12 new crowds"]
  crowds --> patch["Patch writer"]
```

| Part | File | What it does |
|---|---|---|
| Reader | [`src/repo/reader.ts`](src/repo/reader.ts) | Finds retries, timeouts, pool size, and connections held during an AI call |
| Engine | [`src/company/engine.ts`](src/company/engine.ts) | Discrete-event simulation of a whole day, every visitor and request |
| Fast model | [`src/company/fluid.ts`](src/company/fluid.ts) | The same company as flows and M/M/c queues, a few milliseconds a day |
| Plans and search | [`src/company/plans.ts`](src/company/plans.ts), [`src/company/search.ts`](src/company/search.ts) | Builds the plans, screens them, replays the best on new crowds, finds your limit |
| Patch writer | [`src/repo/patch.ts`](src/repo/patch.ts) | Edits the source and prints a unified diff |
| Bot | [`bot/`](bot), [`action.yml`](action.yml) | Runs all of this on a pull request |

It runs in your browser. There is no server, no login and **no AI in the loop**.

The app screens plans with the fast model, so the number of survivors it shows (568) is an estimate. The full engine says 504. On 200 random days the two gave the same verdict 194 times. The winner is always judged by the full engine.

## Checked against the real app

We also ran the real thing: PocketChef on a real Next.js server, with the real `pg` pool, Postgres 17 and the OpenAI SDK, talking to a fake OpenAI that turns slow and rejects calls. One server, 45 seconds of launch traffic, one run each. The simulator got the same load.

This table checks our first simulator ([`src/sim`](src/sim)), which plays three minutes. The full-day engine is newer. Given about the same load, it says 4.8% of logins work before the fix (real: 2.1%) and 100% after (real: 100%).

| During the launch | Before, real | Before, simulated | After the fix, real | After, simulated |
|---|---|---|---|---|
| Login pages answered within 8 s | **2.1%** (91 of 4,256) | 1.4% | **100%** (2,773 of 2,773) | 100% |
| Chats with a real AI answer | 22 of 428 | 21 of 462 | 304 of 427 | 308 of 450 |
| Chats with a polite fallback | 0 | 0 | 119 | 140 |
| Chats that failed | 406 | 441 | 4 | 2 |

The login page dies because it shares one database pool with the chat API. Our first demo app didn't share it (Next.js gave each its own copy), and there only chat died. If your app has separate pools, the simulator overstates how many pages go down. The limit of 100 requests per server was not part of this test.

Script: [`reality/run.mjs`](reality/run.mjs). Raw numbers: [`reality/results.json`](reality/results.json).

## Assumptions and limits

- It is a model. It shows how a failure happens and compares plans. It does not predict exact numbers for your company.
- Read from your code: retries, timeouts, pool size and how connections are used. When an option isn't set, we use the library's default.
- Typed in or assumed: visitors, price, signup and pay rates, how slow OpenAI gets, time per page and query, and how many people refresh or write to support. The list is `ASSUME` in [`engine.ts`](src/company/engine.ts).
- "Down" means fewer than half of page loads work in that minute. Database CPU is not modelled.
- The reader handles JavaScript and TypeScript with Postgres. It can miss unusual code, so check the settings it shows.
- Review the patch before you merge it.

## Run it

```bash
npm install
npm run dev    # http://localhost:5199
npm test
npm run build
```

## Prior art

The ideas have good company. No code was copied from these projects:

- [Breakscale](https://github.com/workersio/breakscale) (MIT): a system design simulator you load until it breaks. Inspiration for showing individual requests.
- [RetryStorm](https://github.com/syedshah7214/retrystorm) (MIT): simulates retry storms and compares policies. Inspiration for modeling wasted work after a timeout.
- John D. C. Little, "A Proof for the Queuing Formula: L = λW" (1961), and A. K. Erlang's work on telephone traffic (1917).

What we add: it starts from your code, searches for the fix, and writes the patch.
