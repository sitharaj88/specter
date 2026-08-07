import { describe, it, expect, beforeEach } from 'vitest';
import {
  ADMIN_ENDPOINTS,
  ADMIN_PREFIX,
  AdminApiHost,
  AdminLogEntry,
  AdminRequest,
  handleAdminRequest,
  isAdminPath,
  matchesAdminPath,
} from '../../src/servers/AdminApi.js';
import { ChaosConfig, RouteConfig } from '../../src/types/core.js';

function entry(overrides: {
  method?: string;
  path?: string;
  matched?: boolean;
  body?: unknown;
  headers?: Record<string, string | string[] | undefined>;
  query?: Record<string, string | string[] | undefined>;
  statusCode?: number;
  routeId?: string;
}): AdminLogEntry {
  return {
    serverId: 'srv',
    routeId: overrides.routeId,
    timestamp: new Date('2024-01-01T00:00:00.000Z'),
    request: {
      method: overrides.method ?? 'GET',
      path: overrides.path ?? '/users',
      url: overrides.path ?? '/users',
      headers: overrides.headers ?? {},
      query: overrides.query ?? {},
      body: overrides.body,
    },
    response: {
      statusCode: overrides.statusCode ?? 200,
      headers: {},
      duration: 1,
    },
    matched: overrides.matched ?? true,
  };
}

const route = (id: string, path: string, enabled = true): RouteConfig => ({
  id,
  name: id,
  enabled,
  method: 'GET',
  path,
  response: { type: 'static', statusCode: 200 },
});

interface FakeHost extends AdminApiHost {
  overrides: Map<string, boolean>;
  hitMap: Map<string, number>;
  chaos: ChaosConfig | undefined;
  resets: string[];
}

function fakeHost(requests: AdminLogEntry[] = [], routes: RouteConfig[] = []): FakeHost {
  const host: FakeHost = {
    id: 'srv',
    name: 'Test',
    port: 4000,
    tls: false,
    startedAt: new Date(Date.now() - 5_000),
    requestCount: requests.length,
    routes,
    requests,
    overrides: new Map(),
    hitMap: new Map(),
    chaos: undefined,
    resets: [],
    clearRequests: () => {
      const n = host.requests.length;
      host.requests = [];
      return n;
    },
    hits: (id) => host.hitMap.get(id) ?? 0,
    routeOverride: (id) => host.overrides.get(id),
    setRouteOverride: (id, enabled) => void host.overrides.set(id, enabled),
    resetStateful: () => void host.resets.push('stateful'),
    resetSequences: () => void host.resets.push('sequences'),
    resetHits: () => void host.resets.push('hits'),
    setChaosOverride: (chaos) => {
      host.chaos = chaos;
    },
  };
  return host;
}

const call = (
  host: AdminApiHost,
  method: string,
  path: string,
  extra: Partial<AdminRequest> = {}
) => handleAdminRequest(host, { method, path, query: {}, ...extra });

describe('AdminApi — path helpers', () => {
  it('isAdminPath only claims the /__mocklify prefix', () => {
    expect(isAdminPath('/__mocklify')).toBe(true);
    expect(isAdminPath('/__mocklify/health')).toBe(true);
    expect(isAdminPath('/users')).toBe(false);
    expect(isAdminPath('/api/__mocklify')).toBe(false);
  });

  it('matches exact paths', () => {
    expect(matchesAdminPath('/users', '/users')).toBe(true);
    expect(matchesAdminPath('/users', '/users/1')).toBe(false);
    expect(matchesAdminPath('/users/1', '/users')).toBe(false);
    // leading/trailing slashes are normalized away
    expect(matchesAdminPath('/users/', '/users')).toBe(true);
  });

  it('matches Express-style :param segments', () => {
    expect(matchesAdminPath('/users/42', '/users/:id')).toBe(true);
    expect(matchesAdminPath('/users/42/orders/7', '/users/:id/orders/:orderId')).toBe(true);
    expect(matchesAdminPath('/users', '/users/:id')).toBe(false);
    expect(matchesAdminPath('/accounts/42', '/users/:id')).toBe(false);
  });

  it('matches a trailing * against any deeper path', () => {
    expect(matchesAdminPath('/api/users', '/api/*')).toBe(true);
    expect(matchesAdminPath('/api/users/42/orders', '/api/*')).toBe(true);
    expect(matchesAdminPath('/api', '/api/*')).toBe(false);
    expect(matchesAdminPath('/other/users', '/api/*')).toBe(false);
  });
});

