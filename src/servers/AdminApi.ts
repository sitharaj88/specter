import { z } from 'zod';
import { ChaosConfig, ChaosConfigSchema, RequestLogEntry, RouteConfig } from '../types/core.js';

/**
 * WireMock-style runtime Admin & Verification API. Pure and vscode-free: the
 * router is a function of (host, request) → response, so every endpoint is
 * unit-testable without a socket. HttpMockServer consults it FIRST, before
 * matching, chaos, contract validation and the stream branch — admin traffic is
 * never matched, logged, counted, delayed, or failed.
 */
export const ADMIN_PREFIX = '/__mocklify';

/** Ring-buffer cap: the newest N requests are kept for verification. */
export const ADMIN_REQUEST_BUFFER_LIMIT = 1000;

/** Default / maximum `limit` for GET /__mocklify/requests. */
export const ADMIN_REQUESTS_DEFAULT_LIMIT = 100;
export const ADMIN_REQUESTS_MAX_LIMIT = 1000;

/** How many matching requests a verify response echoes back. */
export const ADMIN_VERIFY_SAMPLE_SIZE = 10;

export const ADMIN_ENDPOINTS = [
  'GET /__mocklify/health',
  'GET /__mocklify/requests',
  'DELETE /__mocklify/requests',
  'POST /__mocklify/verify',
  'GET /__mocklify/routes',
  'PATCH /__mocklify/routes/:id',
  'POST /__mocklify/state/reset',
  'PUT /__mocklify/chaos',
  'DELETE /__mocklify/chaos',
] as const;

/** A buffered request: exactly the logged shape, minus its generated id. */
export type AdminLogEntry = Omit<RequestLogEntry, 'id'>;

export type AdminResetScope = 'stateful' | 'sequences' | 'hits' | 'all';

/** Everything the router needs from the running server, and nothing else. */
export interface AdminApiHost {
  id: string;
  name: string;
  port: number;
  tls: boolean;
  startedAt?: Date;
  requestCount: number;
  routes: RouteConfig[];
  /** Oldest-first; the router reverses for newest-first output. */
  requests: AdminLogEntry[];
  /** Empty the ring buffer, returning how many entries were dropped. */
  clearRequests(): number;
  hits(routeId: string): number;
  /** Runtime-only enabled override, or undefined when none is set. */
  routeOverride(routeId: string): boolean | undefined;
  setRouteOverride(routeId: string, enabled: boolean): void;
  resetStateful(): void;
  resetSequences(): void;
  resetHits(): void;
  setChaosOverride(chaos: ChaosConfig | undefined): void;
}

export interface AdminRequest {
  method: string;
  /** Full path including the /__mocklify prefix, query string already stripped. */
  path: string;
  query: Record<string, string | string[] | undefined>;
  body?: unknown;
}

export interface AdminResponse {
  statusCode: number;
  body: unknown;
}

const VerifyBodySchema = z.object({
  method: z.string().optional(),
  path: z.string().optional(),
  bodyContains: z.string().optional(),
  headers: z.record(z.string()).optional(),
  query: z.record(z.string()).optional(),
  atLeast: z.number().int().min(0).optional(),
  atMost: z.number().int().min(0).optional(),
  exactly: z.number().int().min(0).optional(),
});

const RoutePatchSchema = z.object({ enabled: z.boolean() });

const StateResetSchema = z.object({
  scope: z.enum(['stateful', 'sequences', 'hits', 'all']).optional(),
});

/** True when a request path belongs to the admin API. */
export function isAdminPath(path: string): boolean {
  return path.startsWith(ADMIN_PREFIX);
}

function segments(path: string): string[] {
  return path.split('/').filter(Boolean);
}

/**
 * Path filter used by `requests?path=` and `verify.path`: exact match, or
 * Express-style `:param` segments (`/users/:id` matches `/users/42`), or a
 * trailing `*` that swallows any deeper path (`/api/*` matches `/api/a/b`).
 * Deliberately NOT the RequestMatcher rules — there `*` means one segment.
 */
export function matchesAdminPath(actual: string, pattern: string): boolean {
  const actualParts = segments(actual);
  const patternParts = segments(pattern);

  for (let i = 0; i < patternParts.length; i++) {
    const part = patternParts[i];

    // Trailing wildcard: matches one or more remaining segments
    if (part === '*' && i === patternParts.length - 1) {
      return actualParts.length > i;
    }
    if (i >= actualParts.length) {
      return false;
    }
    if (part.startsWith(':')) {
      continue;
    }
    if (part !== actualParts[i]) {
      return false;
    }
  }

  return actualParts.length === patternParts.length;
}

function firstValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function headerValue(
  headers: Record<string, string | string[] | undefined>,
  key: string
): string | undefined {
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      return Array.isArray(v) ? v[0] : v;
    }
  }
  return undefined;
}

function bodyText(body: unknown): string {
  if (body === undefined || body === null) return '';
  return typeof body === 'string' ? body : JSON.stringify(body);
}

interface EntryFilter {
  method?: string;
  path?: string;
  matched?: boolean;
  bodyContains?: string;
  headers?: Record<string, string>;
  query?: Record<string, string>;
}

function entryMatches(entry: AdminLogEntry, filter: EntryFilter): boolean {
  if (filter.method && entry.request.method.toUpperCase() !== filter.method.toUpperCase()) {
    return false;
  }
  if (filter.path && !matchesAdminPath(entry.request.path, filter.path)) {
    return false;
  }
  if (filter.matched !== undefined && entry.matched !== filter.matched) {
    return false;
  }
  if (filter.bodyContains && !bodyText(entry.request.body).includes(filter.bodyContains)) {
    return false;
  }
  if (filter.headers) {
    for (const [key, expected] of Object.entries(filter.headers)) {
      const actual = headerValue(entry.request.headers, key);
      if (actual === undefined || actual.toLowerCase() !== expected.toLowerCase()) {
        return false;
      }
    }
  }
  if (filter.query) {
    for (const [key, expected] of Object.entries(filter.query)) {
      if (firstValue(entry.request.query[key]) !== expected) {
        return false;
      }
    }
  }
  return true;
}

/** Public entry view: the logged shape minus the serverId. */
function publicEntry(entry: AdminLogEntry): Omit<AdminLogEntry, 'serverId'> {
  const { serverId: _serverId, ...rest } = entry;
  return rest;
}

function badRequest(message: string): AdminResponse {
  return { statusCode: 400, body: { error: message } };
}

function zodMessage(error: z.ZodError): string {
  const issue = error.issues[0];
  const where = issue.path.join('.');
  return where ? `${where}: ${issue.message}` : issue.message;
}

function parseLimit(raw: string | undefined): number {
  const parsed = raw === undefined ? NaN : Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return ADMIN_REQUESTS_DEFAULT_LIMIT;
  }
  return Math.min(parsed, ADMIN_REQUESTS_MAX_LIMIT);
}

function parseBoolean(raw: string | undefined): boolean | undefined {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return undefined;
}

function unknownEndpoint(): AdminResponse {
  return {
    statusCode: 404,
    body: { error: 'Unknown admin endpoint', endpoints: [...ADMIN_ENDPOINTS] },
  };
}

/**
 * Route one admin request. `req.path` must start with ADMIN_PREFIX (the caller
 * has already decided this request is admin traffic).
 */
export function handleAdminRequest(host: AdminApiHost, req: AdminRequest): AdminResponse {
  const raw = req.path.slice(ADMIN_PREFIX.length);
  const sub = raw.replace(/\/+$/, '') || '/';
  const method = req.method.toUpperCase();

  if (sub === '/health') {
    return method === 'GET' ? health(host) : unknownEndpoint();
  }
  if (sub === '/requests') {
    if (method === 'GET') return listRequests(host, req);
    if (method === 'DELETE') return { statusCode: 200, body: { cleared: host.clearRequests() } };
    return unknownEndpoint();
  }
  if (sub === '/verify') {
    return method === 'POST' ? verify(host, req) : unknownEndpoint();
  }
  if (sub === '/routes') {
    return method === 'GET' ? listRoutes(host) : unknownEndpoint();
  }
  if (sub.startsWith('/routes/')) {
    return method === 'PATCH' ? patchRoute(host, sub.slice('/routes/'.length), req) : unknownEndpoint();
  }
  if (sub === '/state/reset') {
    return method === 'POST' ? resetState(host, req) : unknownEndpoint();
  }
  if (sub === '/chaos') {
    if (method === 'PUT') return putChaos(host, req);
    if (method === 'DELETE') {
      host.setChaosOverride(undefined);
      return { statusCode: 200, body: { chaos: null } };
    }
    return unknownEndpoint();
  }

  return unknownEndpoint();
}

