import { describe, it, expect } from 'vitest';
import { SERVER_TEMPLATES } from '../src/templates/llmSimulators.js';
import { MockServerConfigSchema, NEGATIVE_ROUTE_PRIORITY, RouteConfig } from '../src/types/core.js';

function byId(id: string) {
  const template = SERVER_TEMPLATES.find((t) => t.id === id);
  if (!template) {
    throw new Error(`Template not found: ${id}`);
  }
  return template;
}

function negativeRoutes(routes: RouteConfig[], method: string, path: string): RouteConfig[] {
  return routes.filter(
    (r) => r.method === method && r.path === path && r.tags?.includes('negative')
  );
}

describe('SERVER_TEMPLATES registry', () => {
  it('lists the OpenAI and Anthropic simulators with their default ports', () => {
    expect(SERVER_TEMPLATES.map((t) => t.id)).toEqual([
      'openai-api-simulator',
      'anthropic-api-simulator',
    ]);
    expect(byId('openai-api-simulator').defaultPort).toBe(4010);
    expect(byId('anthropic-api-simulator').defaultPort).toBe(4011);
  });
});

describe('OpenAI API Simulator template', () => {
  const template = byId('openai-api-simulator');

  it('builds a fully-valid MockServerConfig on the requested port', () => {
    const config = template.build(4010);
    const parsed = MockServerConfigSchema.parse(config);
    expect(parsed.name).toBe('OpenAI API Simulator');
    expect(parsed.port).toBe(4010);
    expect(parsed.protocol).toBe('http');
    expect(parsed.enabled).toBe(true);
  });

  it('serves chat completions as a stream route with the openai-chat generator', () => {
    const config = template.build();
    const route = config.routes.find(
      (r) => r.method === 'POST' && r.path === '/v1/chat/completions' && r.enabled
    );
    expect(route).toBeDefined();
    expect(route!.response.type).toBe('stream');
    expect(route!.response.statusCode).toBe(200);
    expect(route!.response.stream?.generator?.protocol).toBe('openai-chat');
    expect(route!.response.stream?.generator?.reply).toContain('{{lastUserMessage}}');
    expect(route!.response.stream?.chunks).toBeUndefined();
  });

  it('serves a static models list', () => {
    const config = template.build();
    const route = config.routes.find((r) => r.method === 'GET' && r.path === '/v1/models');
    expect(route).toBeDefined();
    expect(route!.enabled).toBe(true);
    expect(route!.response.type).toBe('static');
    const content = route!.response.body?.content as { object: string; data: { id: string }[] };
    expect(content.object).toBe('list');
    expect(content.data.map((m) => m.id)).toEqual(['gpt-4o', 'gpt-4o-mini']);
  });

  it('registers disabled negative-flow routes at NEGATIVE_ROUTE_PRIORITY', () => {
    const config = template.build();
    const negatives = negativeRoutes(config.routes, 'POST', '/v1/chat/completions');
    expect(negatives).toHaveLength(4);
    for (const route of negatives) {
      expect(route.enabled).toBe(false);
      expect(route.priority).toBe(NEGATIVE_ROUTE_PRIORITY);
      expect(route.tags).toContain('negative');
    }
    expect(negatives.map((r) => r.response.statusCode).sort()).toEqual([400, 401, 429, 500]);

    const rateLimited = negatives.find((r) => r.response.statusCode === 429)!;
    expect(rateLimited.response.headers?.['retry-after']).toBe('30');
    const rateLimitedBody = rateLimited.response.body?.content as {
      error: { code: string };
    };
    expect(rateLimitedBody.error.code).toBe('rate_limit_exceeded');

    const contextExceeded = negatives.find((r) => r.response.statusCode === 400)!;
    const contextBody = contextExceeded.response.body?.content as { error: { code: string } };
    expect(contextBody.error.code).toBe('context_length_exceeded');
  });
});

describe('Anthropic API Simulator template', () => {
  const template = byId('anthropic-api-simulator');

  it('builds a fully-valid MockServerConfig on the requested port', () => {
    const config = template.build(4011);
    const parsed = MockServerConfigSchema.parse(config);
    expect(parsed.name).toBe('Anthropic API Simulator');
    expect(parsed.port).toBe(4011);
  });

  it('serves messages as a stream route with the anthropic-messages generator', () => {
    const config = template.build();
    const route = config.routes.find(
      (r) => r.method === 'POST' && r.path === '/v1/messages' && r.enabled
    );
    expect(route).toBeDefined();
    expect(route!.response.type).toBe('stream');
    expect(route!.response.stream?.generator?.protocol).toBe('anthropic-messages');
    expect(route!.response.stream?.generator?.reply).toContain('{{lastUserMessage}}');
  });

  it('serves a static models list', () => {
    const config = template.build();
    const route = config.routes.find((r) => r.method === 'GET' && r.path === '/v1/models');
    expect(route).toBeDefined();
    const content = route!.response.body?.content as { data: { id: string }[]; has_more: boolean };
    expect(content.data.map((m) => m.id)).toEqual(['claude-sonnet-5', 'claude-haiku-4-5']);
    expect(content.has_more).toBe(false);
  });

  it('registers disabled negative-flow routes at NEGATIVE_ROUTE_PRIORITY', () => {
    const config = template.build();
    const negatives = negativeRoutes(config.routes, 'POST', '/v1/messages');
    expect(negatives).toHaveLength(3);
    for (const route of negatives) {
      expect(route.enabled).toBe(false);
      expect(route.priority).toBe(NEGATIVE_ROUTE_PRIORITY);
      expect(route.tags).toContain('negative');
    }
    expect(negatives.map((r) => r.response.statusCode).sort()).toEqual([401, 429, 529]);

    const overloaded = negatives.find((r) => r.response.statusCode === 529)!;
    const overloadedBody = overloaded.response.body?.content as { error: { type: string } };
    expect(overloadedBody.error.type).toBe('overloaded_error');

    const rateLimited = negatives.find((r) => r.response.statusCode === 429)!;
    expect(rateLimited.response.headers?.['retry-after']).toBe('30');
  });
});

describe('template id freshness', () => {
  it('mints a fresh server id and fresh, unique route ids across two build() calls', () => {
    for (const template of SERVER_TEMPLATES) {
      const first = template.build();
      const second = template.build();

      expect(first.id).not.toBe(second.id);

      const firstRouteIds = first.routes.map((r) => r.id);
      const secondRouteIds = second.routes.map((r) => r.id);
      expect(new Set(firstRouteIds).size).toBe(firstRouteIds.length);
      expect(new Set(secondRouteIds).size).toBe(secondRouteIds.length);
      expect(firstRouteIds.some((id) => secondRouteIds.includes(id))).toBe(false);
    }
  });
});
