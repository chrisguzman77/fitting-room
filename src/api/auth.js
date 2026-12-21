import { sendSignal, startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { forgetMoveOwner } from '../moveLocalCloset';
import { API_URL } from './config';

// The app waits for this answer before it opens, so a weak signal mustn't leave it blank for long.
const ME_TIMEOUT_MS = 5000;

// Who is signed in on this device. 'offline' covers no connection, a slow answer and any server
// trouble, so the app can still open with what's saved on the phone.
export async function getMe() {
  try {
    const response = await fetch(`${API_URL}/api/me`, {
      credentials: 'same-origin',
      signal: AbortSignal.timeout(ME_TIMEOUT_MS),
    });
    if (response.status === 401) return { status: 'signed-out' };
    if (!response.ok) return { status: 'offline' };
    const { user } = await response.json();
    return { status: 'signed-in', user };
  } catch {
    return { status: 'offline' };
  }
}

async function post(path, body = {}) {
  const response = await fetch(`${API_URL}${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    // fromServer: the message was written for people, so the welcome window shows it as is.
    throw Object.assign(new Error(data.error || 'Something went wrong. Please try again.'), {
      fromServer: Boolean(data.error),
      unknownCredential: data.unknownCredential === true,
    });
  }
  return data;
}

// One-time challenges, fetched before the tap: Safari opens Face ID only directly on a tap.
export async function getSignUpOptions() {
  return (await post('/api/auth/register/options')).options;
}

export async function getSignInOptions() {
  return (await post('/api/auth/login/options')).options;
}

// Face ID makes a passkey labelled with the name. The server saves it and signs in.
export async function createAccount(name, options) {
  const label = name.trim();
  const response = await startRegistration({
    optionsJSON: { ...options, user: { ...options.user, name: label, displayName: label } },
  });
  return (await post('/api/auth/register/verify', { name: label, response })).user;
}

export async function signIn(options) {
  const response = await startAuthentication({ optionsJSON: options });
  try {
    return (await post('/api/auth/login/verify', { response })).user;
  } catch (error) {
    // The passkey's account was deleted, so ask the phone to forget the passkey.
    if (error.unknownCredential) {
      await quietly(sendSignal({ signalName: 'unknownCredential', rpID: location.hostname, credentialID: response.id }));
    }
    throw error;
  }
}

export async function signOut() {
  await post('/api/auth/logout');
}

export async function deleteAccount(user) {
  const response = await fetch(`${API_URL}/api/me`, { method: 'DELETE', credentials: 'same-origin' });
  // A 401 means only that this device's session ended, say after signing out in another tab. The account
  // may still exist, so keep its passkey and ask the person to sign in again.
  if (response.status === 401) {
    throw Object.assign(new Error('Please sign in again to delete your account.'), { signedOut: true });
  }
  if (!response.ok) throw new Error('Could not delete your account. Please try again.');
  // What is left of the phone's closet from before can now move into the next account made here.
  await quietly(forgetMoveOwner(user.id));
  // Tell the phone this account has no passkeys left, so it removes them.
  await quietly(
    sendSignal({ signalName: 'allAcceptedCredentials', rpID: location.hostname, userID: user.id, allAcceptedCredentialIDs: [] }),
  );
}

// Passkey signals are a nicety that older browsers don't have.
async function quietly(promise) {
  try {
    await promise;
  } catch {
    // Not supported here.
  }
}
