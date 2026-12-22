import type { Settings } from '../sim/types.ts';

/**
 * SHARED CONTRACT. One launch day of a whole company, minute by minute.
 * The engine produces a Run; every screen only replays a Run. Do not change this file without telling the lead.
 */

/** Everything the plan search may change. The first part is read from the repo, the rest is typed in or assumed. */
export interface Company extends Settings {
  /** Most connections the database itself accepts (Postgres max_connections, default 100). */
  dbMax: number;
  /** Serverless: new instances start under load, up to maxInstances. Each one opens its own pool. */
  autoscale: boolean;
  maxInstances: number;
  /** Waiting room: most new visitors let in per minute. 0 = no waiting room. */
  waitingRoom: number;
  /** Payment provider down: save the order and charge later, instead of failing. */
  payLater: boolean;
  /** People answering support. */
  supportStaff: number;
}

export type ScenarioId = 'normal' | 'viral' | 'ai-slow' | 'pay-down' | 'everything';

/** The day. All of it is the user's input or a labelled assumption. */
export interface Launch {
  scenario: ScenarioId;
  /** People who come on the day. */
  visitors: number;
  /** Share of visitors who try to sign up, 0..1. */
  signupRate: number;
  /** Share of sign-ups who try to pay, 0..1. */
  payRate: number;
  /** Dollars per sale. */
  price: number;
  /** AI chats per signed-up person. */
  chatsPerUser: number;
  /** Dollars per AI call. */
  aiCost: number;
  /** Minute of the day the launch post goes out (0..1439). */
  launchMinute: number;
  /** Arrivals in the peak minute, as a multiple of the day's average minute. */
  spike: number;
  /** AI answer time on a good day, ms, and how many times slower it gets during the trouble window. */
  aiMs: number;
  aiSlowX: number;
  aiRejectShare: number;
  /** Trouble window for the AI, minutes [from, to). Empty when from === to. */
  aiTrouble: [number, number];
  /** Payment provider outage, minutes [from, to). */
  payTrouble: [number, number];
}

export const NODES = ['visitors', 'web', 'db', 'ai', 'pay', 'support'] as const;
export type NodeId = (typeof NODES)[number];
export const NODE_NAME: Record<NodeId, string> = {
  visitors: 'Visitors', web: 'Servers', db: 'Database', ai: 'OpenAI', pay: 'Payments', support: 'Support',
};
/** Arrows on the map. */
export const LINKS: [NodeId, NodeId][] = [['visitors', 'web'], ['web', 'db'], ['web', 'ai'], ['web', 'pay'], ['visitors', 'support']];

export type Health = 'ok' | 'strained' | 'down';
export interface NodeState {
  /** Share of its limit in use, 0..1 (1 = full). For visitors: this minute's arrivals / the day's peak. */
  load: number;
  /** Waiting in line right now. */
  queue: number;
  /** Requests handled per minute (map arrow thickness). */
  rate: number;
  health: Health;
}

/** One minute. Counters are for this minute; `sum*` run from midnight. */
export interface Frame {
  minute: number;
  nodes: Record<NodeId, NodeState>;
  arrivals: number;
  online: number;
  ok: number;
  failed: number;
  signups: number;
  sales: number;
  tickets: number;
  aiCalls: number;
  /** Share of page loads (login included) answered in time, 0..1. */
  pagesOk: number;
  /** 95th percentile page time, seconds. */
  p95: number;
  sumFailed: number;
  sumLostSignups: number;
  sumLostMoney: number;
  sumSales: number;
  sumAiBill: number;
}

/** Something broke, or came back. In time order. `cause` is the event that led to it (index), null for the first. */
export interface DayEvent { minute: number; node: NodeId; kind: 'strained' | 'down' | 'back'; text: string; cause: number | null }

export interface Run {
  company: Company;
  launch: Launch;
  seed: number;
  frames: Frame[]; // 1440
  events: DayEvent[];
  survived: boolean;
  /** Minutes in which fewer than half of page loads worked. */
  downMinutes: number;
  /** First such minute. */
  diedAt: number | null;
  totals: { visitors: number; requests: number; ok: number; failed: number; signups: number; lostSignups: number; sales: number; revenue: number; lostMoney: number; aiCalls: number; aiBill: number; tickets: number; ticketsUnanswered: number; peakInstances: number };
}

/** One plan the search tried. */
export interface Plan { id: number; company: Company; changes: Change[] }
export interface Change { label: string; /** true = we can write this into the code */ code: boolean }
export interface PlanScore { plan: Plan; survived: boolean; lostMoney: number; downMinutes: number; extraCost: number }
export interface SearchProgress { tried: number; total: number; scores: PlanScore[] }
export interface SearchResult {
  scores: PlanScore[];
  /** The best plans, replayed with the full engine on other random crowds. */
  finalists: { plan: Plan; lived: boolean[]; lostMoney: number }[];
  winner: PlanScore | null;
  before: Run;
  after: Run | null;
}

/** What broke, in plain words. */
export interface Diagnosis {
  /** Indexes into run.events, from the first cause to the last effect. */
  chain: number[];
  root: NodeId | null;
  headline: string;
}
/** Most visitors a day this company survives, found by bisection, plus the curve behind it. */
export interface Limit { visitors: number; curve: { visitors: number; pagesOk: number; lostMoney: number }[] }

const base = {
  visitors: 50_000, signupRate: 0.3, payRate: 0.1, price: 20, chatsPerUser: 4, aiCost: 0.01,
  launchMinute: 9 * 60, spike: 5, aiMs: 1500, aiSlowX: 1, aiRejectShare: 0,
  aiTrouble: [0, 0] as [number, number], payTrouble: [0, 0] as [number, number],
};
/** Starting values; the engine agent may tune numbers, not names. */
export const SCENARIOS: Record<ScenarioId, { name: string; launch: Launch }> = {
  normal: { name: 'Normal launch', launch: { ...base, scenario: 'normal' } },
  viral: { name: 'You go viral', launch: { ...base, scenario: 'viral', visitors: 200_000, spike: 10 } },
  'ai-slow': { name: 'OpenAI slows down', launch: { ...base, scenario: 'ai-slow', aiSlowX: 10, aiRejectShare: 0.25, aiTrouble: [545, 740] } },
  'pay-down': { name: 'Payments go down', launch: { ...base, scenario: 'pay-down', payTrouble: [570, 660] } },
  everything: { name: 'Everything at once', launch: { ...base, scenario: 'everything', visitors: 120_000, spike: 8, aiSlowX: 10, aiRejectShare: 0.25, aiTrouble: [545, 740], payTrouble: [620, 700] } },
};
export const toCompany = (s: Settings): Company => ({ ...s, dbMax: 100, autoscale: true, maxInstances: 20, waitingRoom: 0, payLater: false, supportStaff: 2 });
