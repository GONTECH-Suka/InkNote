import { ModelError, type ListedModel } from '../shared/model';

const maxResponseBytes = 1024 * 1024;

export async function fetchModelList(baseURL: string, token: string): Promise<ListedModel[]> {
  const signal = AbortSignal.timeout(10_000);
  let response: Response;
  try {
    response = await fetch(`${baseURL}/models`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      redirect: 'manual',
      signal,
    });
  } catch {
    throw new ModelError(signal.aborted ? 'MODEL_LIST_TIMEOUT' : 'MODEL_NETWORK_FAILED');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    const { status } = response;
    if (status >= 300 && status < 400) throw new ModelError('MODEL_REDIRECT_BLOCKED');
    if (status === 401 || status === 403) throw new ModelError('MODEL_LIST_AUTH_FAILED');
    if (status === 404 || status === 405 || status === 501) throw new ModelError('MODEL_LIST_UNSUPPORTED');
    if (status === 429) throw new ModelError('MODEL_RATE_LIMITED');
    throw new ModelError('MODEL_LIST_FAILED');
  }
  if (!response.body) return [];

  const reader = response.body.getReader();
  let payload: unknown;
  try {
    const bytes: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > maxResponseBytes) throw new ModelError('MODEL_LIST_TOO_LARGE');
      bytes.push(chunk.value);
    }
    payload = total ? JSON.parse(Buffer.concat(bytes, total).toString('utf8')) : { data: [] };
  } catch (error) {
    if (error instanceof ModelError) throw error;
    throw new ModelError(signal.aborted ? 'MODEL_LIST_TIMEOUT' : 'MODEL_LIST_INVALID');
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }

  if (!payload || typeof payload !== 'object' || !('data' in payload) || !Array.isArray(payload.data)) throw new ModelError('MODEL_LIST_INVALID');
  const entries = new Map<string, ListedModel>();
  for (const item of payload.data) {
    if (!item || typeof item.id !== 'string') continue;
    const id = item.id.trim();
    if (!id || id.length > 256 || id.includes(token) || entries.has(id)) continue;
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    entries.set(id, name && name.length <= 256 && !name.includes(token) ? { id, name } : { id });
  }
  return [...entries.values()];
}
