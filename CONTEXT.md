# Final Destination: full context (read this first)

Everything a teammate or a fresh AI session needs. Written Mon Dec 21 2026, before build time. No code exists yet: all code is written on the night.

**One line:** see how your app dies on OpenAI launch day, then cheat death.

---

## 1. The event: The Founder Wishlist: an AI Hackathon
- **When/where:** Mon Dec 21 2026, 4:00–9:00 PM, Founders Cafe, 90 Gold St, San Francisco (AngelList HQ, ground floor). Presented by AngelList and Founders Cafe. Page: https://luma.com/tbo1cxa2
- **Schedule:** 4:00 doors, coffee · 4:30 food, kickoff, live AI-building demo · **5:00 doors close (no entry after), build starts** · **7:30 hard stop, submit link** · 7:40 demos · 8:45 winners · 8:50 drinks.
- **Rules:** solo or pairs (max 2), any AI tool, **everything built on the night**, fake data is fine, "one screen and one magic moment beats a half-finished app". 60-second live demo, then each judge asks one quick question.
- **Scoring:** problem fit (does it grant the wish?), technical execution, product and UX, the demo.
- **Prizes:** $350+ for the top 3. About 30 people: founders, engineers, designers, first-time builders.
- **Tools they suggest:** Lovable, Bolt, v0, Replit, Claude Code, Cursor, Codex, Copilot; Vercel, Netlify, Cloudflare Pages; Supabase, Firebase, Neon. Bring laptop + charger, be logged in before arriving.

### The wishes on their wall
1. **"I wish my startup could survive the next big AI launch."** Their idea: a radar that scores which features are at risk and drafts plan B. **← we grant this one, our way.**
2. "I wish every VC were one intro away." (warm-intro map)
3. "I wish hiring my first engineer took a week, not a quarter." (job post + take-home + scorecard)
4. "I wish I knew which SF events are worth going to." (go / skip / leave early) — organizers wrote "(Definitely this one.)"
5. "I wish I could explain my startup to my family at the holidays." (family-dinner simulator)
6. Also mentioned: investor updates that write themselves, understanding my cap table, practicing my pitch on a real VC. Bring-your-own wishes allowed.

### Judges (public info only)
- **Jelle Maas** — host; Founding Software Engineer at SafeAgent. Netherlands-based engineer whose public GitHub (github.com/Typiqally) is tooling for AI coding agents: lintropy (lint rules for humans and coding agents, Rust), tokenboard (macOS menu-bar summary of Claude Code/Codex usage and cost), rcodex (Rust terminal controller for Codex). Values: real, working developer tooling and systems thinking.
- **Sean Bovell** — co-host; Founder and CEO at ReRoute. Applied math background (SF State). Values: clean logic, real math, something founders would use.
- **Harshaneel Gokhale** — Engineering Manager, USVC at AngelList. USVC = AngelList's venture fund open to US investors from $500 (launched Apr 2026). Values: working engineering shown live; downtime and spend as real money.
- **AngelList context:** AngelList Link (Jul 2026) is a read-only MCP server for fund data, with "AI prepares the action, a human approves" on the roadmap. Founders Cafe is AngelList's invite-only coworking and event space.

### What the room will mostly build
Many people will pick the family-dinner simulator and the SF-events sorter (easy, beginner-friendly). Few will build something with a real algorithm. Our edge: real math, live animation, an actual fix.

---

## 2. The product: Final Destination
In the Final Destination movies, death arrives as a chain reaction. On launch day, a startup dies the same way.

**The real-world hook:** big AI launches overload AI providers. When OpenAI launched image generation in March 2025, Sam Altman posted that "our GPUs are melting" and OpenAI added temporary rate limits. When your AI provider slows down and starts rejecting requests, your app retries every failed call, the retries pile up, your database connection pool fills, and the whole app goes down. Nobody notices until it happens.

### What it does (4 steps)
1. **Connect:** paste a GitHub repo (supported stack for tonight: Next.js + OpenAI SDK + Postgres/Supabase). It reads real settings from the code: AI SDK `maxRetries` and `timeout`, DB pool size, serverless concurrency, and whether there is backoff, a queue or a circuit breaker. Unknown values fall back to editable defaults shown on screen.
2. **Break:** run the **"OpenAI launch day"** scenario on a model of that stack: provider latency ×8, a share of requests rejected (HTTP 429), user traffic spike. Watch the cascade animate and fail.
3. **Solve:** an optimizer re-runs the simulation hundreds of times over the settings (retries, backoff with jitter, timeouts, pool size, concurrency cap, circuit breaker, queue) and finds **the cheapest settings that survive**.
4. **Fix:** output the exact code change (a diff, ideally a pull request) that applies those settings.

