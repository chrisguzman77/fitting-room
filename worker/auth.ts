import { Hono } from 'hono';
import type { AppEnv } from './index';
import { clearSessionCookie, endSession } from './sessions';

// Sign-out and the signed-in account. Mounted at /api.
const auth = new Hono<AppEnv>();

auth.post('/auth/logout', async (c) => {
  await endSession(c);
  return c.json({ signedOut: true });
});

auth.get('/me', (c) => c.json({ user: c.get('user') }));

// Deleting the user deletes their passkeys and sessions too (ON DELETE CASCADE).
auth.delete('/me', async (c) => {
  // requireUser ran first, so there is a user.
  const user = c.get('user')!;
  await c.env.DB.prepare('DELETE FROM users WHERE id = ?').bind(user.id).run();
  clearSessionCookie(c);
  return c.json({ deleted: true });
});

export default auth;
