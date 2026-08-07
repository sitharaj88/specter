import { describe, it, expect } from 'vitest';
import {
  StreamEngine,
  StreamContext,
  StreamFrame,
  encodeFrame,
  encodeSseFrame,
  estimateTokens,
  extractLastUserMessage,
  splitIntoSegments,
  MAX_PLANNED_DURATION_MS,
  MAX_STREAM_FRAMES,
  SSE_DONE_FRAME,
} from '../../src/response/StreamEngine.js';
import { StreamConfig } from '../../src/types/core.js';

const engine = new StreamEngine();

const ctx = (overrides: Partial<StreamContext> = {}): StreamContext => ({
  params: {},
  query: {},
  headers: {},
  body: undefined,
  path: '/v1/chat/completions',
  method: 'POST',
  ...overrides,
});

/** `data:` payload of an SSE frame (single-line payloads only). */
function dataOf(frame: StreamFrame): string {
  const line = frame.payload.split('\n').find((l) => l.startsWith('data: '));
  return line ? line.slice('data: '.length) : '';
}

function jsonOf(frame: StreamFrame): Record<string, unknown> {
  return JSON.parse(dataOf(frame));
}

function eventOf(frame: StreamFrame): string | undefined {
  const line = frame.payload.split('\n').find((l) => l.startsWith('event: '));
  return line?.slice('event: '.length);
}

describe('frame encoding', () => {
  it('encodes a bare SSE frame as one data line plus a blank line', () => {
    expect(encodeSseFrame({ data: 'hello' })).toBe('data: hello\n\n');
  });

  it('emits event and id fields before the data lines, in that order', () => {
    expect(encodeSseFrame({ data: '{}', event: 'ping', id: '42' })).toBe(
      'event: ping\nid: 42\ndata: {}\n\n'
    );
  });

  it('splits multi-line payloads into one data line each', () => {
    // A raw newline inside `data` would otherwise terminate the frame early.
    expect(encodeSseFrame({ data: 'a\nb\nc' })).toBe('data: a\ndata: b\ndata: c\n\n');
  });

  it('preserves an empty payload as a single empty data line', () => {
    expect(encodeSseFrame({ data: '' })).toBe('data: \n\n');
  });

  it('encodes ndjson as one newline-terminated line and chunked as raw bytes', () => {
    expect(encodeFrame('ndjson', { data: '{"a":1}' })).toBe('{"a":1}\n');
    expect(encodeFrame('chunked', { data: 'raw' })).toBe('raw');
    // event/id are SSE-only and must not leak into the other modes
    expect(encodeFrame('ndjson', { data: 'x', event: 'e', id: '1' })).toBe('x\n');
    expect(encodeFrame('chunked', { data: 'x', event: 'e', id: '1' })).toBe('x');
  });
});

describe('splitIntoSegments', () => {
  it('produces consecutive slices whose concatenation is the original text', () => {
    expect(splitIntoSegments('abcdefg', 3)).toEqual(['abc', 'def', 'g']);
    expect(splitIntoSegments('abcdefg', 3).join('')).toBe('abcdefg');
  });

  it('returns nothing for empty text', () => {
    expect(splitIntoSegments('', 4)).toEqual([]);
  });
});

describe('estimateTokens', () => {
  it('rounds up at ~4 chars per token', () => {
    expect(estimateTokens(0)).toBe(0);
    expect(estimateTokens(1)).toBe(1);
    expect(estimateTokens(4)).toBe(1);
    expect(estimateTokens(5)).toBe(2);
  });
});

describe('extractLastUserMessage', () => {
  it('reads OpenAI string content from the LAST user message', () => {
    const body = {
      messages: [
        { role: 'user', content: 'first' },
        { role: 'assistant', content: 'hi' },
        { role: 'user', content: 'second' },
      ],
    };
    expect(extractLastUserMessage(body)).toBe('second');
  });

  it('joins Anthropic text content blocks and skips non-text blocks', () => {
    const body = {
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Hello ' },
            { type: 'image', source: { type: 'base64', data: 'xxx' } },
            { type: 'text', text: 'world' },
          ],
        },
      ],
    };
    expect(extractLastUserMessage(body)).toBe('Hello world');
  });

  it('ignores trailing non-user messages', () => {
    const body = {
      messages: [
        { role: 'user', content: 'question' },
        { role: 'assistant', content: 'answer' },
      ],
    };
    expect(extractLastUserMessage(body)).toBe('question');
  });

  it('returns an empty string when there is nothing to read', () => {
    expect(extractLastUserMessage(undefined)).toBe('');
    expect(extractLastUserMessage('not an object')).toBe('');
    expect(extractLastUserMessage({})).toBe('');
    expect(extractLastUserMessage({ messages: [] })).toBe('');
    expect(extractLastUserMessage({ messages: [{ role: 'assistant', content: 'x' }] })).toBe('');
    expect(extractLastUserMessage({ messages: [{ role: 'user', content: { odd: true } }] })).toBe('');
  });
});