### The algorithms (all real, all must be in the code)
- **Discrete-time queueing simulation** (e.g., 100 ms ticks) of a small service graph: Client → Serverless API → Postgres pool → AI provider. Each node: capacity/concurrency, service time, queue, timeout. Requests can retry with the code's real retry policy (immediate, exponential, exponential with jitter).
- **Little's law** (L = λW) to show why queues explode when wait time grows; **Erlang C** for the probability a request waits at a pool of c servers. Use them for the on-screen explanation and as a sanity check of the sim.
- **Retry amplification:** with retries r and failure rate p, offered load ≈ λ·(1 + p + p² + … + pʳ). This is the "chain reaction" number to show on screen.
- **Optimizer:** grid or hill-climbing search over the settings; objective = survive (error rate and p95 latency under thresholds) at minimum cost (fewer instances, fewer wasted AI calls). Show "tried 400 configurations in 2 s".
- Do **not** claim anything that isn't implemented. If a judge asks "is that real?", the answer must be yes.

### The screen (one screen)
- Left: repo input + detected settings (editable chips).
- Center: animated stack graph; dots flow along edges; nodes turn yellow → red; a big "time of death" clock.
- Right: live numbers: requests/s offered vs served, retry amplification ×, failed requests, p95 latency, AI spend per minute.
- Buttons: **OpenAI launch day** · **Cheat death** (runs the optimizer) · **Get the fix** (diff/PR).
- After the fix: run again, everything stays green, final line "You survived."

---

## 3. The 60-second demo
1. (0–8 s) "Every founder's wish on that wall: survive the next big AI launch. Here's how your app actually dies on launch day."
2. (8–25 s) Paste the demo repo → settings detected → press **OpenAI launch day**. Latency jumps, 429s start, retries multiply (×6.2), the DB pool fills, everything goes red: "Dead at 2:14. 31K failed requests."
3. (25–45 s) Press **Cheat death**: "Tried 400 configurations." It picks backoff with jitter, a circuit breaker and a queue. Run again: green. "You survived."
4. (45–60 s) Press **Get the fix**: the code diff appears. "Real queueing math, your real settings, one pull request. Final Destination."

Rules: the demo input is behind a button (no live typing), big font for the projector, rehearse 3 times, record a backup screen video at 7:20.

### Likely judge questions
- "Are these numbers real?" → The math is real queueing theory (Little's law, Erlang C, retry amplification); settings are read from your code; limits you can't read from code are editable on screen.
- "Isn't this just load testing?" → Load testing hits your real servers and costs money; this simulates the failure in seconds before launch and then searches for the fix.
- "Why not just ask ChatGPT?" → ChatGPT can't run 400 simulations and prove a configuration survives; the optimizer does.

---

## 4. Build plan (5:00–7:30)
| Time | Do |
|---|---|
| 5:00–5:15 | Vite + React + TypeScript app, deploy an empty page to Vercel immediately (link works from minute 15). |
| 5:15–6:00 | Simulation engine (pure TS, no UI): nodes, ticks, queues, timeouts, retry policies; unit-check with Little's law. |
| 6:00–6:30 | Animated graph + live numbers panel; "OpenAI launch day" scenario. |
| 6:30–6:50 | Optimizer (grid/hill-climb) + "Cheat death" button. |
| 6:45 | **Redeploy no matter what.** |
| 6:50–7:10 | Repo reader (GitHub API, regex for OpenAI client options and pool size) + fix diff; fall back to a built-in demo repo if the network is bad. |
| 7:10–7:30 | Polish, demo mode, rehearse, record backup video, submit link. |

### Practical rules
- One screen, no login, no database needed.
- Keep secrets out of the repo. If a GitHub token is needed, it lives only in Vercel env vars.
- Wi-Fi backup: phone hotspot; the demo repo's settings are also bundled so the demo works offline.
- Prepare a small public demo repo (Next.js + OpenAI SDK + `pg` pool with default retries) during build time.
- Nothing is copied from earlier projects. Everything is written tonight.

---

## 5. Names we considered
Final Destination (chosen) · This Is Fine · Oops All Retries · Not Great, Not Terrible · Crash Test Dummy · Hold My Beer · Firebreak · Hugproof.
