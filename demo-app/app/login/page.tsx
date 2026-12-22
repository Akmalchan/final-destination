import { pool } from '../../lib/db';

export const dynamic = 'force-dynamic';

export default async function Login() {
  const { rows } = await pool.query('select count(*)::int as cooks from users');
  return <h1>Welcome back, chef. {rows[0].cooks} people are cooking.</h1>;
}
