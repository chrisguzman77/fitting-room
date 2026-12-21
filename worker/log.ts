// Cloudflare keeps these logs, so log a label plus the error's name and message, never the whole
// error object (it can carry request data) and never more than a short message.
const MAX_LOGGED_CHARS = 300;

export function logError(label: string, error: unknown): void {
  const name = error instanceof Error ? error.name : typeof error;
  const message = error instanceof Error ? error.message : String(error);
  console.error(`${label} ${name}: ${message.slice(0, MAX_LOGGED_CHARS)}`);
}
