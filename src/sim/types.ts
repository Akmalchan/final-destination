/** What we read from the code (or let you edit). These are the knobs the solver turns. */
export interface Settings {
  /** Server instances. Each one has its own Postgres pool. */
  instances: number;
  /** pg `max`: connections per instance. */
  poolMax: number;
  /** pg `connectionTimeoutMillis`: how long to wait for a connection. 0 = forever. */
  poolWaitMs: number;
  /** The route keeps its database connection checked out while it waits for the AI. */
  holdsConn: boolean;
  /** `pool.connect()` with no `finally`: an exception means the connection is never returned. */
  leaksOnError: boolean;
  /** OpenAI SDK `maxRetries` (backs off between tries). */
  sdkRetries: number;
  /** Retries in the app's own loop, wrapped around the SDK. */
  appRetries: number;
  /** OpenAI SDK `timeout`. */
  timeoutMs: number;
  /** Most AI calls in flight per instance. 0 = no limit. */
  aiCap: number;
  /** Stop calling the AI while most calls fail. */
  breaker: boolean;
  /** When the AI is unavailable, answer with a polite message instead of an error. */
  fallback: boolean;
}

/** The disaster. Assumptions, all editable on screen. */
export interface World {
  pageRps: number;
  chatRps: number;
  trafficX: number;
  aiMs: number;
  slowX: number;
  /** Share of AI calls the provider rejects with a 429 during the launch, whatever you do. */
  rejectShare: number;
  /** Your own AI rate limit, calls per second, during the launch. */
  aiLimitRps: number;
  launchAt: number;
  launchEnd: number;
  end: number;
  pageDbMs: number;
  chatDbMs: number;
  pagePatience: number;
  chatPatience: number;
  /** Chance that somebody who gave up hits refresh. */
  refresh: number;
  /** Requests one instance can work on at once. */
  slots: number;
}

export const WORLD: World = {
  pageRps: 40, chatRps: 6, trafficX: 3, aiMs: 1500, slowX: 8, rejectShare: 0.25, aiLimitRps: 15,
  launchAt: 20, launchEnd: 140, end: 180, pageDbMs: 20, chatDbMs: 20,
  pagePatience: 8, chatPatience: 30, refresh: 0.5, slots: 100,
};

export type Kind = 'page' | 'chat';
export type Outcome = 'ok' | 'fallback' | 'fail';
export type FailWhy = 'gave up' | 'ai error' | 'no connection' | 'server full';

export interface Second {
  t: number;
  arrivals: number;
  ok: number;
  fallback: number;
  fail: number;
  chatIn: number;
  aiCalls: number;
  ai429: number;
  aiTimeout: number;
  busy: number;
  heldByAi: number;
  leaked: number;
  waiting: number;
  inFlight: number;
  aiInFlight: number;
  /** Share of page loads answered, over the last 5 seconds. 1 = healthy, 0 = flatline. */
  health: number;
  /** AI calls sent per chat request over the last 5 seconds. */
  amp: number;
}

export type Beat =
  | 'launch' | 'first429' | 'retries' | 'poolFull' | 'leak' | 'pageStuck' | 'serverFull'
  | 'breakerOpen' | 'dead' | 'launchOver' | 'recovered';

export interface Result {
  survived: boolean;
  diedAt: number | null;
  recoveredAt: number | null;
  total: number;
  ok: number;
  fallback: number;
  failed: number;
  chatTotal: number;
  chatOk: number;
  pageTotal: number;
  pageOk: number;
  pageP95: number;
  chatP95: number;
  aiCalls: number;
  aiWasted: number;
  peakAmp: number;
  peakWaiting: number;
  leaked: number;
  beats: { beat: Beat; t: number }[];
  why: Record<FailWhy, number>;
}

export const poolSize = (s: Settings) => s.instances * s.poolMax;
