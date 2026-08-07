import { describe, it, expect, afterEach } from 'vitest';
import net from 'node:net';
import { HttpMockServer } from '../../src/servers/HttpMockServer.js';
import { ADMIN_REQUEST_BUFFER_LIMIT } from '../../src/servers/AdminApi.js';
import { MockServerConfig, RequestLogEntry, RouteConfig } from '../../src/types/core.js';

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

const staticRoute = (
  id: string,
  path: string,
  method: RouteConfig['method'] = 'GET',
  overrides: Partial<RouteConfig> = {}
): RouteConfig => ({
  id,
  name: id,
  enabled: true,
  method,
  path,
  response: {
    type: 'static',
    statusCode: 200,
    body: { contentType: 'application/json', content: { ok: true, id } },
  },
  ...overrides,
});

const baseConfig = (port: number, routes: RouteConfig[]): MockServerConfig => ({
  id: '00000000-0000-0000-0000-000000000000',
  name: 'admin-test',
  port,
  protocol: 'http',
  enabled: true,
  routes,
});

let running: HttpMockServer | null = null;

async function boot(config: MockServerConfig): Promise<HttpMockServer> {
  const server = new HttpMockServer(config);
  await server.start();
  running = server;
  return server;
}

afterEach(async () => {
  if (running) {
    await running.stop();
    running = null;
  }
});

/**
 * stop()/start() kills undici's pooled keep-alive socket for the port, so the
 * first request after a restart can surface as ECONNRESET. Retry briefly.
 */
async function req(input: string, init?: RequestInit): Promise<Response> {
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await fetch(input, init);
    } catch (error) {
      last = error;
    }
  }
  throw last;
}

const json = async (res: Response): Promise<Record<string, unknown>> =>
  (await res.json()) as Record<string, unknown>;