describe('AdminApi — routing and errors', () => {
  it('reports unknown endpoints with the endpoint list', () => {
    const res = call(fakeHost(), 'GET', `${ADMIN_PREFIX}/nope`);
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: 'Unknown admin endpoint', endpoints: [...ADMIN_ENDPOINTS] });
  });

  it('treats a wrong method on a known path as an unknown endpoint', () => {
    expect(call(fakeHost(), 'POST', `${ADMIN_PREFIX}/health`).statusCode).toBe(404);
    expect(call(fakeHost(), 'GET', `${ADMIN_PREFIX}/verify`).statusCode).toBe(404);
  });

  it('tolerates a trailing slash', () => {
    expect(call(fakeHost(), 'GET', `${ADMIN_PREFIX}/health/`).statusCode).toBe(200);
  });

  it('health reports identity, tls and uptime', () => {
    const host = fakeHost();
    host.tls = true;
    host.requestCount = 7;
    const res = call(host, 'GET', `${ADMIN_PREFIX}/health`);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      id: 'srv',
      name: 'Test',
      port: 4000,
      protocol: 'http',
      tls: true,
      requestCount: 7,
    });
    const body = res.body as { uptimeMs: number; startedAt: string };
    expect(body.uptimeMs).toBeGreaterThanOrEqual(4_000);
    expect(body.startedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});

describe('AdminApi — requests', () => {
  const buffer = [
    entry({ method: 'GET', path: '/users' }),
    entry({ method: 'POST', path: '/users', body: { name: 'ada' } }),
    entry({ method: 'GET', path: '/users/42' }),
    entry({ method: 'GET', path: '/missing', matched: false, statusCode: 404 }),
  ];

  it('returns entries newest first without the serverId', () => {
    const res = call(fakeHost([...buffer]), 'GET', `${ADMIN_PREFIX}/requests`);
    const body = res.body as { total: number; requests: { request: { path: string } }[] };
    expect(body.total).toBe(4);
    expect(body.requests.map((r) => r.request.path)).toEqual([
      '/missing',
      '/users/42',
      '/users',
      '/users',
    ]);
    expect(body.requests[0]).not.toHaveProperty('serverId');
  });

  it('filters by method (case-insensitive), path pattern and matched', () => {
    const host = fakeHost([...buffer]);
    const byMethod = call(host, 'GET', `${ADMIN_PREFIX}/requests`, { query: { method: 'post' } });
    expect((byMethod.body as { total: number }).total).toBe(1);

    const byPath = call(host, 'GET', `${ADMIN_PREFIX}/requests`, { query: { path: '/users/:id' } });
    expect((byPath.body as { total: number }).total).toBe(1);

    const byWildcard = call(host, 'GET', `${ADMIN_PREFIX}/requests`, { query: { path: '/users/*' } });
    expect((byWildcard.body as { total: number }).total).toBe(1);

    const unmatched = call(host, 'GET', `${ADMIN_PREFIX}/requests`, { query: { matched: 'false' } });
    expect((unmatched.body as { total: number }).total).toBe(1);
  });

  it('limit trims the page but not the total, and is capped at 1000', () => {
    const host = fakeHost([...buffer]);
    const res = call(host, 'GET', `${ADMIN_PREFIX}/requests`, { query: { limit: '2' } });
    const body = res.body as { total: number; requests: unknown[] };
    expect(body.total).toBe(4);
    expect(body.requests).toHaveLength(2);

    const huge = call(host, 'GET', `${ADMIN_PREFIX}/requests`, { query: { limit: '99999' } });
    expect((huge.body as { requests: unknown[] }).requests).toHaveLength(4);
  });

  it('DELETE empties the buffer and reports how many went', () => {
    const host = fakeHost([...buffer]);
    expect(call(host, 'DELETE', `${ADMIN_PREFIX}/requests`).body).toEqual({ cleared: 4 });
    expect(host.requests).toHaveLength(0);
  });
});

describe('AdminApi — verify', () => {
  const buffer = [
    entry({ method: 'POST', path: '/orders', body: { sku: 'abc-1' }, headers: { 'X-Tenant': 'acme' } }),
    entry({ method: 'POST', path: '/orders', body: { sku: 'zzz-9' }, headers: { 'x-tenant': 'other' } }),
    entry({ method: 'GET', path: '/orders/7', query: { expand: 'items' } }),
  ];

  const verify = (body: unknown) =>
    call(fakeHost([...buffer]), 'POST', `${ADMIN_PREFIX}/verify`, { body }).body as {
      pass: boolean;
      count: number;
      expected: Record<string, number>;
      requests: unknown[];
    };

  it('defaults to atLeast 1 when no bound is given', () => {
    const hit = verify({ method: 'POST', path: '/orders' });
    expect(hit).toMatchObject({ pass: true, count: 2, expected: { atLeast: 1 } });

    const miss = verify({ method: 'DELETE' });
    expect(miss).toMatchObject({ pass: false, count: 0, expected: { atLeast: 1 } });
  });

  it('honours atLeast / atMost / exactly, including combinations', () => {
    expect(verify({ path: '/orders', atLeast: 2 }).pass).toBe(true);
    expect(verify({ path: '/orders', atLeast: 3 }).pass).toBe(false);
    expect(verify({ path: '/orders', atMost: 2 }).pass).toBe(true);
    expect(verify({ path: '/orders', atMost: 1 }).pass).toBe(false);
    expect(verify({ path: '/orders', exactly: 2 }).pass).toBe(true);
    expect(verify({ path: '/orders', exactly: 1 }).pass).toBe(false);
    expect(verify({ path: '/orders', atLeast: 1, atMost: 5 }).pass).toBe(true);
    expect(verify({ path: '/orders', atLeast: 1, atMost: 1 }).pass).toBe(false);
    // atMost 0 is a valid "never called" assertion
    expect(verify({ method: 'PUT', atMost: 0 })).toMatchObject({ pass: true, count: 0 });
  });

  it('echoes the bounds it was given', () => {
    expect(verify({ path: '/orders', atMost: 4 }).expected).toEqual({ atMost: 4 });
  });

  it('filters on bodyContains, headers (case-insensitive) and query', () => {
    expect(verify({ bodyContains: 'abc-1' }).count).toBe(1);
    expect(verify({ bodyContains: 'nope' }).count).toBe(0);
    expect(verify({ headers: { 'x-tenant': 'ACME' } }).count).toBe(1);
    expect(verify({ headers: { 'x-tenant': 'missing' } }).count).toBe(0);
    expect(verify({ query: { expand: 'items' } }).count).toBe(1);
  });

  it('returns at most 10 sample requests', () => {
    const many = Array.from({ length: 25 }, () => entry({ path: '/spam' }));
    const res = call(fakeHost(many), 'POST', `${ADMIN_PREFIX}/verify`, { body: { path: '/spam' } });
    const body = res.body as { count: number; requests: unknown[] };
    expect(body.count).toBe(25);
    expect(body.requests).toHaveLength(10);
  });

  it('rejects an invalid body with 400', () => {
    const res = call(fakeHost(), 'POST', `${ADMIN_PREFIX}/verify`, { body: { atLeast: 'two' } });
    expect(res.statusCode).toBe(400);
    expect((res.body as { error: string }).error).toContain('atLeast');
  });
});

