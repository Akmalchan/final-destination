import { Pool } from 'pg';

// Keep one pool per server, so hot reloads don't open new ones.
const shared = globalThis as unknown as { pool?: Pool };

export const pool = (shared.pool ??= new Pool({
  connectionString: process.env.DATABASE_URL,
}));
