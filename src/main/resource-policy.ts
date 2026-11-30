export function rendererOrigin(url: string): string {
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) ||
      parsed.username || parsed.password) throw new Error('DEV_RENDERER_NOT_LOCAL');
  return parsed.origin;
}

export function imageHeaders(mime: string, devOrigin: string | null): Record<string, string> {
  return { 'Content-Type': mime, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    ...(devOrigin ? { 'Access-Control-Allow-Origin': rendererOrigin(devOrigin), Vary: 'Origin' } : {}) };
}
