import { appendFileSync, readFileSync } from 'node:fs';
import { MARKER } from './check.ts';

/** Puts the comment on the pull request. Updates the one from an earlier run instead of adding another. */
const { GITHUB_TOKEN, REPO = '', PR = '', COMMENT_FILE = '', GITHUB_API_URL = 'https://api.github.com', GITHUB_STEP_SUMMARY } = process.env;

const body = readFileSync(COMMENT_FILE, 'utf8');
if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, body);

const api = async (method: string, path: string, data?: object) => {
  const res = await fetch(`${GITHUB_API_URL}/repos/${REPO}${path}`, {
    method,
    headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'content-type': 'application/json', 'user-agent': 'final-destination' },
    body: data && JSON.stringify(data),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} to ${method} ${path}`);
  return res.json();
};

interface Note { id: number; body?: string; user?: { type?: string } }

try {
  if (!GITHUB_TOKEN || !/^[\w.-]+\/[\w.-]+$/.test(REPO) || !/^\d+$/.test(PR)) throw new Error('No token or pull request number.');
  let mine: Note | undefined;
  for (let page = 1; !mine && page <= 20; page++) {
    const list = (await api('GET', `/issues/${PR}/comments?per_page=100&page=${page}`)) as Note[];
    // Only a bot's comment: anybody can copy the marker into their own.
    mine = list.find((c) => c.user?.type === 'Bot' && c.body?.startsWith(MARKER));
    if (list.length < 100) break;
  }
  if (mine) await api('PATCH', `/issues/comments/${mine.id}`, { body });
  else await api('POST', `/issues/${PR}/comments`, { body });
} catch (e) {
  // Pull requests from forks get a read-only token. The result is still in the job summary.
  console.log(`::warning::Could not comment on the pull request. The result is in the job summary. ${e instanceof Error ? e.message.replace(/[\r\n]+/g, ' ') : ''}`);
}
