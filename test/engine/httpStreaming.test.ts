import { describe, it, expect, afterEach } from 'vitest';
import net from 'node:net';
import { HttpMockServer } from '../../src/servers/HttpMockServer.js';
import { MockServerConfig, RequestLogEntry, RouteConfig, StreamConfig } from '../../src/types/core.js';

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

const streamRoute = (
  id: string,
  path: string,
  stream: StreamConfig,
  overrides: Partial<RouteConfig> = {}
): RouteConfig => ({
  id,
  name: id,
  enabled: true,
  method: 'POST',
  path,
  response: { type: 'stream', statusCode: 200, stream },
  ...overrides,
});

const baseConfig = (port: number, routes: RouteConfig[]): MockServerConfig => ({
  id: '00000000-0000-0000-0000-000000000000',
  name: 'test',
  port,
  protocol: 'http',
  enabled: true,
  routes,
});

let running: HttpMockServer | null = null;
const logs: RequestLogEntry[] = [];

async function boot(config: MockServerConfig): Promise<HttpMockServer> {
  const server = new HttpMockServer(config);
  server.onEvent((e) => {
    if (e.type === 'request:received') logs.push(e.entry);
  });
  await server.start();
  running = server;
  return server;
}

afterEach(async () => {
  logs.length = 0;
  if (running) {
    await running.stop();
    running = null;
  }
});

