// The same Cloudflare Worker serves the app and the API, so requests use relative paths
// like `/api/outfit` in development and production alike.
export const API_URL = '';

// A request that never reached the server. Pages show their own "Could not …" message, and the
// offline banner explains why.
export class OfflineError extends Error {
  constructor(options) {
    super("You're offline. Connect to make changes.", options);
    this.name = 'OfflineError';
    this.offline = true;
  }
}

let signedOutHandler = () => {};
let offlineHandler = () => {};
let onlineHandler = () => {};

// App.jsx sets this, so a request answered "please sign in" brings back the welcome window.
export function onSignedOut(handler) {
  signedOutHandler = handler;
}

// App.jsx sets these to show the offline banner while requests can't reach the server.
export function onOffline(handler) {
  offlineHandler = handler;
}

export function onOnline(handler) {
  onlineHandler = handler;
}

// fetch for the app's own API. A 401 means this device's session has ended,
// for example after the account was deleted on another device.
export async function apiFetch(path, init = {}) {
  let response;
  try {
    response = await fetch(`${API_URL}${path}`, { credentials: 'same-origin', ...init });
  } catch (error) {
    // fetch throws a TypeError only when no answer came back at all; an abort is not "offline".
    if (!(error instanceof TypeError)) throw error;
    offlineHandler();
    throw new OfflineError({ cause: error });
  }
  onlineHandler();
  if (response.status === 401) signedOutHandler();
  return response;
}
