export class ApiError extends Error {
  /** `data` = the body of the error response (some errors carry more data than the code). */
  constructor(public status: number, public code: string, public detail?: string, public data?: Record<string, unknown>) {
    super(code);
  }
}

const MUTABLE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** fetch to the API with cookies and JSON; throws ApiError with the server's { error } code. */
export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const method = (rest.method ?? 'GET').toUpperCase();
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      credentials: 'same-origin',
      ...rest,
      headers: {
        ...(MUTABLE_METHODS.has(method) ? { 'X-Requested-With': 'vigiarr' } : {}),
        ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(rest.headers ?? {}),
      },
      body: json !== undefined ? JSON.stringify(json) : rest.body,
    });
  } catch (err: any) {
    if (err instanceof ApiError) throw err;
    const code = err?.message === 'Failed to fetch' ? 'network_error' : (err?.message || 'network_error');
    const apiErr = new ApiError(0, code);
    apiErr.cause = err;
    throw apiErr;
  }
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (body as { error?: string }).error ?? `http_${res.status}`, (body as { detail?: string }).detail, body as Record<string, unknown>);
  return body as T;
}
