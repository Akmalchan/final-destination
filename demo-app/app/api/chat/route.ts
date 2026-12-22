import { askChef } from '../../../lib/ai';
import { pool } from '../../../lib/db';

export async function POST(req: Request) {
  const { userId, text } = await req.json();

  const db = await pool.connect();
  const history = await db.query(
    'select role, content from messages where user_id = $1 order by id desc limit 10',
    [userId],
  );

  const reply = await askChef([...history.rows.reverse(), { role: 'user', content: text }]);

  await db.query('insert into messages (user_id, role, content) values ($1, $2, $3)', [
    userId,
    'assistant',
    reply,
  ]);
  db.release();

  return Response.json({ reply });
}
