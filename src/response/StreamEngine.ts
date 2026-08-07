import { v4 as uuidv4 } from 'uuid';
import { LlmGeneratorConfig, StreamChunk, StreamConfig } from '../types/core.js';
import { TemplateEngine } from './TemplateEngine.js';

export type StreamMode = 'sse' | 'ndjson' | 'chunked';
/** `json` is the non-streaming shape a generator returns when the request's `stream` flag is falsy. */
export type StreamPlanMode = StreamMode | 'json';

export interface StreamContext {
  params: Record<string, string>;
  query: Record<string, string | string[] | undefined>;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
  path: string;
  method: string;
}

export interface StreamFrame {
  payload: string;
  /** Delay applied BEFORE this frame is written. */
  delayMs: number;
}

export interface StreamPlan {
  mode: StreamPlanMode;
  headers: Record<string, string>;
  frames: StreamFrame[];
}

export const DEFAULT_INTERVAL_MS = 50;
export const DEFAULT_CHUNK_CHARS = 16;
export const DEFAULT_TOKENS_PER_SECOND = 40;
export const CHARS_PER_TOKEN = 4;
/** Planned generator duration ceiling; per-frame delays scale down proportionally past it. */
export const MAX_PLANNED_DURATION_MS = 5 * 60_000;
/** Mirrors the schema cap on `chunks`; generator segments widen so synthesis respects it too. */
export const MAX_STREAM_FRAMES = 10_000;
export const SSE_DONE_FRAME = 'data: [DONE]\n\n';

export const STREAM_HEADERS: Record<StreamPlanMode, Record<string, string>> = {
  sse: {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  },
  ndjson: { 'Content-Type': 'application/x-ndjson; charset=utf-8' },
  chunked: { 'Content-Type': 'text/plain; charset=utf-8' },
  json: { 'Content-Type': 'application/json' },
};

/**
 * SSE frame: optional `event:`/`id:` fields, one `data:` line per line of the
 * payload (a raw newline inside `data` would otherwise terminate the frame),
 * then the blank line that dispatches it.
 */
export function encodeSseFrame(chunk: StreamChunk): string {
  let frame = '';
  if (chunk.event) {
    frame += `event: ${chunk.event}\n`;
  }
  if (chunk.id) {
    frame += `id: ${chunk.id}\n`;
  }
  for (const line of chunk.data.split('\n')) {
    frame += `data: ${line}\n`;
  }
  return `${frame}\n`;
}

export function encodeFrame(mode: StreamMode, chunk: StreamChunk): string {
  switch (mode) {
    case 'sse':
      return encodeSseFrame(chunk);
    case 'ndjson':
      return `${chunk.data}\n`;
    case 'chunked':
      return chunk.data;
  }
}

export function estimateTokens(chars: number): number {
  return Math.ceil(chars / CHARS_PER_TOKEN);
}

/** Consecutive fixed-size slices; concatenating the result reproduces `text` exactly. */
export function splitIntoSegments(text: string, chunkChars: number): string[] {
  if (text.length === 0) {
    return [];
  }
  const size = Math.max(1, Math.floor(chunkChars));
  const segments: string[] = [];
  for (let i = 0; i < text.length; i += size) {
    segments.push(text.slice(i, i + size));
  }
  return segments;
}

function textOfBlock(block: unknown): string {
  if (typeof block === 'string') {
    return block;
  }
  if (block && typeof block === 'object') {
    const candidate = block as { type?: unknown; text?: unknown };
    if (candidate.type === 'text' && typeof candidate.text === 'string') {
      return candidate.text;
    }
  }
  return '';
}

/**
 * Text of the last `role: "user"` message. Handles OpenAI string content and
 * Anthropic (or OpenAI multi-part) content blocks; '' when there is none.
 */
export function extractLastUserMessage(body: unknown): string {
  const messages = isRecord(body) ? body.messages : undefined;
  if (!Array.isArray(messages)) {
    return '';
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (!isRecord(message) || message.role !== 'user') {
      continue;
    }
    const content = message.content;
    if (typeof content === 'string') {
      return content;
    }
    if (Array.isArray(content)) {
      return content.map(textOfBlock).join('');
    }
    return '';
  }
  return '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeQuery(query: Record<string, string | string[] | undefined>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) {
      result[key] = Array.isArray(value) ? value[0] : value;
    }
  }
  return result;
}