describe('AdminApi — routes and runtime overrides', () => {
  let host: FakeHost;

  beforeEach(() => {
    host = fakeHost([], [route('a', '/a'), route('b', '/b', false)]);
    host.hitMap.set('a', 3);
  });

  it('lists routes with hits and effective enabled', () => {
    const body = call(host, 'GET', `${ADMIN_PREFIX}/routes`).body as {
      routes: { id: string; enabled: boolean; hits: number; runtimeOverride: boolean }[];
    };
    expect(body.routes).toEqual([
      { id: 'a', name: 'a', method: 'GET', path: '/a', enabled: true, hits: 3, runtimeOverride: false },
      { id: 'b', name: 'b', method: 'GET', path: '/b', enabled: false, hits: 0, runtimeOverride: false },
    ]);
  });

  it('PATCH records a runtime-only override that the listing reflects', () => {
    const res = call(host, 'PATCH', `${ADMIN_PREFIX}/routes/b`, { body: { enabled: true } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ id: 'b', enabled: true, runtimeOnly: true });

    const listed = (
      call(host, 'GET', `${ADMIN_PREFIX}/routes`).body as {
        routes: { id: string; enabled: boolean; runtimeOverride: boolean }[];
      }
    ).routes.find((r) => r.id === 'b');
    expect(listed).toMatchObject({ enabled: true, runtimeOverride: true });
  });

  it('404s an unknown route id and 400s an invalid body', () => {
    const missing = call(host, 'PATCH', `${ADMIN_PREFIX}/routes/zzz`, { body: { enabled: true } });
    expect(missing.statusCode).toBe(404);
    expect(missing.body).toEqual({ error: 'Unknown route id' });

    const bad = call(host, 'PATCH', `${ADMIN_PREFIX}/routes/a`, { body: { enabled: 'yes' } });
    expect(bad.statusCode).toBe(400);
  });
});

describe('AdminApi — state reset and chaos override', () => {
  it('resets every scope by default', () => {
    const host = fakeHost();
    expect(call(host, 'POST', `${ADMIN_PREFIX}/state/reset`).body).toEqual({
      reset: ['stateful', 'sequences', 'hits'],
    });
    expect(host.resets).toEqual(['stateful', 'sequences', 'hits']);
  });

  it('resets only the requested scope', () => {
    const host = fakeHost();
    expect(
      call(host, 'POST', `${ADMIN_PREFIX}/state/reset`, { body: { scope: 'hits' } }).body
    ).toEqual({ reset: ['hits'] });
    expect(host.resets).toEqual(['hits']);
  });

  it('rejects an unknown scope', () => {
    const res = call(fakeHost(), 'POST', `${ADMIN_PREFIX}/state/reset`, { body: { scope: 'nope' } });
    expect(res.statusCode).toBe(400);
  });

  it('PUT stores a validated chaos override and DELETE clears it', () => {
    const host = fakeHost();
    const chaos = { enabled: true, failureRate: 1, failureStatus: 500 };
    expect(call(host, 'PUT', `${ADMIN_PREFIX}/chaos`, { body: chaos }).body).toEqual({ chaos });
    expect(host.chaos).toEqual(chaos);

    expect(call(host, 'DELETE', `${ADMIN_PREFIX}/chaos`).body).toEqual({ chaos: null });
    expect(host.chaos).toBeUndefined();
  });

  it('rejects an invalid chaos body', () => {
    const res = call(fakeHost(), 'PUT', `${ADMIN_PREFIX}/chaos`, { body: { failureRate: 2 } });
    expect(res.statusCode).toBe(400);
  });
});