describe('buildStreamPlan — chunks', () => {
  const chunkConfig = (overrides: Partial<StreamConfig> = {}): StreamConfig =>
    ({
      mode: 'sse',
      chunks: [{ data: 'one' }, { data: 'two' }],
      ...overrides,
    }) as StreamConfig;

  it('sets SSE headers and encodes each chunk as a frame', async () => {
    const plan = await engine.buildStreamPlan(chunkConfig(), ctx());
    expect(plan.mode).toBe('sse');
    expect(plan.headers).toEqual({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    expect(plan.frames.map((f) => f.payload)).toEqual(['data: one\n\n', 'data: two\n\n']);
  });

  it('sets ndjson and chunked headers', async () => {
    const nd = await engine.buildStreamPlan(chunkConfig({ mode: 'ndjson' }), ctx());
    expect(nd.headers).toEqual({ 'Content-Type': 'application/x-ndjson; charset=utf-8' });
    expect(nd.frames.map((f) => f.payload)).toEqual(['one\n', 'two\n']);

    const raw = await engine.buildStreamPlan(chunkConfig({ mode: 'chunked' }), ctx());
    expect(raw.headers).toEqual({ 'Content-Type': 'text/plain; charset=utf-8' });
    expect(raw.frames.map((f) => f.payload)).toEqual(['one', 'two']);
  });

  it('defaults the per-frame delay to 50ms, honours intervalMs, and lets delayMs win', async () => {
    const plain = await engine.buildStreamPlan(chunkConfig(), ctx());
    expect(plain.frames.map((f) => f.delayMs)).toEqual([50, 50]);

    const interval = await engine.buildStreamPlan(chunkConfig({ intervalMs: 200 }), ctx());
    expect(interval.frames.map((f) => f.delayMs)).toEqual([200, 200]);

    const perChunk = await engine.buildStreamPlan(
      chunkConfig({ chunks: [{ data: 'a', delayMs: 0 }, { data: 'b' }], intervalMs: 200 }),
      ctx()
    );
    expect(perChunk.frames.map((f) => f.delayMs)).toEqual([0, 200]);
  });

  it('templates chunk data with the request context', async () => {
    const config = chunkConfig({
      chunks: [{ data: '{{params.id}}|{{query.q}}|{{headers.x-tenant}}|{{method}} {{path}}' }],
    });
    const plan = await engine.buildStreamPlan(
      config,
      ctx({
        params: { id: '7' },
        query: { q: 'search' },
        headers: { 'X-Tenant': 'acme' },
        path: '/things',
        method: 'GET',
      })
    );
    expect(plan.frames[0].payload).toBe('data: 7|search|acme|GET /things\n\n');
  });

  it('appends [DONE] only for sse + endWithDone, with no extra delay', async () => {
    const sse = await engine.buildStreamPlan(chunkConfig({ endWithDone: true }), ctx());
    expect(sse.frames).toHaveLength(3);
    expect(sse.frames[2]).toEqual({ payload: SSE_DONE_FRAME, delayMs: 0 });

    const nd = await engine.buildStreamPlan(
      chunkConfig({ mode: 'ndjson', endWithDone: true }),
      ctx()
    );
    expect(nd.frames).toHaveLength(2);
  });
});

describe('buildStreamPlan — openai-chat generator', () => {
  const config = (overrides: Record<string, unknown> = {}): StreamConfig =>
    ({
      mode: 'sse',
      generator: {
        protocol: 'openai-chat',
        reply: 'You said: {{lastUserMessage}}',
        chunkChars: 4,
        ...overrides,
      },
    }) as StreamConfig;

  const askBody = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    messages: [{ role: 'user', content: 'hi' }],
    ...extra,
  });

  it('returns a single JSON frame when the request stream flag is falsy', async () => {
    const plan = await engine.buildStreamPlan(config(), ctx({ body: askBody() }));
    expect(plan.mode).toBe('json');
    expect(plan.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(plan.frames).toHaveLength(1);
    expect(plan.frames[0].delayMs).toBe(0);

    const body = JSON.parse(plan.frames[0].payload);
    expect(body.id).toMatch(/^chatcmpl-[0-9a-f]{32}$/);
    expect(body.object).toBe('chat.completion');
    expect(typeof body.created).toBe('number');
    expect(body.model).toBe('mock-model');
    expect(body.choices).toEqual([
      { index: 0, message: { role: 'assistant', content: 'You said: hi' }, finish_reason: 'stop' },
    ]);
    expect(body.usage.total_tokens).toBe(body.usage.prompt_tokens + body.usage.completion_tokens);
    expect(body.usage.completion_tokens).toBe(estimateTokens('You said: hi'.length));
  });

  it('streams role → content deltas → stop → [DONE] when stream is true', async () => {
    const plan = await engine.buildStreamPlan(
      config(),
      ctx({ body: askBody({ stream: true, model: 'gpt-4o' }) })
    );
    expect(plan.mode).toBe('sse');
    expect(plan.headers['Content-Type']).toBe('text/event-stream; charset=utf-8');

    const last = plan.frames[plan.frames.length - 1];
    expect(last.payload).toBe(SSE_DONE_FRAME);

    const body = plan.frames.slice(0, -1).map(jsonOf);
    expect(body[0].choices).toEqual([
      { index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null },
    ]);
    expect(body.every((c) => c.object === 'chat.completion.chunk')).toBe(true);
    expect(body.every((c) => c.model === 'gpt-4o')).toBe(true); // request model wins
    expect(new Set(body.map((c) => c.id)).size).toBe(1); // one id for the whole stream

    const deltas = body.slice(1, -1) as Array<{ choices: Array<{ delta: { content: string } }> }>;
    expect(deltas.map((c) => c.choices[0].delta.content).join('')).toBe('You said: hi');
    expect(deltas.map((c) => c.choices[0].delta.content)).toEqual(['You ', 'said', ': hi']);

    const final = body[body.length - 1] as { choices: Array<Record<string, unknown>> };
    expect(final.choices).toEqual([{ index: 0, delta: {}, finish_reason: 'stop' }]);
  });

  it('appends a usage chunk only when stream_options.include_usage is true', async () => {
    const without = await engine.buildStreamPlan(
      config(),
      ctx({ body: askBody({ stream: true }) })
    );
    expect(without.frames.slice(0, -1).map(jsonOf).some((c) => 'usage' in c)).toBe(false);

    const plan = await engine.buildStreamPlan(
      config(),
      ctx({ body: askBody({ stream: true, stream_options: { include_usage: true } }) })
    );
    const usageChunk = jsonOf(plan.frames[plan.frames.length - 2]) as {
      choices: unknown[];
      usage: { total_tokens: number; prompt_tokens: number; completion_tokens: number };
    };
    expect(usageChunk.choices).toEqual([]);
    expect(usageChunk.usage.total_tokens).toBe(
      usageChunk.usage.prompt_tokens + usageChunk.usage.completion_tokens
    );
    expect(plan.frames[plan.frames.length - 1].payload).toBe(SSE_DONE_FRAME);
  });

  it('falls back to the generator model then to mock-model', async () => {
    const withGeneratorModel = await engine.buildStreamPlan(
      config({ model: 'house-model' }),
      ctx({ body: askBody() })
    );
    expect(JSON.parse(withGeneratorModel.frames[0].payload).model).toBe('house-model');

    const bare = await engine.buildStreamPlan(config(), ctx({ body: {} }));
    expect(JSON.parse(bare.frames[0].payload).model).toBe('mock-model');
  });

  it('derives the inter-chunk delay from chunkChars and tokensPerSecond', async () => {
    // (16 chars / 4 chars-per-token) / 40 tokens-per-second = 0.1s
    const plan = await engine.buildStreamPlan(
      {
        mode: 'sse',
        generator: { protocol: 'openai-chat', reply: 'x'.repeat(48) },
      } as StreamConfig,
      ctx({ body: { stream: true } })
    );
    const deltaDelays = plan.frames.slice(1, 4).map((f) => f.delayMs);
    expect(deltaDelays).toEqual([100, 100, 100]);
    expect(plan.frames[0].delayMs).toBe(0); // the role chunk goes out immediately
  });

  it('scales delays down so the planned duration stays within 5 minutes', async () => {
    const plan = await engine.buildStreamPlan(
      {
        mode: 'sse',
        generator: {
          protocol: 'openai-chat',
          reply: 'x'.repeat(2000),
          chunkChars: 1,
          tokensPerSecond: 1,
        },
      } as StreamConfig,
      ctx({ body: { stream: true } })
    );
    const total = plan.frames.reduce((sum, f) => sum + f.delayMs, 0);
    expect(total).toBeLessThanOrEqual(MAX_PLANNED_DURATION_MS);
    // 2000 × 250ms = 500s of raw plan, scaled by 0.6
    expect(plan.frames[1].delayMs).toBe(150);
  });

  it('widens the segment size rather than exceeding the frame cap, keeping the reply exact', async () => {
    const reply = 'y'.repeat(40_000);
    const plan = await engine.buildStreamPlan(
      { mode: 'sse', generator: { protocol: 'openai-chat', reply, chunkChars: 1 } } as StreamConfig,
      ctx({ body: { stream: true } })
    );
    expect(plan.frames.length).toBeLessThanOrEqual(MAX_STREAM_FRAMES);

    const deltas = plan.frames.slice(1, -2).map(jsonOf) as Array<{
      choices: Array<{ delta: { content: string } }>;
    }>;
    expect(deltas.map((c) => c.choices[0].delta.content).join('')).toBe(reply);
  });
});

describe('buildStreamPlan — anthropic-messages generator', () => {
  const config = (overrides: Record<string, unknown> = {}): StreamConfig =>
    ({
      mode: 'sse',
      generator: {
        protocol: 'anthropic-messages',
        reply: 'You said: {{lastUserMessage}}',
        chunkChars: 4,
        ...overrides,
      },
    }) as StreamConfig;

  const askBody = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    ...extra,
  });

  it('returns the Messages JSON body when the request stream flag is falsy', async () => {
    const plan = await engine.buildStreamPlan(
      config(),
      ctx({ body: askBody({ model: 'claude-sonnet-5' }) })
    );
    expect(plan.mode).toBe('json');
    expect(plan.headers).toEqual({ 'Content-Type': 'application/json' });

    const body = JSON.parse(plan.frames[0].payload);
    expect(body.id).toMatch(/^msg_[0-9a-f]{32}$/);
    expect(body).toMatchObject({
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-5',
      content: [{ type: 'text', text: 'You said: hi' }],
      stop_reason: 'end_turn',
      stop_sequence: null,
    });
    expect(body.usage.output_tokens).toBe(estimateTokens('You said: hi'.length));
  });

  it('emits the full event sequence and NO [DONE] terminator', async () => {
    const plan = await engine.buildStreamPlan(config(), ctx({ body: askBody({ stream: true }) }));

    expect(plan.frames.map(eventOf)).toEqual([
      'message_start',
      'content_block_start',
      'ping',
      'content_block_delta',
      'content_block_delta',
      'content_block_delta',
      'content_block_stop',
      'message_delta',
      'message_stop',
    ]);
    expect(plan.frames.some((f) => f.payload.includes('[DONE]'))).toBe(false);

    const start = jsonOf(plan.frames[0]) as { message: Record<string, unknown> };
    expect(start.message).toMatchObject({
      type: 'message',
      role: 'assistant',
      content: [],
      stop_reason: null,
    });
    expect((start.message.usage as { output_tokens: number }).output_tokens).toBe(1);

    expect(jsonOf(plan.frames[1])).toEqual({
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    });
    expect(jsonOf(plan.frames[2])).toEqual({ type: 'ping' });

    const deltas = plan.frames.slice(3, 6).map(jsonOf) as Array<{ delta: { text: string } }>;
    expect(deltas.map((d) => d.delta.text).join('')).toBe('You said: hi');
    expect(deltas[0]).toEqual({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: 'You ' },
    });

    expect(jsonOf(plan.frames[6])).toEqual({ type: 'content_block_stop', index: 0 });
    expect(jsonOf(plan.frames[7])).toEqual({
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: estimateTokens('You said: hi'.length) },
    });
    expect(jsonOf(plan.frames[8])).toEqual({ type: 'message_stop' });
  });

  it('delays only the content_block_delta frames', async () => {
    const plan = await engine.buildStreamPlan(
      config({ chunkChars: 16, tokensPerSecond: 40 }),
      ctx({ body: askBody({ stream: true }) })
    );
    expect(plan.frames.map((f) => f.delayMs)).toEqual([0, 0, 0, 100, 0, 0, 0]);
  });
});
