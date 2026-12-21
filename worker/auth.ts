import { Hono, type Context } from 'hono';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { isoBase64URL } from '@simplewebauthn/server/helpers';
import { emptyPhotoTrash } from './closet';
import type { AppEnv } from './index';
import { logError } from './log';
import { readJson } from './readJson';
import { clearSessionCookie, endSession, startSession } from './sessions';

// Sign-up and sign-in with Face ID (passkeys), sign-out, and the signed-in account. Mounted at /api.

const CHALLENGE_MS = 5 * 60 * 1000;
const MAX_NAME_LENGTH = 40;

const TOO_SLOW = 'That took too long. Please try again.';
const FAILED = "Face ID sign-in didn't work. Please try again.";
const BAD_NAME = 'Please enter a name (up to 40 characters).';
const GONE = "This passkey's account no longer exists.";

type Purpose = 'register' | 'login';

interface PasskeyRow {
  id: string;
  user_id: string;
  name: string;
  public_key: number[]; // D1 returns BLOB columns as arrays of numbers.
  counter: number;
  transports: string | null;
}

const auth = new Hono<AppEnv>();

// The Worker is reached only at outfitdarling.com, and at localhost in development,
// so the address a request came to is the passkey's domain.
function passkeyDomain(c: Context<AppEnv>) {
  const url = new URL(c.req.url);
  return { rpID: url.hostname, origin: url.origin };
}

async function saveChallenge(db: D1Database, challenge: string, purpose: Purpose, userId: string | null) {
  const now = Date.now();
  await db.batch([
    db.prepare('DELETE FROM challenges WHERE expires_at < ?').bind(now),
    db.prepare('INSERT INTO challenges (challenge, purpose, user_id, expires_at) VALUES (?, ?, ?, ?)')
      .bind(challenge, purpose, userId, now + CHALLENGE_MS),
  ]);
}

// The challenge Face ID signed, read from the browser's clientDataJSON.
function signedChallenge(response: unknown): string | null {
  try {
    const { clientDataJSON } = (response as { response: { clientDataJSON: string } }).response;
    const { challenge } = JSON.parse(isoBase64URL.toUTF8String(clientDataJSON)) as { challenge?: unknown };
    return typeof challenge === 'string' ? challenge : null;
  } catch {
    return null;
  }
}

// A challenge works once: its row is deleted before the answer is checked, even if the check fails.
// Returns the challenge, plus the new account's id for sign-up, or null if it's unknown or expired.
async function useChallenge(db: D1Database, response: unknown, purpose: Purpose) {
  const challenge = signedChallenge(response);
  if (!challenge) return null;
  const row = await db
    .prepare('DELETE FROM challenges WHERE challenge = ? AND purpose = ? RETURNING user_id, expires_at')
    .bind(challenge, purpose)
    .first<{ user_id: string | null; expires_at: number }>();
  if (!row || row.expires_at < Date.now()) return null;
  return { challenge, userId: row.user_id };
}

auth.post('/auth/register/options', async (c) => {
  const options = await generateRegistrationOptions({
    rpName: 'Outfit Darling',
    rpID: passkeyDomain(c).rpID,
    // The new account's id, which is also the passkey's user handle.
    userID: crypto.getRandomValues(new Uint8Array(16)),
    // A stand-in: the browser swaps in the typed name before Face ID opens.
    userName: 'Outfit Darling',
    attestationType: 'none',
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
  await saveChallenge(c.env.DB, options.challenge, 'register', options.user.id);
  return c.json({ options });
});

auth.post('/auth/register/verify', async (c) => {
  const { name, response } = await readJson(c.req);
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (!trimmed || trimmed.length > MAX_NAME_LENGTH) return c.json({ error: BAD_NAME }, 400);

  const used = await useChallenge(c.env.DB, response, 'register');
  if (!used?.userId) return c.json({ error: TOO_SLOW }, 400);
  const userId = used.userId;

  const { rpID, origin } = passkeyDomain(c);
  const verification = await verifyRegistrationResponse({
    response: response as RegistrationResponseJSON,
    expectedChallenge: used.challenge,
    expectedOrigin: origin,
    expectedRPID: rpID,
    requireUserVerification: true,
  }).catch((error: unknown) => {
    logError('Passkey sign-up failed:', error);
    return null;
  });
  if (!verification?.verified) return c.json({ error: FAILED }, 400);

  const { credential } = verification.registrationInfo;
  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)').bind(userId, trimmed, now),
    c.env.DB.prepare(
      'INSERT INTO passkeys (id, user_id, public_key, counter, transports, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).bind(
      credential.id,
      userId,
      credential.publicKey,
      credential.counter,
      credential.transports ? JSON.stringify(credential.transports) : null,
      now,
    ),
  ]);
  await startSession(c, userId);
  return c.json({ user: { id: userId, name: trimmed } });
});

