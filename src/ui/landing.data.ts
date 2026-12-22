import { SCENARIOS, toCompany, type Limit, type Run, type SearchResult } from '../company/types.ts';
import { DEMO } from '../repo/demo.ts';
import { read } from '../repo/reader.ts';

/** The day on this page: our demo app, and OpenAI slows down. */
export const company = toCompany(read(DEMO.name, DEMO.files).settings);
export const launch = SCENARIOS['ai-slow'].launch;

/** What landing.worker.ts sends, piece by piece, as soon as each one is ready. */
export interface LandingData { run?: Run; chain?: number[]; limit?: Limit; result?: SearchResult }

/** Launch days that hurt. Every number is on the linked page. */
export const INCIDENTS = [
  { who: 'OpenAI', when: 'June 10, 2025', stat: '15 h 24 m', line: 'until everything was back', src: 'https://status.openai.com/incidents/01JXCAW3K3JAE0EP56AEZ7CBG3/write-up' },
  { who: 'Dify', when: '163k stars', stat: '0 of 60', line: 'chats answered when 60 came at once', src: 'https://github.com/langgenius/dify/issues/46278' },
  { who: 'paperless-ngx', when: '49k stars', stat: 'Minutes', line: 'an AI call could hold a database connection', src: 'https://github.com/paperless-ngx/paperless-ngx/pull/12983' },
];

/** Demo app with a fake slow OpenAI, one run each. `share` is the bar length in percent. */
const rows = (v: [share: number, text: string][]) => v.map(([share, text], i) => ({ share, text, fixed: i > 1, real: i % 2 === 1, label: `${i > 1 ? 'After' : 'Before'} the fix · ${i % 2 ? 'measured' : 'simulated'}` }));
export const CHECK = [
  { title: 'Logins that worked', rows: rows([[1.4, '1.4%'], [2.1, '2.1%'], [100, '100%'], [100, '100%']]) },
  { title: 'Chats that failed', rows: rows([[(100 * 441) / 462, '441 of 462'], [(100 * 406) / 428, '406 of 428'], [(100 * 2) / 450, '2 of 450'], [(100 * 4) / 427, '4 of 427']]) },
];
