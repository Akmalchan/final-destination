import type { SourceFile } from './reader.ts';

const SKIP = /(^|\/)(node_modules|dist|build|\.next|coverage|vendor|public|tests?|__tests__|__mocks__|e2e|scripts?|migrations?|seeds?|examples?|runbook)\/|\.(test|spec|d|config|stories|seed)\.[jt]sx?$/;
const LIKELY = /(ai|openai|llm|chat|gpt|claude|anthropic|completion|generate|db|database|pool|postgres|pg|sql|client|route|server|api|index|lib)/i;

/** Accepts `owner/repo`, a GitHub link, or a link to a folder. */
export function parseRepo(input: string) {
  const s = input.trim().replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//, '').replace(/\.git$/, '').replace(/\/+$/, '');
  const m = /^([\w.-]+)\/([\w.-]+)(?:\/tree\/([^/]+)(?:\/(.+))?)?$/.exec(s);
  return m ? { owner: m[1], repo: m[2], ref: m[3] ?? 'HEAD', dir: m[4] ?? '' } : null;
}

/** Reads a public repo straight from GitHub, in the browser. Nothing is sent to us. */
export async function fetchRepo(input: string): Promise<{ name: string; files: SourceFile[] }> {
  const p = parseRepo(input);
  if (!p) throw new Error('That doesn’t look like a GitHub repo. Try owner/name.');
  const res = await fetch(`https://api.github.com/repos/${p.owner}/${p.repo}/git/trees/${encodeURIComponent(p.ref)}?recursive=1`);
  if (res.status === 404) throw new Error('GitHub can’t find that repo. It has to be public.');
  if (res.status === 403 || res.status === 429) throw new Error('GitHub is limiting requests from this network. Wait a bit, or use the demo app.');
  if (!res.ok) throw new Error(`GitHub answered with an error (${res.status}).`);
  const tree = (await res.json()) as { tree: { path: string; type: string; size?: number }[] };
  const prefix = p.dir ? p.dir + '/' : '';
  const paths = tree.tree
    .filter((x) => x.type === 'blob' && x.path.startsWith(prefix) && /\.(m?[jt]sx?)$/.test(x.path) && !SKIP.test(x.path) && (x.size ?? 0) < 120_000)
    .map((x) => x.path)
    .sort((a, b) => Number(LIKELY.test(b)) - Number(LIKELY.test(a)) || a.length - b.length)
    .slice(0, 150);
  if (!paths.length) throw new Error('No JavaScript or TypeScript files found there.');
  const files = await Promise.all(paths.map(async (path) => {
    const r = await fetch(`https://raw.githubusercontent.com/${p.owner}/${p.repo}/${p.ref}/${path.split('/').map(encodeURIComponent).join('/')}`);
    return r.ok ? { path: path.slice(prefix.length), text: await r.text() } : null;
  }));
  return { name: `${p.owner}/${p.repo}`, files: files.filter((f): f is SourceFile => !!f) };
}