/** The log entry is emitted as the socket closes, a tick after the body resolves. */
async function waitForLog(): Promise<RequestLogEntry> {
  for (let i = 0; i < 100 && logs.length === 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  expect(logs).toHaveLength(1);
  return logs[0];
}

/** SSE frames, split on the blank-line separator. */
function frames(body: string): string[] {
  return body.split('\n\n').filter((f) => f.length > 0);
}

describe('HttpMockServer — streaming responses', () => {
  it('streams an OpenAI SSE completion for a request body with "stream": true', async () => {
    const port = await freePort();
    await boot(
      baseConfig(port, [
        streamRoute('chat', '/v1/chat/completions', {
          mode: 'sse',
          generator: {
            protocol: 'openai-chat',
            reply: 'You said: {{lastUserMessage}}',
            chunkChars: 4,
            tokensPerSecond: 2000,
          },
        } as StreamConfig),
      ])
    );

    const res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-4o',
        stream: true,
        messages: [
          { role: 'system', content: 'be brief' },
          { role: 'user', content: 'ping' },
        ],
      }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(res.headers.get('x-accel-buffering')).toBe('no');

    const parts = frames(await res.text());
    expect(parts[parts.length - 1]).toBe('data: [DONE]');

    const chunks = parts.slice(0, -1).map((f) => JSON.parse(f.slice('data: '.length)));
    expect(chunks[0].choices[0].delta).toEqual({ role: 'assistant', content: '' });
    expect(chunks.every((c) => c.object === 'chat.completion.chunk' && c.model === 'gpt-4o')).toBe(
      true
    );
    expect(
      chunks
        .slice(1, -1)
        .map((c) => c.choices[0].delta.content)
        .join('')
    ).toBe('You said: ping');
    expect(chunks[chunks.length - 1].choices[0].finish_reason).toBe('stop');

    const entry = await waitForLog();
    expect(entry.matched).toBe(true);
    expect(entry.routeId).toBe('chat');
    expect(entry.response.statusCode).toBe(200);
    expect(entry.response.headers['Content-Type']).toBe('text/event-stream; charset=utf-8');
    expect(entry.response.body).toEqual({ stream: true, mode: 'sse', frames: parts.length });
    expect(entry.response.duration).toBeGreaterThanOrEqual(0);
  });

  it('serves a single JSON body through the same route when stream is absent', async () => {
    const port = await freePort();
    await boot(
      baseConfig(port, [
        streamRoute('chat', '/v1/messages', {
          mode: 'sse',
          generator: { protocol: 'anthropic-messages', reply: 'Hi {{lastUserMessage}}' },
        } as StreamConfig),
      ])
    );

    const res = await fetch(`http://127.0.0.1:${port}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: [{ type: 'text', text: 'bob' }] }] }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json');
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text: 'Hi bob' }],
      stop_reason: 'end_turn',
    });

    const entry = await waitForLog();
    expect(entry.response.body).toEqual({ stream: true, mode: 'json', frames: 1 });
  });

  it('streams configured chunks in order, templated, with route headers overriding engine ones', async () => {
    const port = await freePort();
    const route = streamRoute('ticker', '/ticker/:symbol', {
      mode: 'sse',
      intervalMs: 0,
      endWithDone: true,
      chunks: [
        { data: '{"symbol":"{{params.symbol}}"}', event: 'open', id: '1' },
        { data: 'line one\nline two', event: 'tick' },
      ],
    } as StreamConfig);
    route.response.statusCode = 201;
    route.response.headers = { 'X-Accel-Buffering': 'yes', 'X-Route': 'ticker' };

    await boot({
      ...baseConfig(port, [route]),
      settings: { defaultHeaders: { 'X-Server': 'mocklify' } },
    });

    const res = await fetch(`http://127.0.0.1:${port}/ticker/ACME`, { method: 'POST' });
    expect(res.status).toBe(201);
    expect(res.headers.get('x-server')).toBe('mocklify'); // server default survives
    expect(res.headers.get('x-route')).toBe('ticker');
    expect(res.headers.get('x-accel-buffering')).toBe('yes'); // route header beats engine header

    expect(await res.text()).toBe(
      'event: open\nid: 1\ndata: {"symbol":"ACME"}\n\n' +
        'event: tick\ndata: line one\ndata: line two\n\n' +
        'data: [DONE]\n\n'
    );

    const entry = await waitForLog();
    expect(entry.response.statusCode).toBe(201);
    expect(entry.response.body).toEqual({ stream: true, mode: 'sse', frames: 3 });
  });

  it('streams ndjson without SSE framing', async () => {
    const port = await freePort();
    await boot(
      baseConfig(port, [
        streamRoute('events', '/events', {
          mode: 'ndjson',
          intervalMs: 0,
          chunks: [{ data: '{"n":1}' }, { data: '{"n":2}' }],
        } as StreamConfig),
      ])
    );

    const res = await fetch(`http://127.0.0.1:${port}/events`, { method: 'POST' });
    expect(res.headers.get('content-type')).toBe('application/x-ndjson; charset=utf-8');
    expect(await res.text()).toBe('{"n":1}\n{"n":2}\n');

    const entry = await waitForLog();
    expect(entry.response.body).toEqual({ stream: true, mode: 'ndjson', frames: 2 });
  });

  it('stops writing and logs aborted:true when the client disconnects', async () => {
    const port = await freePort();
    await boot(
      baseConfig(port, [
        streamRoute('slow', '/slow', {
          mode: 'sse',
          intervalMs: 40,
          chunks: Array.from({ length: 200 }, (_, i) => ({ data: String(i) })),
        } as StreamConfig),
      ])
    );

    const controller = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/slow`, {
      method: 'POST',
      signal: controller.signal,
    });
    const reader = res.body!.getReader();
    await reader.read();
    controller.abort();

    const entry = await waitForLog();
    expect(entry.response.body).toMatchObject({ stream: true, mode: 'sse', aborted: true });
    const written = (entry.response.body as { frames: number }).frames;
    expect(written).toBeGreaterThan(0);
    expect(written).toBeLessThan(200); // the plan was cut short
  });

  it('stop() does not hang while a stream is still writing', async () => {
    const port = await freePort();
    const server = await boot(
      baseConfig(port, [
        streamRoute('endless', '/endless', {
          mode: 'sse',
          intervalMs: 50,
          chunks: Array.from({ length: 500 }, (_, i) => ({ data: String(i) })),
        } as StreamConfig),
      ])
    );

    const res = await fetch(`http://127.0.0.1:${port}/endless`, { method: 'POST' });
    await res.body!.getReader().read();

    await server.stop();
    running = null;
    expect(server.state.status).toBe('stopped');

    const entry = await waitForLog();
    expect(entry.response.body).toMatchObject({ aborted: true });
  }, 10_000);

  it('falls back to the 500 generation-error path when a chunk template is broken', async () => {
    const port = await freePort();
    await boot(
      baseConfig(port, [
        streamRoute('broken', '/broken', {
          mode: 'sse',
          chunks: [{ data: '{{#if}}' }],
        } as StreamConfig),
      ])
    );

    const res = await fetch(`http://127.0.0.1:${port}/broken`, { method: 'POST' });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe('Response Generation Error');

    const entry = await waitForLog();
    expect(entry.response.statusCode).toBe(500);
  });
});