describe('Admin API — over a live server', () => {
  it('serves health with live counters and JSON content type', async () => {
    const port = await freePort();
    await boot(baseConfig(port, [staticRoute('users', '/users')]));
    const admin = `http://127.0.0.1:${port}/__mocklify`;

    await req(`http://127.0.0.1:${port}/users`);

    const res = await req(`${admin}/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
    const body = await json(res);
    expect(body).toMatchObject({
      ok: true,
      id: '00000000-0000-0000-0000-000000000000',
      name: 'admin-test',
      port,
      protocol: 'http',
      tls: false,
      requestCount: 1,
    });
    expect(typeof body.startedAt).toBe('string');
    expect(body.uptimeMs).toBeGreaterThanOrEqual(0);
  });

  it('buffers matched, 404, chaos and stream requests, and never buffers admin traffic', async () => {
    const port = await freePort();
    const config: MockServerConfig = baseConfig(port, [
      staticRoute('users', '/users'),
      staticRoute('boom', '/boom', 'GET', {
        chaos: { enabled: true, failureRate: 1, failureStatus: 503 },
      }),
      staticRoute('feed', '/feed', 'GET', {
        response: {
          type: 'stream',
          statusCode: 200,
          stream: { mode: 'ndjson', chunks: [{ data: 'a' }, { data: 'b' }], intervalMs: 0 },
        },
      }),
    ]);
    const server = await boot(config);
    const admin = `http://127.0.0.1:${port}/__mocklify`;

    const logged: RequestLogEntry[] = [];
    server.onEvent((e) => {
      if (e.type === 'request:received') logged.push(e.entry);
    });

    await req(`http://127.0.0.1:${port}/users`);
    await req(`http://127.0.0.1:${port}/nope`);
    await req(`http://127.0.0.1:${port}/boom`);
    await (await req(`http://127.0.0.1:${port}/feed`)).text();

    // Admin traffic itself is neither logged nor buffered
    await req(`${admin}/health`);
    await req(`${admin}/routes`);

    expect(logged).toHaveLength(4);
    expect(logged.every((e) => !e.request.path.startsWith('/__mocklify'))).toBe(true);

    const body = await json(await req(`${admin}/requests`));
    const paths = (body.requests as { request: { path: string } }[]).map((r) => r.request.path);
    expect(body.total).toBe(4);
    expect(paths).toEqual(['/feed', '/boom', '/nope', '/users']);

    // requestCount excludes the admin calls
    expect((await json(await req(`${admin}/health`))).requestCount).toBe(4);

    // verify never counts admin calls either
    const verified = await json(
      await req(`${admin}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: '/__mocklify/*' }),
      })
    );
    expect(verified).toMatchObject({ pass: false, count: 0 });
  });

  it('DELETE /requests empties the buffer but keeps hit counters', async () => {
    const port = await freePort();
    await boot(baseConfig(port, [staticRoute('users', '/users')]));
    const admin = `http://127.0.0.1:${port}/__mocklify`;

    await req(`http://127.0.0.1:${port}/users`);
    await req(`http://127.0.0.1:${port}/users`);

    const cleared = await json(await req(`${admin}/requests`, { method: 'DELETE' }));
    expect(cleared).toEqual({ cleared: 2 });

    expect((await json(await req(`${admin}/requests`))).total).toBe(0);
    const routes = (await json(await req(`${admin}/routes`))).routes as { hits: number }[];
    expect(routes[0].hits).toBe(2);
  });

  it('counts hits per route, including chaos-exempt and 404 traffic correctly', async () => {
    const port = await freePort();
    await boot(baseConfig(port, [staticRoute('users', '/users'), staticRoute('orders', '/orders')]));
    const admin = `http://127.0.0.1:${port}/__mocklify`;

    await req(`http://127.0.0.1:${port}/users`);
    await req(`http://127.0.0.1:${port}/users`);
    await req(`http://127.0.0.1:${port}/nothing-here`);

    const routes = (await json(await req(`${admin}/routes`))).routes as {
      id: string;
      hits: number;
    }[];
    expect(routes.find((r) => r.id === 'users')?.hits).toBe(2);
    expect(routes.find((r) => r.id === 'orders')?.hits).toBe(0);
  });

  it('a runtime route override changes what matching serves, and never touches config', async () => {
    const port = await freePort();
    const server = await boot(
      baseConfig(port, [
        staticRoute('ok', '/thing'),
        staticRoute('fail', '/thing', 'GET', {
          enabled: false,
          priority: 10,
          response: {
            type: 'static',
            statusCode: 500,
            body: { contentType: 'application/json', content: { error: 'boom' } },
          },
        }),
      ])
    );
    const admin = `http://127.0.0.1:${port}/__mocklify`;

    expect((await req(`http://127.0.0.1:${port}/thing`)).status).toBe(200);

    const patched = await req(`${admin}/routes/fail`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    expect(await json(patched)).toEqual({ id: 'fail', enabled: true, runtimeOnly: true });

    expect((await req(`http://127.0.0.1:${port}/thing`)).status).toBe(500);
    // Persisted config is untouched — this is a runtime-only switch
    expect(server.config.routes.find((r) => r.id === 'fail')?.enabled).toBe(false);

    // ...and it can be flipped back off
    await req(`${admin}/routes/fail`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    expect((await req(`http://127.0.0.1:${port}/thing`)).status).toBe(200);
  });

  it('drops runtime route overrides on updateConfig and on restart', async () => {
    const port = await freePort();
    const config = baseConfig(port, [staticRoute('a', '/a', 'GET', { enabled: false })]);
    const server = await boot(config);
    const admin = `http://127.0.0.1:${port}/__mocklify`;

    const enable = () =>
      req(`${admin}/routes/a`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      });

    await enable();
    expect((await req(`http://127.0.0.1:${port}/a`)).status).toBe(200);

    await server.updateConfig({ ...config });
    expect((await req(`http://127.0.0.1:${port}/a`)).status).toBe(404);

    await enable();
    expect((await req(`http://127.0.0.1:${port}/a`)).status).toBe(200);
    await server.stop();
    await server.start();
    expect((await req(`http://127.0.0.1:${port}/a`)).status).toBe(404);
  });

  it('start() clears the request buffer and hit counters', async () => {
    const port = await freePort();
    const server = await boot(baseConfig(port, [staticRoute('users', '/users')]));
    const admin = `http://127.0.0.1:${port}/__mocklify`;

    await req(`http://127.0.0.1:${port}/users`);
    expect((await json(await req(`${admin}/requests`))).total).toBe(1);

    await server.stop();
    await server.start();

    expect((await json(await req(`${admin}/requests`))).total).toBe(0);
    const routes = (await json(await req(`${admin}/routes`))).routes as { hits: number }[];
    expect(routes[0].hits).toBe(0);
  });

  it('chaos override applies at runtime and DELETE reverts to the configured chaos', async () => {
    const port = await freePort();
    const config: MockServerConfig = {
      ...baseConfig(port, [
        staticRoute('users', '/users'),
        staticRoute('teapot', '/teapot', 'GET', {
          chaos: { enabled: true, failureRate: 1, failureStatus: 418 },
        }),
      ]),
      chaos: { enabled: true, failureRate: 1, failureStatus: 503 },
    };
    await boot(config);
    const admin = `http://127.0.0.1:${port}/__mocklify`;

    expect((await req(`http://127.0.0.1:${port}/users`)).status).toBe(503);

    // Runtime override replaces the SERVER chaos...
    const put = await req(`${admin}/chaos`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    expect(await json(put)).toEqual({ chaos: { enabled: false } });
    expect((await req(`http://127.0.0.1:${port}/users`)).status).toBe(200);
    // ...but a route-level override still wins
    expect((await req(`http://127.0.0.1:${port}/teapot`)).status).toBe(418);

    const del = await req(`${admin}/chaos`, { method: 'DELETE' });
    expect(await json(del)).toEqual({ chaos: null });
    expect((await req(`http://127.0.0.1:${port}/users`)).status).toBe(503);
  });

  it('resets stateful data through /state/reset', async () => {
    const port = await freePort();
    const collection = { collection: 'widgets', seed: [{ id: '1', name: 'seed' }] };
    await boot(
      baseConfig(port, [
        staticRoute('list', '/widgets', 'GET', { stateful: collection }),
        staticRoute('create', '/widgets', 'POST', { stateful: collection }),
      ])
    );
    const admin = `http://127.0.0.1:${port}/__mocklify`;

    await req(`http://127.0.0.1:${port}/widgets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: '2', name: 'added' }),
    });
    expect(((await (await req(`http://127.0.0.1:${port}/widgets`)).json()) as unknown[])).toHaveLength(2);

    const reset = await req(`${admin}/state/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'stateful' }),
    });
    expect(await json(reset)).toEqual({ reset: ['stateful'] });

    expect(((await (await req(`http://127.0.0.1:${port}/widgets`)).json()) as unknown[])).toHaveLength(1);
  });

  it('/state/reset with scope hits zeroes the counters', async () => {
    const port = await freePort();
    await boot(baseConfig(port, [staticRoute('users', '/users')]));
    const admin = `http://127.0.0.1:${port}/__mocklify`;

    await req(`http://127.0.0.1:${port}/users`);
    const reset = await req(`${admin}/state/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'hits' }),
    });
    expect(await json(reset)).toEqual({ reset: ['hits'] });

    const routes = (await json(await req(`${admin}/routes`))).routes as { hits: number }[];
    expect(routes[0].hits).toBe(0);
    // the buffer is untouched by a hits reset
    expect((await json(await req(`${admin}/requests`))).total).toBe(1);
  });

  it('verifies real traffic end to end', async () => {
    const port = await freePort();
    await boot(baseConfig(port, [staticRoute('orders', '/orders', ['GET', 'POST'])]));
    const admin = `http://127.0.0.1:${port}/__mocklify`;

    await req(`http://127.0.0.1:${port}/orders?tenant=acme`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Tenant': 'acme' },
      body: JSON.stringify({ sku: 'widget-1' }),
    });

    const verify = (body: unknown) =>
      req(`${admin}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }).then(json);

    expect(await verify({ method: 'POST', path: '/orders', exactly: 1 })).toMatchObject({
      pass: true,
      count: 1,
    });
    expect(await verify({ bodyContains: 'widget-1' })).toMatchObject({ pass: true, count: 1 });
    expect(await verify({ headers: { 'x-tenant': 'acme' } })).toMatchObject({ pass: true, count: 1 });
    expect(await verify({ query: { tenant: 'acme' } })).toMatchObject({ pass: true, count: 1 });
    expect(await verify({ path: '/orders', atMost: 0 })).toMatchObject({ pass: false, count: 1 });
  });

  it('unknown admin endpoints answer 404 with the endpoint list', async () => {
    const port = await freePort();
    await boot(baseConfig(port, [staticRoute('users', '/users')]));

    const res = await req(`http://127.0.0.1:${port}/__mocklify/does-not-exist`);
    expect(res.status).toBe(404);
    const body = await json(res);
    expect(body.error).toBe('Unknown admin endpoint');
    expect(Array.isArray(body.endpoints)).toBe(true);
  });

  it('adminApi { enabled: false } makes /__mocklify normal (unmatched) traffic', async () => {
    const port = await freePort();
    const config: MockServerConfig = {
      ...baseConfig(port, [staticRoute('users', '/users')]),
      settings: { adminApi: { enabled: false } },
    };
    const server = await boot(config);

    const logged: RequestLogEntry[] = [];
    server.onEvent((e) => {
      if (e.type === 'request:received') logged.push(e.entry);
    });

    const res = await req(`http://127.0.0.1:${port}/__mocklify/health`);
    expect(res.status).toBe(404);
    const body = await json(res);
    expect(body.error).not.toBe('Unknown admin endpoint');

    // It went through the normal flow: logged, counted, unmatched
    expect(logged).toHaveLength(1);
    expect(logged[0].matched).toBe(false);
    expect(server.state.requestCount).toBe(1);
  });

  it('a mock route may shadow /__mocklify once the admin API is off', async () => {
    const port = await freePort();
    const config: MockServerConfig = {
      ...baseConfig(port, [staticRoute('shadow', '/__mocklify/health')]),
      settings: { adminApi: { enabled: false } },
    };
    await boot(config);

    const res = await req(`http://127.0.0.1:${port}/__mocklify/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, id: 'shadow' });
  });

  it('caps the ring buffer at 1000 entries, keeping the newest', async () => {
    const port = await freePort();
    await boot(baseConfig(port, [staticRoute('ping', '/ping/:n')]));
    const admin = `http://127.0.0.1:${port}/__mocklify`;

    const overflow = ADMIN_REQUEST_BUFFER_LIMIT + 5;
    for (let i = 0; i < overflow; i++) {
      await req(`http://127.0.0.1:${port}/ping/${i}`);
    }

    const body = await json(await req(`${admin}/requests?limit=1000`));
    expect(body.total).toBe(ADMIN_REQUEST_BUFFER_LIMIT);
    const paths = (body.requests as { request: { path: string } }[]).map((r) => r.request.path);
    expect(paths[0]).toBe(`/ping/${overflow - 1}`);
    expect(paths[paths.length - 1]).toBe(`/ping/5`);
    // ...and the evicted ones are gone
    expect((await json(await req(`${admin}/requests?path=/ping/0`))).total).toBe(0);
  }, 120_000);
});
