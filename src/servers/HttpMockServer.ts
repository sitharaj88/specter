import { readFile } from 'node:fs/promises';
import { isAbsolute, resolve as resolvePath } from 'node:path';
import Fastify, { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import selfsigned from 'selfsigned';
import {
  ChaosConfig,
  MockServerConfig,
  RouteConfig,
  ServerRuntimeState,
  IMockServer,
  RequestLogEntry,
  EventHandler,
  ServerEvent,
  RequestValidator,
  ContractViolation,
} from '../types/core.js';
import { RequestMatcher, RequestInfo } from '../matching/RequestMatcher.js';
import { ResponseGenerator, ResponseContext, GeneratedResponse } from '../response/ResponseGenerator.js';
import { StreamEngine, StreamPlan } from '../response/StreamEngine.js';
import { StatefulStore, executeStateful } from '../core/StatefulStore.js';
import { responseStateManager } from '../state/ResponseStateManager.js';
import {
  ADMIN_REQUEST_BUFFER_LIMIT,
  AdminApiHost,
  AdminLogEntry,
  handleAdminRequest,
  isAdminPath,
} from './AdminApi.js';

export const CHAOS_DEFAULT_FAILURE_STATUS = 503;

/** Self-signed certificate parameters — in-memory only, never written to disk. */
export const SELF_SIGNED_KEY_SIZE = 2048;
export const SELF_SIGNED_DAYS = 365;

export interface HttpMockServerOptions {
  /** Root that relative TLS paths resolve against. Defaults to process.cwd(). */
  configRoot?: string;
}

export interface TlsMaterial {
  key: string;
  cert: string;
}

/**
 * Generate an in-memory self-signed localhost certificate (CN=localhost, SANs
 * for localhost / 127.0.0.1 / 0.0.0.0). Pure-JS via `selfsigned`, so no openssl
 * dependency and nothing ever touches the filesystem.
 */
export function generateSelfSignedTls(): TlsMaterial {
  const pems = selfsigned.generate([{ name: 'commonName', value: 'localhost' }], {
    days: SELF_SIGNED_DAYS,
    keySize: SELF_SIGNED_KEY_SIZE,
    algorithm: 'sha256',
    extensions: [
      { name: 'basicConstraints', cA: false },
      {
        name: 'subjectAltName',
        altNames: [
          { type: 2, value: 'localhost' }, // DNS
          { type: 7, ip: '127.0.0.1' }, // IP
          { type: 7, ip: '0.0.0.0' },
        ],
      },
    ],
  });
  return { key: pems.private, cert: pems.cert };
}

// Hard ceiling on a single live stream. The plan's own delays are capped at 5
// minutes, but a stalled client (backpressure never draining) can stretch the
// wall-clock duration arbitrarily — this bounds the open socket/timer.
export const MAX_STREAM_DURATION_MS = 10 * 60_000;

// Upper bound on injected chaos latency. The delay is awaited inside the request
// handler before any reply is sent, so an unbounded value from an untrusted
// config would hold sockets/timers open indefinitely (setTimeout accepts up to
// ~2^31 ms ≈ 24 days). 60s is far beyond any realistic latency simulation.
export const CHAOS_MAX_DELAY_MS = 60_000;

export interface ChaosDecision {
  delayMs: number;
  failure: { statusCode: number; body: { error: string; chaos: true } } | null;
}

/**
 * Decide the chaos outcome for one request. Pure and seedable: `random` is
 * drawn at most twice — first for the delay (only when a delay bound is set),
 * then for the failure roll (only when failureRate > 0). Disabled or absent
 * config always yields { delayMs: 0, failure: null } without consuming random.
 */
export function decideChaos(
  chaos: ChaosConfig | undefined,
  random: () => number = Math.random
): ChaosDecision {
  if (!chaos?.enabled) {
    return { delayMs: 0, failure: null };
  }

  let delayMs = 0;
  if (chaos.minDelayMs !== undefined || chaos.maxDelayMs !== undefined) {
    const lo = Math.min(CHAOS_MAX_DELAY_MS, Math.max(0, chaos.minDelayMs ?? 0));
    const hi = Math.min(CHAOS_MAX_DELAY_MS, Math.max(lo, chaos.maxDelayMs ?? lo)); // inverted bounds clamp to lo
    delayMs = Math.round(lo + random() * (hi - lo));
  }

  const rate = Math.min(1, Math.max(0, chaos.failureRate ?? 0));
  // random() ∈ [0, 1), so rate 1 always fails and rate 0 never rolls
  const failed = rate > 0 && random() < rate;

  return {
    delayMs,
    failure: failed
      ? {
          statusCode: chaos.failureStatus ?? CHAOS_DEFAULT_FAILURE_STATUS,
          body: { error: 'Simulated failure (Mocklify chaos)', chaos: true },
        }
      : null,
  };
}

export class HttpMockServer implements IMockServer {
  private server: FastifyInstance | null = null;
  private _config: MockServerConfig;
  private _state: ServerRuntimeState;
  private requestMatcher: RequestMatcher;
  private responseGenerator: ResponseGenerator;
  private streamEngine: StreamEngine;
  private statefulStore: StatefulStore = new StatefulStore();
  // Cancel hooks for streams still writing; stop() drains them so close() cannot hang.
  private openStreams: Set<() => void> = new Set();
  private eventHandlers: Set<EventHandler> = new Set();
  // Contract validator is injected (undefined ⇒ validation skipped entirely).
  // Kept as a constructor arg so every existing `new HttpMockServer(config)`
  // call remains byte-identical in behavior.
  private validator?: RequestValidator;
  private configRoot: string;

  // --- Admin & Verification API runtime state (all cleared on start()) ---
  // Newest-last ring buffer of the last ADMIN_REQUEST_BUFFER_LIMIT requests.
  // Purely additive: `request:received` emission is untouched.
  private requestBuffer: AdminLogEntry[] = [];
  private routeHits: Map<string, number> = new Map();
  // Runtime-only enabled overrides (never persisted); matching consults these.
  private routeOverrides: Map<string, boolean> = new Map();
  private chaosOverride: ChaosConfig | undefined;
  private adminHost: AdminApiHost;

  // Generated TLS material is cached per instance so a restart inside the same
  // process keeps serving the same certificate the client already trusted.
  private tlsCache: TlsMaterial | undefined;
  private _selfSigned = false;

  constructor(config: MockServerConfig, validator?: RequestValidator, opts?: HttpMockServerOptions) {
    this._config = config;
    this.validator = validator;
    this.configRoot = opts?.configRoot ?? process.cwd();
    this._state = {
      id: config.id,
      status: 'stopped',
      port: config.port,
      requestCount: 0,
    };
    this.requestMatcher = new RequestMatcher();
    this.responseGenerator = new ResponseGenerator();
    this.streamEngine = new StreamEngine();
    this.adminHost = this.createAdminHost();
  }

  get id(): string {
    return this._config.id;
  }

  get config(): MockServerConfig {
    return this._config;
  }

  get state(): ServerRuntimeState {
    return this._state;
  }

  /** True once start() generated a self-signed certificate for this instance. */
  get usesSelfSignedCert(): boolean {
    return this._selfSigned;
  }

  /** The Admin API is on unless a server explicitly opts out. */
  private get adminApiEnabled(): boolean {
    return this._config.settings?.adminApi?.enabled !== false;
  }

  /**
   * Narrow view of this server handed to the (pure) admin router. Getters so
   * the router always sees live config/state without HttpMockServer having to
   * expose its internals publicly.
   */
  private createAdminHost(): AdminApiHost {
    // Arrow accessors, not a `this` alias: the router always reads live values.
    const config = (): MockServerConfig => this._config;
    const state = (): ServerRuntimeState => this._state;
    const buffer = (): AdminLogEntry[] => this.requestBuffer;
    return {
      get id() {
        return config().id;
      },
      get name() {
        return config().name;
      },
      get port() {
        return config().port;
      },
      get tls() {
        return config().tls?.enabled === true;
      },
      get startedAt() {
        return state().startedAt;
      },
      get requestCount() {
        return state().requestCount;
      },
      get routes() {
        return config().routes;
      },
      get requests() {
        return buffer();
      },
      clearRequests: () => {
        const cleared = this.requestBuffer.length;
        this.requestBuffer = [];
        return cleared;
      },
      hits: (routeId) => this.routeHits.get(routeId) ?? 0,
      routeOverride: (routeId) => this.routeOverrides.get(routeId),
      setRouteOverride: (routeId, enabled) => {
        this.routeOverrides.set(routeId, enabled);
      },
      resetStateful: () => this.statefulStore.clear(),
      resetSequences: () => responseStateManager.resetServer(this.id),
      resetHits: () => this.routeHits.clear(),
      setChaosOverride: (chaos) => {
        this.chaosOverride = chaos;
      },
    };
  }

  /**
   * Subscribe to server events
   */
  onEvent(handler: EventHandler): () => void {
    this.eventHandlers.add(handler);
    return () => this.eventHandlers.delete(handler);
  }

  private emit(event: ServerEvent): void {
    for (const handler of this.eventHandlers) {
      try {
        handler(event);
      } catch (error) {
        console.error('Error in event handler:', error);
      }
    }
  }

  /**
   * Start the mock server
   */
  async start(): Promise<void> {
    if (this.server) {
      throw new Error('Server is already running');
    }

    this._state.status = 'starting';

    // Stateful collections live for one server run
    this.statefulStore.clear();

    // Admin API runtime state is per-run: buffer, hit counters, and both
    // runtime-only overrides never survive a restart.
    this.requestBuffer = [];
    this.routeHits.clear();
    this.routeOverrides.clear();
    this.chaosOverride = undefined;

    try {
      const tls = await this.resolveTls();

      this.server = tls
        ? (Fastify({ logger: false, https: tls }) as unknown as FastifyInstance)
        : Fastify({ logger: false });

      // Configure CORS if enabled
      if (this._config.settings?.cors?.enabled) {
        await this.configureCors();
      }

      // Register catch-all route
      this.server.all('*', this.handleRequest.bind(this));

      // Start listening
      await this.server.listen({
        port: this._config.port,
        host: '0.0.0.0',
      });

      this._state.status = 'running';
      this._state.startedAt = new Date();
      this._state.error = undefined;

      this.emit({ type: 'server:started', serverId: this.id, port: this._config.port });
    } catch (error) {
      this._state.status = 'error';
      this._state.error = error instanceof Error ? error.message : 'Unknown error';
      this.server = null;

      this.emit({ type: 'server:error', serverId: this.id, error: this._state.error });
      throw error;
    }
  }

  /**
   * Stop the mock server
   */
  async stop(): Promise<void> {
    if (!this.server) {
      return;
    }

    this._state.status = 'stopping';

    // End live streams first — close() would otherwise wait on their sockets.
    for (const cancel of [...this.openStreams]) {
      cancel();
    }

    try {
      await this.server.close();
      this.server = null;
      this._state.status = 'stopped';
      this._state.startedAt = undefined;

      this.emit({ type: 'server:stopped', serverId: this.id });
    } catch (error) {
      this._state.status = 'error';
      this._state.error = error instanceof Error ? error.message : 'Unknown error';

      this.emit({ type: 'server:error', serverId: this.id, error: this._state.error });
      throw error;
    }
  }

  /**
   * Update server configuration
   */
  async updateConfig(config: MockServerConfig): Promise<void> {
    const wasRunning = this._state.status === 'running';
    const portChanged = config.port !== this._config.port;

    this._config = config;
    this._state.port = config.port;

    // Route ids may have changed underneath us — runtime-only enable/disable
    // overrides do not survive a config edit.
    this.routeOverrides.clear();

    // Restart if port changed and server was running
    if (wasRunning && portChanged) {
      await this.stop();
      await this.start();
    }

    this.emit({ type: 'config:changed', serverId: this.id });
  }

  /**
   * Clear stateful collections (re-seeds lazily on next access)
   */
  resetState(): void {
    this.statefulStore.clear();
  }

  /** Resolve a (possibly configRoot-relative) TLS path to an absolute one. */
  private resolveTlsPath(value: string): string {
    return isAbsolute(value) ? value : resolvePath(this.configRoot, value);
  }

  /**
   * TLS material for this run, or undefined when the server is plain HTTP.
   * Both paths ⇒ bring-your-own PEM; neither ⇒ a self-signed pair generated
   * once and cached on the instance. Any failure throws so start()'s existing
   * catch reports it through `server:error`.
   */
  private async resolveTls(): Promise<TlsMaterial | undefined> {
    const tls = this._config.tls;
    if (!tls?.enabled) {
      this._selfSigned = false;
      return undefined;
    }

    const { certPath, keyPath } = tls;
    if ((certPath && !keyPath) || (!certPath && keyPath)) {
      throw new Error('TLS requires both certPath and keyPath, or neither');
    }

    if (certPath && keyPath) {
      this._selfSigned = false;
      const cert = await this.readPem(certPath, 'certificate');
      const key = await this.readPem(keyPath, 'private key');
      return { key, cert };
    }

    if (!this.tlsCache) {
      this.tlsCache = generateSelfSignedTls();
    }
    this._selfSigned = true;
    return this.tlsCache;
  }

  private async readPem(configuredPath: string, label: string): Promise<string> {
    const abs = this.resolveTlsPath(configuredPath);
    let content: string;
    try {
      content = await readFile(abs, 'utf-8');
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`TLS ${label} could not be read: ${abs}: ${reason}`);
    }
    if (!content.includes('-----BEGIN')) {
      throw new Error(`TLS ${label} could not be read: ${abs}: not a PEM file`);
    }
    return content;
  }

  /**
   * Configure CORS headers
   */
  private async configureCors(): Promise<void> {
    if (!this.server) return;

    const corsConfig = this._config.settings?.cors;
    if (!corsConfig?.enabled) return;

    this.server.addHook('onRequest', async (request, reply) => {
      const origin = request.headers.origin;

      // Check allowed origins
      if (corsConfig.origins && corsConfig.origins.length > 0) {
        if (origin && corsConfig.origins.includes(origin)) {
          reply.header('Access-Control-Allow-Origin', origin);
        }
      } else {
        reply.header('Access-Control-Allow-Origin', '*');
      }

      // Set other CORS headers
      const methods = corsConfig.methods?.join(', ') || 'GET, POST, PUT, DELETE, PATCH, OPTIONS';
      reply.header('Access-Control-Allow-Methods', methods);

      const headers = corsConfig.headers?.join(', ') || 'Content-Type, Authorization';
      reply.header('Access-Control-Allow-Headers', headers);

      // Handle preflight
      if (request.method === 'OPTIONS') {
        reply.status(204).send();
      }
    });
  }

  /**
   * Handle incoming requests
   */
  private async handleRequest(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const startTime = Date.now();
    const path = request.url.split('?')[0];

    // The Admin API is consulted BEFORE anything else: admin traffic is never
    // matched, counted, buffered, logged, delayed, or failed by chaos. With
    // `adminApi: { enabled: false }` this branch is skipped entirely and
    // /__mocklify/* falls through to the normal (mock-404) flow.
    if (this.adminApiEnabled && isAdminPath(path)) {
      const result = handleAdminRequest(this.adminHost, {
        method: request.method,
        path,
        query: request.query as Record<string, string | string[] | undefined>,
        body: request.body,
      });
      reply.status(result.statusCode);
      reply.header('Content-Type', 'application/json; charset=utf-8');
      reply.send(result.body);
      return;
    }

    this._state.requestCount++;

    // Build request info
    const requestInfo: RequestInfo = {
      method: request.method,
      path,
      headers: request.headers as Record<string, string | string[] | undefined>,
      query: request.query as Record<string, string | string[] | undefined>,
      body: request.body,
    };

    // Match FIRST so a matched route's own chaos override can win. This reorders
    // matching ahead of chaos vs. the original server-wide flow, but the
    // observable result is identical when no route defines `chaos`:
    //   effective chaos = matchedRoute?.chaos ?? server.chaos
    // A route override fully REPLACES server chaos for that route, so a route
    // carrying `{ enabled: false }` is EXEMPT from chaos even while server chaos
    // is on (decideChaos no-ops on !enabled). Unmatched (404) requests use
    // server.chaos. Matching is pure and side-effect free, so running it before
    // the chaos short-circuit is safe. decideChaos stays pure/seedable/unchanged.
    const matchResult = this.requestMatcher.match(requestInfo, this.effectiveRoutes());
    // Runtime chaos (PUT /__mocklify/chaos) stands in for the server-level
    // config; a route's own override still wins, as before.
    const effectiveChaos =
      matchResult.route?.chaos ?? this.chaosOverride ?? this._config.chaos;

    // Chaos simulation: optional extra latency, then a possible short-circuit
    // failure before any response generation. No-op unless chaos.enabled.
    const chaos = decideChaos(effectiveChaos);
    if (chaos.delayMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, chaos.delayMs));
    }
    if (chaos.failure) {
      const chaosHeaders = { 'Content-Type': 'application/json' };
      reply.status(chaos.failure.statusCode);
      reply.header('Content-Type', 'application/json');
      reply.send(chaos.failure.body);

      const chaosEntry: Omit<RequestLogEntry, 'id'> = {
        serverId: this.id,
        timestamp: new Date(),
        request: {
          method: requestInfo.method,
          path: requestInfo.path,
          url: request.url,
          headers: requestInfo.headers,
          query: requestInfo.query,
          body: this.shouldLogBody() ? requestInfo.body : undefined,
        },
        response: {
          statusCode: chaos.failure.statusCode,
          headers: chaosHeaders,
          body: chaos.failure.body,
          duration: Date.now() - startTime,
        },
        matched: false,
      };
      this.recordRequest(chaosEntry);
      return;
    }

    let logEntry: Omit<RequestLogEntry, 'id'>;

    if (matchResult.matched && matchResult.route) {
      // Per-route hit counter for GET /__mocklify/routes. Counted once a route
      // wins the match, whatever the response turns out to be.
      const routeId = matchResult.route.id;
      this.routeHits.set(routeId, (this.routeHits.get(routeId) ?? 0) + 1);

      // Contract validation runs on the matched route BEFORE response generation.
      // `this.validator` is injected only when contract mode !== 'off', so its
      // mere presence gates all overhead. `enforce` short-circuits with a 400;
      // `warn` serves normally and only records violations on the log entry.
      let validation: RequestLogEntry['validation'];
      if (this.validator) {
        const result = this.validator.validate(
          {
            method: requestInfo.method,
            path: requestInfo.path,
            params: matchResult.params,
            query: requestInfo.query,
            headers: requestInfo.headers,
            body: requestInfo.body,
          },
          matchResult.route
        );
        const mode: 'warn' | 'enforce' =
          this._config.contract?.mode === 'enforce' ? 'enforce' : 'warn';
        const violations: ContractViolation[] = result.ok ? [] : result.violations;
        validation = { mode, ok: result.ok, violations };

        if (!result.ok && mode === 'enforce') {
          const enforceBody = { error: 'Contract violation', mode, violations };
          reply.status(400);
          reply.header('Content-Type', 'application/json');
          reply.send(enforceBody);

          logEntry = {
            serverId: this.id,
            routeId: matchResult.route.id,
            timestamp: new Date(),
            request: {
              method: requestInfo.method,
              path: requestInfo.path,
              url: request.url,
              headers: requestInfo.headers,
              query: requestInfo.query,
              body: this.shouldLogBody() ? requestInfo.body : undefined,
            },
            response: {
              statusCode: 400,
              headers: { 'Content-Type': 'application/json' },
              body: enforceBody,
              duration: Date.now() - startTime,
            },
            matched: true,
            validation,
          };
          this.recordRequest(logEntry);
          return;
        }
      }

      // Generate response
      const context: ResponseContext = {
        params: matchResult.params,
        query: requestInfo.query,
        headers: requestInfo.headers,
        body: requestInfo.body,
        path: requestInfo.path,
        method: requestInfo.method,
        serverId: this.id,
      };

      // Streaming wins over the stateful/generate path: only the top-level
      // response.type decides, and a stream response is served raw.
      const streamConfig =
        matchResult.route.response.type === 'stream' ? matchResult.route.response.stream : undefined;
      if (streamConfig) {
        let plan: StreamPlan;
        try {
          if (matchResult.route.delay) {
            await this.responseGenerator.applyDelay(matchResult.route.delay);
          }
          plan = await this.streamEngine.buildStreamPlan(streamConfig, context);
        } catch (error) {
          const entry = this.sendGenerationError(
            reply,
            request,
            requestInfo,
            matchResult.route.id,
            startTime,
            validation,
            error
          );
          this.recordRequest(entry);
          return;
        }

        // serveStream emits its own single log entry once the stream ends.
        await this.serveStream(
          request,
          reply,
          matchResult.route,
          plan,
          requestInfo,
          startTime,
          validation
        );
        return;
      }

      try {
        const response =
          (await this.generateStatefulResponse(matchResult.route, context)) ??
          (await this.responseGenerator.generate(matchResult.route, context));

        // Apply default headers
        const allHeaders = {
          ...this._config.settings?.defaultHeaders,
          ...response.headers,
        };

        // Send response
        reply.status(response.statusCode);
        for (const [key, value] of Object.entries(allHeaders)) {
          reply.header(key, value);
        }

        if (response.body !== null && response.body !== undefined) {
          reply.send(response.body);
        } else {
          reply.send();
        }

        // Log entry
        logEntry = {
          serverId: this.id,
          routeId: matchResult.route.id,
          timestamp: new Date(),
          request: {
            method: requestInfo.method,
            path: requestInfo.path,
            url: request.url,
            headers: requestInfo.headers,
            query: requestInfo.query,
            body: this.shouldLogBody() ? requestInfo.body : undefined,
          },
          response: {
            statusCode: response.statusCode,
            headers: allHeaders,
            body: this.shouldLogBody() ? response.body : undefined,
            duration: Date.now() - startTime,
          },
          matched: true,
          validation,
        };
      } catch (error) {
        // Error generating response
        logEntry = this.sendGenerationError(
          reply,
          request,
          requestInfo,
          matchResult.route.id,
          startTime,
          validation,
          error
        );
      }
    } else {
      // No matching route found
      const notFoundResponse = this.responseGenerator.generateNotFound(
        requestInfo.path,
        requestInfo.method
      );

      reply.status(notFoundResponse.statusCode);
      for (const [key, value] of Object.entries(notFoundResponse.headers)) {
        reply.header(key, value);
      }
      reply.send(notFoundResponse.body);

      logEntry = {
        serverId: this.id,
        timestamp: new Date(),
        request: {
          method: requestInfo.method,
          path: requestInfo.path,
          url: request.url,
          headers: requestInfo.headers,
          query: requestInfo.query,
          body: this.shouldLogBody() ? requestInfo.body : undefined,
        },
        response: {
          statusCode: notFoundResponse.statusCode,
          headers: notFoundResponse.headers,
          body: notFoundResponse.body,
          duration: Date.now() - startTime,
        },
        matched: false,
      };
    }

    // Emit request event
    this.recordRequest(logEntry);
  }

  /**
   * The single place a finished request is published: appended to the admin
   * ring buffer (newest last, capped) and emitted as `request:received` exactly
   * as before. Every terminal path — matched, 404, chaos, contract-enforce,
   * stream — goes through here, so the buffer and the logs never diverge.
   */
  private recordRequest(entry: Omit<RequestLogEntry, 'id'>): void {
    this.requestBuffer.push(entry);
    if (this.requestBuffer.length > ADMIN_REQUEST_BUFFER_LIMIT) {
      this.requestBuffer.splice(0, this.requestBuffer.length - ADMIN_REQUEST_BUFFER_LIMIT);
    }
    this.emit({ type: 'request:received', serverId: this.id, entry: entry as RequestLogEntry });
  }

  /**
   * Routes as matching should see them: a runtime override from
   * `PATCH /__mocklify/routes/:id` replaces the configured `enabled` flag.
   * Returns the config array untouched when no override is active, so the
   * common path allocates nothing.
   */
  private effectiveRoutes(): RouteConfig[] {
    if (this.routeOverrides.size === 0) {
      return this._config.routes;
    }
    return this._config.routes.map((route) => {
      const override = this.routeOverrides.get(route.id);
      return override === undefined || override === route.enabled
        ? route
        : { ...route, enabled: override };
    });
  }

  /**
   * Send the 500 "Response Generation Error" reply and build its log entry.
   * The caller emits it (or assigns it to the shared `logEntry`).
   */
  private sendGenerationError(
    reply: FastifyReply,
    request: FastifyRequest,
    requestInfo: RequestInfo,
    routeId: string,
    startTime: number,
    validation: RequestLogEntry['validation'],
    error: unknown
  ): Omit<RequestLogEntry, 'id'> {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    reply.status(500).send({
      error: 'Response Generation Error',
      message: errorMessage,
    });

    return {
      serverId: this.id,
      routeId,
      timestamp: new Date(),
      request: {
        method: requestInfo.method,
        path: requestInfo.path,
        url: request.url,
        headers: requestInfo.headers,
        query: requestInfo.query,
        body: this.shouldLogBody() ? requestInfo.body : undefined,
      },
      response: {
        statusCode: 500,
        headers: { 'Content-Type': 'application/json' },
        body: { error: 'Response Generation Error', message: errorMessage },
        duration: Date.now() - startTime,
      },
      matched: true,
      validation,
    };
  }

  /**
   * Write a stream plan straight to the socket. Resolves (never rejects) once
   * the stream ends, aborts, or the client disconnects — exactly one
   * `request:received` is emitted at that point.
   */
  private serveStream(
    request: FastifyRequest,
    reply: FastifyReply,
    route: RouteConfig,
    plan: StreamPlan,
    requestInfo: RequestInfo,
    startTime: number,
    validation: RequestLogEntry['validation']
  ): Promise<void> {
    // hijack() detaches the Fastify reply, so headers set by hooks (CORS) are
    // no longer applied for us — carry them over before the plan/route headers.
    const hookHeaders: Record<string, string> = {};
    for (const [key, value] of Object.entries(reply.getHeaders())) {
      if (value !== undefined) {
        hookHeaders[key] = Array.isArray(value) ? value.join(', ') : String(value);
      }
    }
    const headers: Record<string, string> = {
      ...this._config.settings?.defaultHeaders,
      ...hookHeaders,
      ...plan.headers,
      ...route.response.headers,
    };
    const statusCode = route.response.statusCode;

    return new Promise<void>((resolve) => {
      reply.hijack();
      const raw = reply.raw;

      let timer: NodeJS.Timeout | null = null;
      let index = 0;
      let written = 0;
      let aborted = false;
      let finished = false;

      const finish = (): void => {
        if (finished) return;
        finished = true;
        if (timer) clearTimeout(timer);
        clearTimeout(hardCap);
        raw.off('close', onAbort);
        raw.off('error', onAbort);
        this.openStreams.delete(onAbort);
        try {
          raw.end();
        } catch {
          // socket already gone
        }

        const entry: Omit<RequestLogEntry, 'id'> = {
          serverId: this.id,
          routeId: route.id,
          timestamp: new Date(),
          request: {
            method: requestInfo.method,
            path: requestInfo.path,
            url: request.url,
            headers: requestInfo.headers,
            query: requestInfo.query,
            body: this.shouldLogBody() ? requestInfo.body : undefined,
          },
          response: {
            statusCode,
            headers,
            body: this.shouldLogBody()
              ? { stream: true, mode: plan.mode, frames: written, ...(aborted ? { aborted: true } : {}) }
              : undefined,
            duration: Date.now() - startTime,
          },
          matched: true,
          validation,
        };
        this.recordRequest(entry);
        resolve();
      };

      const onAbort = (): void => {
        aborted = true;
        finish();
      };

      const hardCap = setTimeout(onAbort, MAX_STREAM_DURATION_MS);
      // Client disconnect must be observed on the RESPONSE: since Node 16 the
      // request stream emits 'close' as soon as its body is parsed — i.e.
      // immediately, on every POST — which would abort the stream at once.
      raw.on('close', onAbort);
      raw.on('error', onAbort);
      this.openStreams.add(onAbort);

      const writeNext = (): void => {
        if (finished) return;
        const frame = plan.frames[index++];
        let flushed = false;
        try {
          flushed = raw.write(frame.payload);
        } catch {
          onAbort();
          return;
        }
        written++;
        if (flushed) {
          schedule();
        } else {
          raw.once('drain', schedule); // backpressure: resume only once the socket drains
        }
      };

      const schedule = (): void => {
        if (finished) return;
        if (index >= plan.frames.length) {
          finish();
          return;
        }
        timer = setTimeout(writeNext, Math.max(0, plan.frames[index].delayMs));
      };

      try {
        raw.writeHead(statusCode, headers);
      } catch {
        onAbort();
        return;
      }

      schedule();
    });
  }

  /**
   * Handle a stateful CRUD route via the in-memory store.
   * Returns null when the route has no stateful config, an active response
   * sequence should win, or no operation can be derived — the caller then
   * falls back to normal response generation (pre-existing behavior).
   */
  private async generateStatefulResponse(
    route: RouteConfig,
    context: ResponseContext
  ): Promise<GeneratedResponse | null> {
    if (!route.stateful) {
      return null;
    }

    // Response sequences (scenario overrides) take precedence over stateful data
    if (responseStateManager.hasSequence(this.id, route.id)) {
      return null;
    }

    // Models sometimes emit an idParam that matches no :param in the path
    // (e.g. the default "id" on /users/:userId). When the path ends in a
    // parameter the config doesn't reference, key the request by that
    // parameter so detail routes don't silently degrade to list responses.
    let stateful = route.stateful;
    const idKey = stateful.idParam ?? 'id';
    const lastSegment = route.path.split('/').filter(Boolean).pop();
    if (
      lastSegment?.startsWith(':') &&
      lastSegment.slice(1) !== idKey &&
      context.params[idKey] === undefined
    ) {
      stateful = { ...stateful, idParam: lastSegment.slice(1) };
    }

    const result = executeStateful(
      this.statefulStore,
      stateful,
      {
        method: context.method,
        params: context.params,
        query: context.query,
        body: context.body,
      },
      this.resolveStatefulFallbackSeed(route)
    );

    if (!result) {
      return null;
    }

    responseStateManager.recordCall(this.id, route.id);

    if (route.delay) {
      await this.responseGenerator.applyDelay(route.delay);
    }

    const headers: Record<string, string> = { ...route.response.headers };
    if (result.body !== null) {
      headers['Content-Type'] = 'application/json';
    }

    return {
      statusCode: result.statusCode,
      headers,
      body: result.body,
    };
  }

  /**
   * Seed used when a stateful collection is first touched and the matched
   * route declares no seed of its own. The generation convention keeps the
   * seed ONLY on the GET-list route, so whichever family route happens to be
   * hit first must seed from the family's configured seed (or, failing that,
   * the list route's static example) — never from its own example body, which
   * would inject a phantom item and permanently shadow the real seed.
   */
  private resolveStatefulFallbackSeed(route: RouteConfig): unknown {
    const collection = route.stateful?.collection;
    const family = this._config.routes.filter((r) => r.stateful?.collection === collection);
    const explicit = family.find((r) => r.stateful?.seed !== undefined);
    if (explicit) {
      return explicit.stateful?.seed;
    }
    const listRoute = family.find((r) => {
      const last = r.path.split('/').filter(Boolean).pop();
      const methods = Array.isArray(r.method) ? r.method : [r.method];
      return !last?.startsWith(':') && methods.includes('GET') && r.response.body?.content !== undefined;
    });
    return listRoute?.response.body?.content;
  }

  /**
   * Check if body should be logged
   */
  private shouldLogBody(): boolean {
    return this._config.settings?.logging?.includeBody !== false;
  }
}
