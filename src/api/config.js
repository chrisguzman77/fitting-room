// The same Cloudflare Worker serves the app and the API, so requests use relative paths
// like `/api/outfit` in development and production alike.
export const API_URL = '';

let signedOutHandler = () => {};

// App.jsx sets this, so a request answered "please sign in" brings back the welcome window.
export function onSignedOut(handler) {
  signedOutHandler = handler;
}

// fetch for the app's own API. A 401 means this device's session has ended,
// for example after the account was deleted on another device.
export async function apiFetch(path, init = {}) {
  const response = await fetch(`${API_URL}${path}`, { credentials: 'same-origin', ...init });
  if (response.status === 401) signedOutHandler();
  return response;
}