function normalizeHeaders(
  headers: Record<string, string | string[] | undefined>
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined) {
      result[key.toLowerCase()] = Array.isArray(value) ? value[0] : value;
    }
  }
  return result;
}

function buildTemplateContext(ctx: StreamContext): Record<string, unknown> {
  return {
    params: ctx.params,
    query: normalizeQuery(ctx.query),
    headers: normalizeHeaders(ctx.headers),
    body: ctx.body,
    method: ctx.method,
    path: ctx.path,
    request: { path: ctx.path, method: ctx.method },
  };
}

function sseFrame(payload: unknown, delayMs: number): StreamFrame {
  return { payload: encodeSseFrame({ data: JSON.stringify(payload) }), delayMs };
}

function namedSseFrame(event: string, payload: unknown, delayMs: number): StreamFrame {
  return { payload: encodeSseFrame({ event, data: JSON.stringify(payload) }), delayMs };
}

/**
 * Segment the reply so `overheadFrames + segments.length <= MAX_STREAM_FRAMES`.
 * Widening the slice (rather than dropping segments) keeps concatenation exact.
 */
function segmentReply(reply: string, chunkChars: number, overheadFrames: number): string[] {
  const maxSegments = Math.max(1, MAX_STREAM_FRAMES - overheadFrames);
  const size =
    reply.length > chunkChars * maxSegments ? Math.ceil(reply.length / maxSegments) : chunkChars;
  return splitIntoSegments(reply, size);
}

/** Scale every delay down proportionally when the planned total exceeds the cap. */
function clampPlannedDuration(frames: StreamFrame[]): StreamFrame[] {
  const total = frames.reduce((sum, frame) => sum + frame.delayMs, 0);
  if (total <= MAX_PLANNED_DURATION_MS || total === 0) {
    return frames;
  }
  const factor = MAX_PLANNED_DURATION_MS / total;
  return frames.map((frame) => ({ ...frame, delayMs: Math.floor(frame.delayMs * factor) }));
}

interface GeneratorInputs {
  reply: string;
  model: string;
  segments: string[];
  perSegmentDelayMs: number;
  promptTokens: number;
  completionTokens: number;
  includeUsage: boolean;
}

export class StreamEngine {
  private templateEngine: TemplateEngine;

  constructor(templateEngine: TemplateEngine = new TemplateEngine()) {
    this.templateEngine = templateEngine;
  }

  async buildStreamPlan(config: StreamConfig, ctx: StreamContext): Promise<StreamPlan> {
    if (config.generator) {
      return this.buildGeneratorPlan(config.generator, ctx);
    }
    return this.buildChunkPlan(config, ctx);
  }

  private async buildChunkPlan(config: StreamConfig, ctx: StreamContext): Promise<StreamPlan> {
    const mode = config.mode;
    const interval = config.intervalMs ?? DEFAULT_INTERVAL_MS;
    const templateContext = buildTemplateContext(ctx);

    const frames: StreamFrame[] = [];
    for (const chunk of config.chunks ?? []) {
      const data = await this.templateEngine.render(chunk.data, templateContext);
      frames.push({
        payload: encodeFrame(mode, { ...chunk, data }),
        delayMs: chunk.delayMs ?? interval,
      });
    }

    if (config.endWithDone && mode === 'sse') {
      frames.push({ payload: SSE_DONE_FRAME, delayMs: 0 });
    }

    return { mode, headers: { ...STREAM_HEADERS[mode] }, frames };
  }

