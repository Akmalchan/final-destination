// Prints the patch Final Destination writes for the demo app. Used by run.mjs.
import { readFileSync } from 'node:fs';
import { makePatch } from '../src/repo/patch.ts';
import { read } from '../src/repo/reader.ts';

const root = new URL('../demo-app/', import.meta.url);
const files = ['lib/ai.ts', 'lib/db.ts', 'app/api/chat/route.ts', 'app/login/page.tsx'].map((path) => ({ path, text: readFileSync(new URL(path, root), 'utf8') }));
const { settings } = read('demo', files);
const fix = { ...settings, holdsConn: false, leaksOnError: false, sdkRetries: 1, appRetries: 2, aiCap: 80, fallback: true };
process.stdout.write(makePatch(files, settings, fix).diff);
