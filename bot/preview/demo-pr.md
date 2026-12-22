<!-- final-destination-launch-check -->
# Time of death: 9:08
> [!CAUTION]
> **Do not merge.** OpenAI slows down, so nobody can log in. 45 minutes offline and $5,960 in lost sales on launch day.

**[Open the full report](http://localhost:5199/#/app/r/eyJjIjp7Imluc3RhbmNlcyI6MiwicG9vbE1heCI6MTAsInBvb2xXYWl0TXMiOjAsImhvbGRzQ29ubiI6dHJ1ZSwibGVha3NPbkVycm9yIjp0cnVlLCJzZGtSZXRyaWVzIjoyLCJhcHBSZXRyaWVzIjoyLCJ0aW1lb3V0TXMiOjYwMDAwMCwiYWlDYXAiOjAsImJyZWFrZXIiOmZhbHNlLCJmYWxsYmFjayI6ZmFsc2UsImRiTWF4IjoxMDAsImF1dG9zY2FsZSI6dHJ1ZSwibWF4SW5zdGFuY2VzIjoyMCwid2FpdGluZ1Jvb20iOjAsInBheUxhdGVyIjpmYWxzZSwic3VwcG9ydFN0YWZmIjoyfSwibCI6eyJ2aXNpdG9ycyI6NTAwMDAsInNpZ251cFJhdGUiOjAuMywicGF5UmF0ZSI6MC4xLCJwcmljZSI6MjAsImNoYXRzUGVyVXNlciI6NCwiYWlDb3N0IjowLjAxLCJsYXVuY2hNaW51dGUiOjU0MCwic3Bpa2UiOjUsImFpTXMiOjE1MDAsImFpU2xvd1giOjEwLCJhaVJlamVjdFNoYXJlIjowLjI1LCJhaVRyb3VibGUiOls1NDUsNzQwXSwicGF5VHJvdWJsZSI6WzAsMF0sInNjZW5hcmlvIjoiYWktc2xvdyJ9fQ)** and watch this launch day minute by minute.

### Cause of death
`demo-app/app/api/chat/route.ts:7` 
A database connection stays taken while the app waits for the AI. There are 10 per server, so slow answers use up all of them and every page has to wait.

`demo-app/app/api/chat/route.ts:7` 
When the AI call fails, the database connection is never given back.

### The damage
| 50,000 visitors, the AI slows down | Before | This PR | With the fix |
|---|--:|--:|--:|
| Visitors you can take | 500,000+ | **16,700** | 500,000+ |
| Minutes offline | 0 | **45** | 0 |
| Sales lost | $560 | **$5,960** | $560 |
| Signups lost | 0 | **2,027** | 0 |
| Failed requests | 1,084 | **12,598** | 1,084 |
| Slowest page load | 150 ms | **8.4 s** | 150 ms |
| Support tickets | 30 | **312** | 30 |

### How it spread
| Time | What happened |
|--:|---|
| **9:05** | OpenAI slows down |
| **9:08** | Every database connection is taken |
| **9:08** | Nobody can log in |
| **9:24** | Support is flooded |

### The whole launch, every 5 minutes
```diff
@@ THIS PR       8:00        9:00        10:00       11:00       12:00
- Pages load     █████████████▆▆▅▆▄▅▆▇▄▅▇▅█▄▆▇▅▇▇▅▆▆▆▆█▄▅▇▇▇▅▇▆▅█▇▇▇█████████  low 0%
- Database full  ▁▁▁▁▁▁▁▁▁▁▁▁▁█▇████▇▇▇██▆▆██▇▇▇▇▇▆█▆▆▆██▇▅▇▇▇██▇███▇▁▁▁▁▁▁▁▁  top 100%
- Waiting for DB              ▁▂▂▂▃▃▂▁▃▂▁▃▁▂▁▁▂▁▁▂▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁          top 157
- Waiting for AI ▁▁ ▁▁▁▁▁ ▁▁▁▁▃▃▄▄▄▄▄▅▄▄▄▄▄▄▄▃▃▃▃▃▂▂▂▃▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▁▁▁▁▁▁▁▁  top 49
- Support line                ▁▁▁▁▂▂▂▃▃▄▄▄▄▄▅▅▅▆▆▆▆▆▇▇▇▇▇▇▇▇█████████████████  top 246
- Sales lost                  ▁▁▁▁▁▂▂▃▃▃▄▄▄▄▅▅▅▅▅▆▆▆▆▆▆▇▇▇▇▇▇████████████████  $5,960
@@ WITH THE FIX  8:00        9:00        10:00       11:00       12:00
+ Pages load     ████████████████████████████████████████████████████████████  low 100%
+ Database full   ▁  ▁ ▁  ▁ ▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁ ▁▁▁▁▁▁▁▁▁▁▁  top 4%
+ Waiting for DB                                                               top 0
+ Waiting for AI ▁▁ ▁▁▁▁▁ ▁▁▁▁▄▅▆▇▆▇▆▆▆▆▆▅▅▅▅▅▄▄▄▄▃▄▄▃▄▃▄▃▃▃▃▃▃▃▃▃▂▂▂▁▁▁▁▁▁▁▁  top 66
+ Support line                  ▁▁▁           ▁▁            ▁▁                 top 2
+ Sales lost                     ▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁  $560
```

> [!TIP]
> **Cheat death.** We applied this patch and ran the same day again: 0 minutes offline, room for 500,000+ visitors.

<details><summary><b>Show the patch</b></summary>

```diff
diff --git a/demo-app/app/api/chat/route.ts b/demo-app/app/api/chat/route.ts
--- a/demo-app/app/api/chat/route.ts
+++ b/demo-app/app/api/chat/route.ts
@@ -4,7 +4,7 @@
 export async function POST(req: Request) {
   const { userId, text } = await req.json();
 
-  const db = await pool.connect();
+  const db = pool; // one connection per query, never held during the AI call
   const history = await db.query(
     'select role, content from messages where user_id = $1 order by id desc limit 10',
     [userId],
@@ -17,7 +17,6 @@
     'assistant',
     reply,
   ]);
-  db.release();
 
   return Response.json({ reply });
 }
```

</details>

### Fix it with AI
Paste this into Claude Code or Cursor:

```
Fix this launch day problem in the code of this pull request.

What is wrong:
- demo-app/app/api/chat/route.ts, line 7: A database connection stays taken while the app waits for the AI. There are 10 per server, so slow answers use up all of them and every page has to wait.
- demo-app/app/api/chat/route.ts, line 7: When the AI call fails, the database connection is never given back.

What to change:
- Do not hold a database connection or transaction while waiting for the AI.
- Always give the database connection back, also when the AI call fails.

Don't change anything else.
```

<sub>A simulation, not a measurement of your app. Assumed: 50,000 visitors, $20 a sale, 30% sign up and 10% of those pay, 4 AI questions each, 2 servers, up to 20 under load, and the time per page, query and AI answer. Change them in the workflow. + means it still survived 500,000, the most we test.</sub>

**Final Destination** · Live your launch day before it happens. **[Test your own app →](https://final-destination-nu.vercel.app/#/app)**
