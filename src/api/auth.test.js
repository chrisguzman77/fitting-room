import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@simplewebauthn/browser', () => ({
  startRegistration: vi.fn(),
  startAuthentication: vi.fn(),
  sendSignal: vi.fn(),
}));
vi.mock('../moveLocalCloset', () => ({ forgetMoveOwner: vi.fn() }));

import { sendSignal, startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { forgetMoveOwner } from '../moveLocalCloset';
import { createAccount, deleteAccount, getMe, signIn } from './auth';

const GONE = "This passkey's account no longer exists.";
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('location', { hostname: 'outfitdarling.com' });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('getMe', () => {
  it('is signed in on a 200', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { user: { id: 'u1', name: 'Ana' } })));
    expect(await getMe()).toEqual({ status: 'signed-in', user: { id: 'u1', name: 'Ana' } });
  });

  it('is signed out on a 401', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(401, { error: 'Please sign in.' })));
    expect(await getMe()).toEqual({ status: 'signed-out' });
  });

  it('is offline when there is no connection', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    expect(await getMe()).toEqual({ status: 'offline' });
  });

  it('is offline when the server has trouble', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(500, { error: 'Something went wrong.' })));
    expect(await getMe()).toEqual({ status: 'offline' });
  });

  it('gives up after 5 seconds and is offline, so a weak signal never leaves the app blank', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const fetchMock = vi.fn(async () => {
      throw new DOMException('The operation timed out.', 'TimeoutError');
    });
    vi.stubGlobal('fetch', fetchMock);

    expect(await getMe()).toEqual({ status: 'offline' });
    expect(timeout).toHaveBeenCalledWith(5000);
    expect(fetchMock.mock.calls[0][1].signal).toBe(timeout.mock.results[0].value);
  });
});

describe('createAccount', () => {
  it('labels the passkey with the trimmed name and sends both to the server', async () => {
    startRegistration.mockResolvedValue({ id: 'cred-1' });
    const fetchMock = vi.fn(async () => json(200, { user: { id: 'u1', name: 'Ana' } }));
    vi.stubGlobal('fetch', fetchMock);
    const options = { challenge: 'abc', user: { id: 'u1', name: 'Outfit Darling', displayName: '' } };

    expect(await createAccount('  Ana ', options)).toEqual({ id: 'u1', name: 'Ana' });

    expect(startRegistration).toHaveBeenCalledWith({
      optionsJSON: { challenge: 'abc', user: { id: 'u1', name: 'Ana', displayName: 'Ana' } },
    });
    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe('/api/auth/register/verify');
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin' });
    expect(JSON.parse(init.body)).toEqual({ name: 'Ana', response: { id: 'cred-1' } });
  });

  it("passes the server's message along", async () => {
    startRegistration.mockResolvedValue({ id: 'cred-1' });
    vi.stubGlobal('fetch', vi.fn(async () => json(400, { error: 'That took too long. Please try again.' })));
    await expect(createAccount('Ana', { challenge: 'abc', user: { id: 'u1' } })).rejects.toMatchObject({
      message: 'That took too long. Please try again.',
      fromServer: true,
    });
  });
});

describe('signIn', () => {
  it('returns the signed-in user', async () => {
    startAuthentication.mockResolvedValue({ id: 'cred-1' });
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { user: { id: 'u1', name: 'Ana' } })));
    expect(await signIn({ challenge: 'c' })).toEqual({ id: 'u1', name: 'Ana' });
    expect(startAuthentication).toHaveBeenCalledWith({ optionsJSON: { challenge: 'c' } });
  });

  it('asks the phone to forget a passkey whose account is gone', async () => {
    startAuthentication.mockResolvedValue({ id: 'cred-9' });
    vi.stubGlobal('fetch', vi.fn(async () => json(400, { error: GONE, unknownCredential: true })));

    await expect(signIn({ challenge: 'c' })).rejects.toMatchObject({ message: GONE, unknownCredential: true });

    expect(sendSignal).toHaveBeenCalledWith({ signalName: 'unknownCredential', rpID: 'outfitdarling.com', credentialID: 'cred-9' });
  });

  it('still reports the error when the browser has no passkey signals', async () => {
    startAuthentication.mockResolvedValue({ id: 'cred-9' });
    sendSignal.mockRejectedValue(new Error('not supported'));
    vi.stubGlobal('fetch', vi.fn(async () => json(400, { error: GONE, unknownCredential: true })));
    await expect(signIn({ challenge: 'c' })).rejects.toThrow(GONE);
  });

  it('sends no signal for other failures', async () => {
    startAuthentication.mockResolvedValue({ id: 'cred-1' });
    vi.stubGlobal('fetch', vi.fn(async () => json(400, { error: "Face ID sign-in didn't work. Please try again." })));
    await expect(signIn({ challenge: 'c' })).rejects.toThrow("Face ID sign-in didn't work. Please try again.");
    expect(sendSignal).not.toHaveBeenCalled();
  });
});

describe('deleteAccount', () => {
  it('deletes the account, then tells the phone it has no passkeys left', async () => {
    const fetchMock = vi.fn(async () => json(200, { deleted: true }));
    vi.stubGlobal('fetch', fetchMock);

    await deleteAccount({ id: 'u1', name: 'Ana' });

    expect(fetchMock).toHaveBeenCalledWith('/api/me', { method: 'DELETE', credentials: 'same-origin' });
    expect(sendSignal).toHaveBeenCalledWith({
      signalName: 'allAcceptedCredentials',
      rpID: 'outfitdarling.com',
      userID: 'u1',
      allAcceptedCredentialIDs: [],
    });
  });

  it("frees a move of the phone's old closet for the next account made here", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { deleted: true })));
    await deleteAccount({ id: 'u1', name: 'Ana' });
    expect(forgetMoveOwner).toHaveBeenCalledWith('u1');
  });

  it('still counts as deleted when the phone storage fails to forget the move', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { deleted: true })));
    vi.mocked(forgetMoveOwner).mockRejectedValue(new Error('IndexedDB is unavailable.'));
    await expect(deleteAccount({ id: 'u1', name: 'Ana' })).resolves.toBeUndefined();
    expect(sendSignal).toHaveBeenCalled();
  });

  it('asks the person to sign in again on a 401, and keeps the passkey: the account may still exist', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(401, { error: 'Please sign in.' })));
    const failure = await deleteAccount({ id: 'u1', name: 'Ana' }).catch((error) => error);
    expect(failure.message).toBe('Please sign in again to delete your account.');
    expect(failure.signedOut).toBe(true);
    expect(sendSignal).not.toHaveBeenCalled();
    expect(forgetMoveOwner).not.toHaveBeenCalled();
  });

  it('throws, and sends no signal, when the server could not delete', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(500, { error: 'Something went wrong.' })));
    await expect(deleteAccount({ id: 'u1', name: 'Ana' })).rejects.toThrow('Could not delete your account. Please try again.');
    expect(sendSignal).not.toHaveBeenCalled();
    expect(forgetMoveOwner).not.toHaveBeenCalled();
  });
});
