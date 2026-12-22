<!-- final-destination-launch-check -->
# Time of death: 9:08
> [!CAUTION]
> **Merge this and launch day dies.** OpenAI slows down, so nobody can log in.

```diff
@@ LAUNCH DAY SIMULATION: 50,000 visitors, the AI slows down @@
- THIS PR        DEAD AT 9:08   45 min down   $5,960 lost   holds 16,700 visitors
+ WITH THE FIX   SURVIVES        0 min down     $560 lost   holds 500,000+ visitors
  BEFORE         SURVIVES        0 min down     $560 lost   holds 500,000+ visitors
```

### How it spreads
```mermaid
%%{init: {"theme":"base","themeVariables":{"fontSize":"15px","lineColor":"#8b949e"}}}%%
flowchart LR
  s0["<b>9:05</b><br/>OpenAI slows down"]:::start
  s1["<b>9:08</b><br/>Every database<br/>connection is<br/>taken"]:::hurt
  s2["<b>9:08</b><br/>Nobody can log in"]:::hurt
  s3["<b>9:24</b><br/>Support is<br/>flooded"]:::dead
  s0 --> s1 --> s2 --> s3
  classDef start fill:#161b22,stroke:#8b949e,color:#f0f6fc
  classDef hurt fill:#1f1416,stroke:#e5534b,color:#f0f6fc
  classDef dead fill:#e5534b,stroke:#e5534b,color:#ffffff
```

```mermaid
%%{init: {"theme":"base","xyChart":{"width":900,"height":300},"themeVariables":{"xyChart":{"backgroundColor":"#0d1117","titleColor":"#f0f6fc","plotColorPalette":"#8b949e, #e5534b","xAxisLabelColor":"#8b949e","xAxisTitleColor":"#8b949e","xAxisTickColor":"#30363d","xAxisLineColor":"#30363d","yAxisLabelColor":"#8b949e","yAxisTitleColor":"#8b949e","yAxisTickColor":"#30363d","yAxisLineColor":"#30363d"}}}}%%
xychart-beta
  title "Pages that load, %"
  x-axis "Hour of the day" 8 --> 13
  y-axis 0 --> 100
  line [100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100]
  line [100, 100, 100, 100, 100, 100, 86, 69, 58, 66, 63, 74, 81, 65, 70, 86, 67, 74, 87, 61, 86, 76, 76, 82, 93, 92, 100, 100, 100, 100, 100]
```
<sub>Red: this pull request. Grey: before.</sub>

### Cause of death
- `demo-app/app/api/chat/route.ts:7` A database connection stays taken while the app waits for the AI. There are 10 per server, so slow answers use up all of them and every page has to wait.
- `demo-app/app/api/chat/route.ts:7` When the AI call fails, the database connection is never given back.

> [!TIP]
> **Cheat death.** With the patch below, the same day ends with 0 minutes down, and you hold 500,000+ visitors.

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

<sub>A simulation, not a measurement of your app. Assumed: 50,000 visitors, $20 a sale, 30% sign up and 10% of those pay, 4 AI questions each, 2 servers, up to 20 under load, and the time per page, query and AI answer. Change them in the workflow. + means it still survived 500,000, the most we test.</sub>
