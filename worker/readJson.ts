// Parse a JSON body. Anything that isn't a JSON object becomes {}, so each route's checks reject it.
// Bodies not sent as application/json are ignored, so a cross-site "simple" POST can't spend our quota.
export async function readJson(req: {
  header(name: string): string | undefined;
  json(): Promise<unknown>;
}): Promise<Record<string, unknown>> {
  if (!req.header('Content-Type')?.toLowerCase().startsWith('application/json')) return {};
  const body: unknown = await req.json().catch(() => null);
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}