auth.post('/auth/login/options', async (c) => {
  // No allowCredentials: the phone offers every Outfit Darling passkey it has.
  const options = await generateAuthenticationOptions({ rpID: passkeyDomain(c).rpID, userVerification: 'required' });
  await saveChallenge(c.env.DB, options.challenge, 'login', null);
  return c.json({ options });
});

auth.post('/auth/login/verify', async (c) => {
  const { response } = await readJson(c.req);
  const used = await useChallenge(c.env.DB, response, 'login');
  if (!used) return c.json({ error: TOO_SLOW }, 400);

  const answer = response as AuthenticationResponseJSON;
  const passkey = await c.env.DB.prepare(
    `SELECT passkeys.id, passkeys.user_id, users.name, passkeys.public_key, passkeys.counter, passkeys.transports
     FROM passkeys JOIN users ON users.id = passkeys.user_id
     WHERE passkeys.id = ?`,
  )
    .bind(String(answer.id))
    .first<PasskeyRow>();
  if (!passkey) return c.json({ error: GONE, unknownCredential: true }, 400);
  // The phone names the account the passkey belongs to, and it must be the one on file.
  if (answer.response.userHandle && answer.response.userHandle !== passkey.user_id) {
    return c.json({ error: FAILED }, 400);
  }

  const { rpID, origin } = passkeyDomain(c);
  const verification = await verifyAuthenticationResponse({
    response: answer,
    expectedChallenge: used.challenge,
    expectedOrigin: origin,
    expectedRPID: rpID,
    requireUserVerification: true,
    credential: {
      id: passkey.id,
      publicKey: new Uint8Array(passkey.public_key),
      counter: passkey.counter,
      transports: passkey.transports ? (JSON.parse(passkey.transports) as string[]) : undefined,
    },
  }).catch((error: unknown) => {
    logError('Passkey sign-in failed:', error);
    return null;
  });
  if (!verification?.verified) return c.json({ error: FAILED }, 400);

  await c.env.DB.prepare('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?')
    .bind(verification.authenticationInfo.newCounter, Date.now(), passkey.id)
    .run();
  await startSession(c, passkey.user_id);
  return c.json({ user: { id: passkey.user_id, name: passkey.name } });
});

auth.post('/auth/logout', async (c) => {
  await endSession(c);
  return c.json({ signedOut: true });
});

auth.get('/me', (c) => c.json({ user: c.get('user') }));

// Deleting the user deletes their passkeys, sessions, clothes, looks, plans and subcategories too (ON DELETE CASCADE).
// Their photos are in KV, so in the same batch their keys go to the photo trash.
auth.delete('/me', async (c) => {
  // requireUser ran first, so there is a user.
  const user = c.get('user')!;
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT OR IGNORE INTO photo_trash (key, added_at)
       SELECT 'photo/' || user_id || '/' || id, ? FROM items WHERE user_id = ?`,
    ).bind(Date.now(), user.id),
    c.env.DB.prepare('DELETE FROM users WHERE id = ?').bind(user.id),
  ]);
  clearSessionCookie(c);
  // A request can make only 50 KV and D1 calls: up to 40 photos go now, and the cron deletes the rest.
  // The account is already gone, so a failure here is left to the cron rather than reported.
  await emptyPhotoTrash(c.env).catch((error: unknown) => logError('Photo trash after account delete failed:', error));
  return c.json({ deleted: true });
});

export default auth;