  private async buildGeneratorPlan(
    generator: LlmGeneratorConfig,
    ctx: StreamContext
  ): Promise<StreamPlan> {
    const requestBody = isRecord(ctx.body) ? ctx.body : {};
    const templateContext = {
      ...buildTemplateContext(ctx),
      lastUserMessage: extractLastUserMessage(ctx.body),
    };
    const reply = await this.templateEngine.render(generator.reply, templateContext);

    const model =
      typeof requestBody.model === 'string' && requestBody.model
        ? requestBody.model
        : (generator.model ?? 'mock-model');

    const promptTokens = estimateTokens(JSON.stringify(requestBody.messages ?? []).length);
    const completionTokens = estimateTokens(reply.length);

    if (!requestBody.stream) {
      const body =
        generator.protocol === 'openai-chat'
          ? openAiCompletion(model, reply, promptTokens, completionTokens)
          : anthropicMessage(model, reply, promptTokens, completionTokens);
      return {
        mode: 'json',
        headers: { ...STREAM_HEADERS.json },
        frames: [{ payload: JSON.stringify(body), delayMs: 0 }],
      };
    }

    const chunkChars = generator.chunkChars ?? DEFAULT_CHUNK_CHARS;
    const tokensPerSecond = generator.tokensPerSecond ?? DEFAULT_TOKENS_PER_SECOND;
    const perSegmentDelayMs = (chunkChars / CHARS_PER_TOKEN / tokensPerSecond) * 1000;
    const streamOptions = isRecord(requestBody.stream_options) ? requestBody.stream_options : {};

    const openAi = generator.protocol === 'openai-chat';
    const inputs: GeneratorInputs = {
      reply,
      model,
      // overhead = non-delta frames the protocol always emits around the deltas
      segments: segmentReply(reply, chunkChars, openAi ? 4 : 6),
      perSegmentDelayMs,
      promptTokens,
      completionTokens,
      includeUsage: streamOptions.include_usage === true,
    };

    const frames = openAi ? openAiStreamFrames(inputs) : anthropicStreamFrames(inputs);
    return {
      mode: 'sse',
      headers: { ...STREAM_HEADERS.sse },
      frames: clampPlannedDuration(frames),
    };
  }
}

function openAiCompletion(
  model: string,
  reply: string,
  promptTokens: number,
  completionTokens: number
): Record<string, unknown> {
  return {
    id: openAiId(),
    object: 'chat.completion',
    created: unixNow(),
    model,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: reply },
        finish_reason: 'stop',
      },
    ],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
  };
}

function anthropicMessage(
  model: string,
  reply: string,
  promptTokens: number,
  completionTokens: number
): Record<string, unknown> {
  return {
    id: anthropicId(),
    type: 'message',
    role: 'assistant',
    model,
    content: [{ type: 'text', text: reply }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: promptTokens, output_tokens: completionTokens },
  };
}

function openAiStreamFrames(inputs: GeneratorInputs): StreamFrame[] {
  const base = {
    id: openAiId(),
    object: 'chat.completion.chunk',
    created: unixNow(),
    model: inputs.model,
  };

  const frames: StreamFrame[] = [
    sseFrame(
      {
        ...base,
        choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }],
      },
      0
    ),
  ];

  for (const segment of inputs.segments) {
    frames.push(
      sseFrame(
        { ...base, choices: [{ index: 0, delta: { content: segment }, finish_reason: null }] },
        inputs.perSegmentDelayMs
      )
    );
  }

  frames.push(
    sseFrame({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }, 0)
  );

  if (inputs.includeUsage) {
    frames.push(
      sseFrame(
        {
          ...base,
          choices: [],
          usage: {
            prompt_tokens: inputs.promptTokens,
            completion_tokens: inputs.completionTokens,
            total_tokens: inputs.promptTokens + inputs.completionTokens,
          },
        },
        0
      )
    );
  }

  frames.push({ payload: SSE_DONE_FRAME, delayMs: 0 });
  return frames;
}

function anthropicStreamFrames(inputs: GeneratorInputs): StreamFrame[] {
  const id = anthropicId();

  const frames: StreamFrame[] = [
    namedSseFrame(
      'message_start',
      {
        type: 'message_start',
        message: {
          id,
          type: 'message',
          role: 'assistant',
          model: inputs.model,
          content: [],
          stop_reason: null,
          usage: { input_tokens: inputs.promptTokens, output_tokens: 1 },
        },
      },
      0
    ),
    namedSseFrame(
      'content_block_start',
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      0
    ),
    namedSseFrame('ping', { type: 'ping' }, 0),
  ];

  for (const segment of inputs.segments) {
    frames.push(
      namedSseFrame(
        'content_block_delta',
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: segment },
        },
        inputs.perSegmentDelayMs
      )
    );
  }

  frames.push(
    namedSseFrame('content_block_stop', { type: 'content_block_stop', index: 0 }, 0),
    namedSseFrame(
      'message_delta',
      {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { output_tokens: inputs.completionTokens },
      },
      0
    ),
    namedSseFrame('message_stop', { type: 'message_stop' }, 0)
  );

  return frames;
}

function openAiId(): string {
  return `chatcmpl-${uuidv4().replace(/-/g, '')}`;
}

function anthropicId(): string {
  return `msg_${uuidv4().replace(/-/g, '')}`;
}

function unixNow(): number {
  return Math.floor(Date.now() / 1000);
}
