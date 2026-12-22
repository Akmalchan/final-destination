<!-- final-destination-launch-check -->
## This change breaks your launch day
Simulated: 50,000 visitors, the AI slows down. OpenAI slows down, so nobody can log in.

| | Before | After | With the fix |
|---|--:|--:|--:|
| Visitors you survive | **500,000+** | **16,700** | **500,000+** |
| Minutes down | 0 | 45 | 0 |
| Lost sales | $560 | $5,960 | $560 |

```mermaid
%%{init: {"themeVariables": {"xyChart": {"plotColorPalette": "#2da44e, #cf222e"}}}}%%
xychart-beta
  title "Pages that load, %"
  x-axis ["8:00", "8:30", "9:00", "9:30", "10:00", "10:30", "11:00", "11:30", "12:00", "12:30", "13:00"]
  y-axis 0 --> 100
  line [100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100]
  line [100, 100, 71, 68, 72, 76, 78, 78, 95, 100, 100]
```
Green: before. Red: after.

**Why**
- `demo-app/app/api/chat/route.ts:7` A database connection stays taken while the app waits for the AI. There are 10 per server, so slow answers use up all of them and every page has to wait.
- `demo-app/app/api/chat/route.ts:7` When the AI call fails, the database connection is never given back.

<details><summary><b>Show the fix</b></summary>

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

<sub>A simulation, not a measurement of your app. Assumed: 50,000 visitors, $20 a sale, 30% sign up and 10% of those pay, 4 AI questions each, 2 servers, up to 20 under load, and the time per page, query and AI answer. Change them in the workflow. + means it still survived 500,000, the most we test.</sub>
