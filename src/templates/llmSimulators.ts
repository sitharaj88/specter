import { v4 as uuidv4 } from 'uuid';
import { MockServerConfig, NEGATIVE_ROUTE_PRIORITY, RouteConfig } from '../types/core.js';

/**
 * A prebuilt server template. `build` returns a fully-valid MockServerConfig
 * (fresh ids every call) so it can be persisted as-is or fed through
 * MockServerManager.createServer + addRoutes like any AI-generated server.
 */
export interface ServerTemplate {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly defaultPort: number;
  build(port?: number): MockServerConfig;
}

const REPLY_TEMPLATE =
  'This is a simulated response from Mocklify. You said: {{lastUserMessage}}';

// Fixed so template output stays reproducible in tests/snapshots — not a live clock.
const MODEL_CREATED_AT = 1_700_000_000;

const JSON_HEADERS = { 'Content-Type': 'application/json' };

/** Shared shape for the disabled negative-flow routes every template registers. */
function negativeRoute(
  method: RouteConfig['method'],
  path: string,
  name: string,
  statusCode: number,
  body: unknown,
  headers?: Record<string, string>
): RouteConfig {
  return {
    id: uuidv4(),
    name,
    enabled: false,
    method,
    path,
    priority: NEGATIVE_ROUTE_PRIORITY,
    tags: ['negative'],
    response: {
      type: 'static',
      statusCode,
      headers: { ...JSON_HEADERS, ...headers },
      body: { contentType: 'application/json', content: body },
    },
  };
}

function buildOpenAiSimulator(port: number): MockServerConfig {
  const routes: RouteConfig[] = [
    {
      id: uuidv4(),
      name: 'Chat Completions (stream)',
      enabled: true,
      method: 'POST',
      path: '/v1/chat/completions',
      response: {
        type: 'stream',
        statusCode: 200,
        stream: {
          mode: 'sse',
          generator: {
            protocol: 'openai-chat',
            reply: REPLY_TEMPLATE,
          },
        },
      },
    },
    {
      id: uuidv4(),
      name: 'List Models',
      enabled: true,
      method: 'GET',
      path: '/v1/models',
      response: {
        type: 'static',
        statusCode: 200,
        headers: JSON_HEADERS,
        body: {
          contentType: 'application/json',
          content: {
            object: 'list',
            data: [
              { id: 'gpt-4o', object: 'model', created: MODEL_CREATED_AT, owned_by: 'mocklify' },
              {
                id: 'gpt-4o-mini',
                object: 'model',
                created: MODEL_CREATED_AT,
                owned_by: 'mocklify',
              },
            ],
          },
        },
      },
    },
    negativeRoute('POST', '/v1/chat/completions', 'Invalid API Key (401)', 401, {
      error: {
        message: 'Incorrect API key provided.',
        type: 'invalid_request_error',
        code: 'invalid_api_key',
      },
    }),
    negativeRoute(
      'POST',
      '/v1/chat/completions',
      'Rate Limit Exceeded (429)',
      429,
      {
        error: {
          message: 'Rate limit reached for requests. Please try again later.',
          type: 'requests',
          code: 'rate_limit_exceeded',
        },
      },
      { 'retry-after': '30' }
    ),
    negativeRoute('POST', '/v1/chat/completions', 'Context Length Exceeded (400)', 400, {
      error: {
        message:
          "This model's maximum context length is exceeded. Reduce the length of the messages.",
        type: 'invalid_request_error',
        code: 'context_length_exceeded',
      },
    }),
    negativeRoute('POST', '/v1/chat/completions', 'Server Error (500)', 500, {
      error: {
        message: 'The server had an error while processing your request.',
        type: 'server_error',
      },
    }),
  ];

  return {
    id: uuidv4(),
    name: 'OpenAI API Simulator',
    port,
    protocol: 'http',
    enabled: true,
    routes,
  };
}

function buildAnthropicSimulator(port: number): MockServerConfig {
  const routes: RouteConfig[] = [
    {
      id: uuidv4(),
      name: 'Messages (stream)',
      enabled: true,
      method: 'POST',
      path: '/v1/messages',
      response: {
        type: 'stream',
        statusCode: 200,
        stream: {
          mode: 'sse',
          generator: {
            protocol: 'anthropic-messages',
            reply: REPLY_TEMPLATE,
          },
        },
      },
    },
    {
      id: uuidv4(),
      name: 'List Models',
      enabled: true,
      method: 'GET',
      path: '/v1/models',
      response: {
        type: 'static',
        statusCode: 200,
        headers: JSON_HEADERS,
        body: {
          contentType: 'application/json',
          content: {
            data: [
              { id: 'claude-sonnet-5', display_name: 'Claude Sonnet 5', type: 'model' },
              { id: 'claude-haiku-4-5', display_name: 'Claude Haiku 4.5', type: 'model' },
            ],
            has_more: false,
          },
        },
      },
    },
    negativeRoute('POST', '/v1/messages', 'Invalid API Key (401)', 401, {
      type: 'error',
      error: { type: 'authentication_error', message: 'invalid x-api-key' },
    }),
    negativeRoute(
      'POST',
      '/v1/messages',
      'Rate Limit Exceeded (429)',
      429,
      {
        type: 'error',
        error: {
          type: 'rate_limit_error',
          message: 'Rate limit exceeded. Please try again later.',
        },
      },
      { 'retry-after': '30' }
    ),
    negativeRoute('POST', '/v1/messages', 'Overloaded (529)', 529, {
      type: 'error',
      error: { type: 'overloaded_error', message: 'Overloaded' },
    }),
  ];

  return {
    id: uuidv4(),
    name: 'Anthropic API Simulator',
    port,
    protocol: 'http',
    enabled: true,
    routes,
  };
}

/**
 * Registry of prebuilt server templates surfaced by
 * `mocklify.createFromTemplate`. Add future templates (Stripe, GitHub, …)
 * here — each entry is self-contained and only needs id/label/description/
 * defaultPort/build.
 */
export const SERVER_TEMPLATES: ServerTemplate[] = [
  {
    id: 'openai-api-simulator',
    label: 'OpenAI API Simulator',
    description: 'Chat Completions (streaming + non-streaming) and a models list, with toggleable error routes.',
    defaultPort: 4010,
    build: (port = 4010) => buildOpenAiSimulator(port),
  },
  {
    id: 'anthropic-api-simulator',
    label: 'Anthropic API Simulator',
    description: 'Messages API (streaming + non-streaming) and a models list, with toggleable error routes.',
    defaultPort: 4011,
    build: (port = 4011) => buildAnthropicSimulator(port),
  },
];
