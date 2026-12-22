import ai from '../../demo-app/lib/ai.ts?raw';
import db from '../../demo-app/lib/db.ts?raw';
import chat from '../../demo-app/app/api/chat/route.ts?raw';
import login from '../../demo-app/app/login/page.tsx?raw';

/** The demo app ships inside the bundle, so the demo works with no Wi-Fi. */
export const DEMO = {
  name: 'pocketchef',
  files: [
    { path: 'lib/ai.ts', text: ai },
    { path: 'lib/db.ts', text: db },
    { path: 'app/api/chat/route.ts', text: chat },
    { path: 'app/login/page.tsx', text: login },
  ],
};