function health(host: AdminApiHost): AdminResponse {
  const startedAt = host.startedAt ?? new Date();
  return {
    statusCode: 200,
    body: {
      ok: true,
      id: host.id,
      name: host.name,
      port: host.port,
      protocol: 'http',
      tls: host.tls,
      startedAt: startedAt.toISOString(),
      uptimeMs: Math.max(0, Date.now() - startedAt.getTime()),
      requestCount: host.requestCount,
    },
  };
}

function listRequests(host: AdminApiHost, req: AdminRequest): AdminResponse {
  const filter: EntryFilter = {
    method: firstValue(req.query.method),
    path: firstValue(req.query.path),
    matched: parseBoolean(firstValue(req.query.matched)),
  };
  const limit = parseLimit(firstValue(req.query.limit));

  // Newest first, then filter, then limit — `total` reflects the filters only.
  const filtered = [...host.requests].reverse().filter((entry) => entryMatches(entry, filter));

  return {
    statusCode: 200,
    body: { total: filtered.length, requests: filtered.slice(0, limit).map(publicEntry) },
  };
}

function verify(host: AdminApiHost, req: AdminRequest): AdminResponse {
  const parsed = VerifyBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return badRequest(zodMessage(parsed.error));
  }

  const { atLeast, atMost, exactly, ...criteria } = parsed.data;
  const matches = [...host.requests].reverse().filter((entry) => entryMatches(entry, criteria));
  const count = matches.length;

  // No bound given at all ⇒ "was it called?" ⇒ atLeast 1.
  const noBounds = atLeast === undefined && atMost === undefined && exactly === undefined;
  const expected = noBounds ? { atLeast: 1 } : { atLeast, atMost, exactly };

  let pass = true;
  if (noBounds) {
    pass = count >= 1;
  } else {
    if (atLeast !== undefined) pass = pass && count >= atLeast;
    if (atMost !== undefined) pass = pass && count <= atMost;
    if (exactly !== undefined) pass = pass && count === exactly;
  }

  return {
    statusCode: 200,
    body: {
      pass,
      count,
      expected,
      requests: matches.slice(0, ADMIN_VERIFY_SAMPLE_SIZE).map(publicEntry),
    },
  };
}

function listRoutes(host: AdminApiHost): AdminResponse {
  return {
    statusCode: 200,
    body: {
      routes: host.routes.map((route) => {
        const override = host.routeOverride(route.id);
        return {
          id: route.id,
          name: route.name,
          method: route.method,
          path: route.path,
          enabled: override ?? route.enabled,
          hits: host.hits(route.id),
          runtimeOverride: override !== undefined,
        };
      }),
    },
  };
}

function patchRoute(host: AdminApiHost, routeId: string, req: AdminRequest): AdminResponse {
  const id = decodeURIComponent(routeId);
  if (!host.routes.some((route) => route.id === id)) {
    return { statusCode: 404, body: { error: 'Unknown route id' } };
  }

  const parsed = RoutePatchSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return badRequest(zodMessage(parsed.error));
  }

  host.setRouteOverride(id, parsed.data.enabled);
  return { statusCode: 200, body: { id, enabled: parsed.data.enabled, runtimeOnly: true } };
}

function resetState(host: AdminApiHost, req: AdminRequest): AdminResponse {
  const parsed = StateResetSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return badRequest(zodMessage(parsed.error));
  }

  const scope: AdminResetScope = parsed.data.scope ?? 'all';
  const reset: Exclude<AdminResetScope, 'all'>[] = [];

  if (scope === 'stateful' || scope === 'all') {
    host.resetStateful();
    reset.push('stateful');
  }
  if (scope === 'sequences' || scope === 'all') {
    host.resetSequences();
    reset.push('sequences');
  }
  if (scope === 'hits' || scope === 'all') {
    host.resetHits();
    reset.push('hits');
  }

  return { statusCode: 200, body: { reset } };
}

function putChaos(host: AdminApiHost, req: AdminRequest): AdminResponse {
  const parsed = ChaosConfigSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return badRequest(zodMessage(parsed.error));
  }
  host.setChaosOverride(parsed.data);
  return { statusCode: 200, body: { chaos: parsed.data } };
}
