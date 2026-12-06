import { createServer } from 'node:http';
import { once } from 'node:events';
import { expect, test } from 'vitest';
import { createModelTransport } from '../src/service/model/transport';

test('the real SDK sends Markdown, the output template and inline images once, preserving the configured base path', async () => {
  const requests: { path: string; auth: string; body: string }[] = [];
  const server = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    requests.push({ path: req.url!, auth: req.headers.authorization!, body });
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '{"title":"整理结果"}' } }] }));
  }); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const port = (server.address() as { port: number }).port;
    const output = await createModelTransport().generate({ revision: 'r', baseURL: `http://127.0.0.1:${port}/custom/v1`, model: 'vision', token: 'local-token' }, {
      markdown: '# 截图问题\n为什么这样设计？', template: '# 标题\n## 来源摘要', rules: '只处理批准的截图资料。', taskText: '重点解释架构',
      images: [{ imageId: 'image_1', dataURL: 'data:image/png;base64,aGVsbG8=', width: 2, height: 3 }],
    }, new AbortController().signal);
    expect(output.text).toBe('{"title":"整理结果"}'); expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ path: '/custom/v1/chat/completions', auth: 'Bearer local-token' });
    const body = JSON.parse(requests[0].body); expect(body.model).toBe('vision'); expect(body.stream).toBe(false);
    expect(requests[0].body).toContain('截图问题'); expect(requests[0].body).toContain('来源摘要'); expect(requests[0].body).toContain('重点解释架构');
    expect(body.messages[1].content.some((item: { type: string }) => item.type === 'image_url')).toBe(true);
    expect(body.tools).toBeUndefined();
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});
test.each([[500,'MODEL_REQUEST_FAILED'],[429,'MODEL_RATE_LIMITED'],[401,'MODEL_AUTH_FAILED'],[400,'MODEL_REQUEST_FAILED'],[307,'MODEL_REDIRECT_BLOCKED']] as const)('HTTP %s is reported without retries, redirected requests or leaking the response', async (status, code) => {
  let requests = 0, redirected = 0;
  const server = createServer((req, res) => { if (req.url === '/redirect-target') redirected++; else requests++;
    res.statusCode = status; res.setHeader('Location', '/redirect-target'); res.setHeader('Content-Type','application/json'); res.end(JSON.stringify({ error: { message: 'private-token-and-document' } }));
  }); server.listen(0,'127.0.0.1'); await once(server,'listening');
  try {
    const config = { revision:'r',baseURL:`http://127.0.0.1:${(server.address() as { port:number }).port}/v1`,model:'vision',token:'local-token' };
    await expect(createModelTransport().test(config,'text',new AbortController().signal)).rejects.toThrow(code);
    expect(requests).toBe(1); expect(redirected).toBe(0);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve=>server.close(()=>resolve())); }
});
test('timeout and explicit cancellation terminate a stalled request without retries', async () => {
  let requests = 0; const server = createServer(() => { requests++; }); server.listen(0,'127.0.0.1'); await once(server,'listening');
  try {
    const config = { revision:'r',baseURL:`http://127.0.0.1:${(server.address() as { port:number }).port}/v1`,model:'vision',token:'local-token' };
    await expect(createModelTransport({ timeoutMs: 80 }).test(config,'text',new AbortController().signal)).rejects.toThrow('MODEL_TIMEOUT');
    const controller = new AbortController(); const operation = createModelTransport().test(config,'text',controller.signal); setTimeout(()=>controller.abort(),30);
    await expect(operation).rejects.toThrow('MODEL_CANCELLED'); expect(requests).toBe(2);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve=>server.close(()=>resolve())); }
});
test('the deadline covers a stalled HTTP error body after the headers arrive', async () => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const server = createServer((_req, res) => {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.write('{');
    timer = setTimeout(() => res.end('}'), 400);
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const config = { revision: 'r', baseURL: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, model: 'vision', token: 'local-token' };
    await expect(createModelTransport({ timeoutMs: 150 }).test(config, 'text', new AbortController().signal)).rejects.toThrow('MODEL_TIMEOUT');
  } finally {
    clearTimeout(timer); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
test('an HTTP 200 response without assistant content is a protocol error rather than a network failure',async()=>{
  const server=createServer((_req,res)=>{res.setHeader('Content-Type','application/json');res.end('{"unexpected":true}');});server.listen(0,'127.0.0.1');await once(server,'listening');
  try{await expect(createModelTransport().test({revision:'r',baseURL:`http://127.0.0.1:${(server.address() as {port:number}).port}/v1`,model:'vision',token:'local-token'},'text',new AbortController().signal)).rejects.toThrow('MODEL_RESPONSE_INVALID');}
  finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
