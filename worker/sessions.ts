import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { AppEnv } from './index';

export interface SessionUser {
  id: string;
  name: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
export const SESSION_DAYS = 365;
const COOKIE_NAME = 'session';

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

// The cookie holds a random token. D1 keeps only its SHA-256, so a leaked table can't sign anyone in.
async function hashToken(token: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))));
}

// Page scripts can't read the cookie (HttpOnly), and other sites can't send it (SameSite=Lax).
// Secure everywhere except plain-http localhost in development.
function cookieOptions(c: Context<AppEnv>) {
  return { httpOnly: true, sameSite: 'Lax', path: '/', secure: new URL(c.req.url).protocol === 'https:' } as const;
}

function setSessionCookie(c: Context<AppEnv>, token: string): void {
  setCookie(c, COOKIE_NAME, token, { ...cookieOptions(c), maxAge: (SESSION_DAYS * DAY_MS) / 1000 });
}

export function clearSessionCookie(c: Context<AppEnv>): void {
  deleteCookie(c, COOKIE_NAME, cookieOptions(c));
}

// Sign this browser in as the user for SESSION_DAYS. Expired sessions are cleaned up on the way.
export async function startSession(c: Context<AppEnv>, userId: string): Promise<void> {
  const token = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB
      .prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .bind(await hashToken(token), userId, now + SESSION_DAYS * DAY_MS, now),
    c.env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
  ]);
  setSessionCookie(c, token);
}

// Sign this browser out. Works even when it wasn't signed in.
export async function endSession(c: Context<AppEnv>): Promise<void> {
  const token = getCookie(c, COOKIE_NAME);
  if (token) {
    await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await hashToken(token)).run();
  }
  clearSessionCookie(c);
}

interface SessionRow {
  token_hash: string;
  expires_at: number;
  id: string;
  name: string;
}

// Sign-in routes and the health check are the only API routes open to signed-out visitors.
function isOpen(path: string): boolean {
  return path === '/api/health' || path.startsWith('/api/auth/');
}

// Every other /api route needs a signed-in user. Handlers read it with c.get('user').
export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (isOpen(c.req.path)) return next();

  const token = getCookie(c, COOKIE_NAME);
  const now = Date.now();
  const session = token
    ? await c.env.DB.prepare(
        `SELECT sessions.token_hash, sessions.expires_at, users.id, users.name
         FROM sessions JOIN users ON users.id = sessions.user_id
         WHERE sessions.token_hash = ? AND sessions.expires_at > ?`,
      )
        .bind(await hashToken(token), now)
        .first<SessionRow>()
    : null;
  if (!token || !session) return c.json({ error: 'Please sign in.' }, 401);

  // Push the year forward at most once a day, so most requests don't write to D1.
  if (session.expires_at < now + (SESSION_DAYS - 1) * DAY_MS) {
    await c.env.DB.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?')
      .bind(now + SESSION_DAYS * DAY_MS, session.token_hash)
      .run();
    setSessionCookie(c, token);
  }

  c.set('user', { id: session.id, name: session.name });
  await next();
};
