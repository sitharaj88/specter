import { Link } from 'react-router-dom';
import PageHeader from '../components/PageHeader';
import CodeBlock from '../components/CodeBlock';
import InfoBox from '../components/InfoBox';
import Feature from '../components/Feature';
import { Rss, ListTree, Bot, Rocket } from 'lucide-react';

export default function Streaming() {
  return (
    <div className="space-y-8">
      <PageHeader
        title="Streaming Responses"
        description="Serve Server-Sent Events, NDJSON, or raw chunked bodies with configurable timing — including a protocol-correct OpenAI / Anthropic LLM API simulator, in the extension and the headless CLI."
      />

      {/* Overview */}
      <section>
        <h2 className="text-2xl font-semibold mb-4">Overview</h2>
        <p className="theme-text-secondary mb-4">
          A route with response type <code className="text-purple-400">stream</code> writes its
          body as a sequence of timed frames instead of one buffered response. It runs through
          the same Fastify engine as every other route, so chaos, per-route delay, and request
          logging all still apply — and it works identically from the{' '}
          <Link to="/cli" className="text-purple-400 hover:underline">CLI</Link>.
        </p>
        <div className="grid sm:grid-cols-2 gap-4">
          <Feature
            icon={Rss}
            title="Three wire formats"
            description="SSE, NDJSON, or raw chunked text — pick per route with per-chunk or interval timing."
          />
          <Feature
            icon={ListTree}
            title="Handlebars per chunk"
            description="Chunk data is templated with the same context (params, query, headers, body) as dynamic routes."
          />
          <Feature
            icon={Bot}
            title="LLM API simulator"
            description="A generator mode synthesizes protocol-correct OpenAI Chat Completions and Anthropic Messages traffic."
          />
          <Feature
            icon={Rocket}
            title="One-command templates"
            description="Create Server from Template installs a ready-to-run OpenAI or Anthropic simulator."
          />
        </div>
      </section>

      {/* Config schema */}
      <section>
        <h2 className="text-2xl font-semibold mb-4">The stream config</h2>
        <p className="theme-text-secondary mb-4">
          Set a route&apos;s <code className="text-purple-400">response.type</code> to{' '}
          <code className="text-purple-400">"stream"</code> and add a{' '}
          <code className="text-purple-400">stream</code> block:
        </p>
        <CodeBlock
          title="Manual chunk list"
          language="json"
          code={`{
  "name": "Order status feed",
  "method": "GET",
  "path": "/api/orders/:id/events",
  "response": {
    "type": "stream",
    "statusCode": 200,
    "stream": {
      "mode": "sse",
      "intervalMs": 500,
      "endWithDone": true,
      "chunks": [
        { "event": "status", "data": "{ \\"state\\": \\"received\\", \\"orderId\\": \\"{{params.id}}\\" }" },
        { "event": "status", "data": "{ \\"state\\": \\"processing\\" }", "delayMs": 1200 },
        { "event": "status", "data": "{ \\"state\\": \\"shipped\\" }" }
      ]
    }
  }
}`}
        />
        <div className="theme-bg-card rounded-xl border theme-border overflow-x-auto mb-4">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b theme-border">
                <th className="text-left px-4 py-3 theme-text">Field</th>
                <th className="text-left px-4 py-3 theme-text">Type / range</th>
                <th className="text-left px-4 py-3 theme-text">Meaning</th>
              </tr>
            </thead>
            <tbody className="theme-text-secondary">
              <tr className="border-b theme-border">
                <td className="px-4 py-3 font-mono text-purple-400">mode</td>
                <td className="px-4 py-3">"sse" | "ndjson" | "chunked" (required)</td>
                <td className="px-4 py-3">Wire format — see below</td>
              </tr>
              <tr className="border-b theme-border">
                <td className="px-4 py-3 font-mono text-purple-400">chunks</td>
                <td className="px-4 py-3">array, up to 10,000</td>
                <td className="px-4 py-3">Fixed list of frames; ignored when <code>generator</code> is set</td>
              </tr>
              <tr className="border-b theme-border">
                <td className="px-4 py-3 font-mono text-purple-400">generator</td>
                <td className="px-4 py-3">object, optional</td>
                <td className="px-4 py-3">LLM synthesis config — <strong>takes precedence over</strong> <code>chunks</code></td>
              </tr>
              <tr className="border-b theme-border">
                <td className="px-4 py-3 font-mono text-purple-400">intervalMs</td>
                <td className="px-4 py-3">0–60,000 (default 50)</td>
                <td className="px-4 py-3">Gap before each chunk; a chunk&apos;s own <code>delayMs</code> overrides it</td>
              </tr>
              <tr>
                <td className="px-4 py-3 font-mono text-purple-400">endWithDone</td>
                <td className="px-4 py-3">boolean</td>
                <td className="px-4 py-3">SSE only — append a trailing <code>data: [DONE]</code> frame</td>
              </tr>
            </tbody>
          </table>
        </div>
        <InfoBox type="info" title="chunks or generator, not neither">
          The config is rejected unless it has at least one chunk or a <code>generator</code>.
          When both are present, <code>generator</code> wins and <code>chunks</code> is ignored.
        </InfoBox>
      </section>

      {/* Chunk shape */}
      <section>
        <h2 className="text-2xl font-semibold mb-4">Chunk shape</h2>
        <p className="theme-text-secondary mb-4">
          Each entry in <code className="text-purple-400">chunks</code> is:
        </p>
        <CodeBlock
          language="ts"
          code={`{
  data: string;       // payload; Handlebars-templated per request
  event?: string;      // SSE "event:" field (sse mode only)
  id?: string;          // SSE "id:" field (sse mode only)
  delayMs?: number;    // 0–60,000, pre-chunk delay; overrides intervalMs
}`}
        />
        <p className="theme-text-secondary">
          <code className="text-purple-400">data</code> is rendered through the same template
          engine as <Link to="/templates" className="text-purple-400 hover:underline">dynamic responses</Link>,
          with access to <code className="text-purple-400">params</code>,{' '}
          <code className="text-purple-400">query</code>, <code className="text-purple-400">headers</code>,{' '}
          <code className="text-purple-400">body</code>, <code className="text-purple-400">method</code>, and{' '}
          <code className="text-purple-400">path</code> — the same context object used for a{' '}
          <code className="text-purple-400">dynamic</code> route.
        </p>
      </section>

      {/* Three modes */}
      <section>
        <h2 className="text-2xl font-semibold mb-4">The three modes</h2>
        <div className="theme-bg-card rounded-xl border theme-border overflow-x-auto mb-4">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b theme-border">
                <th className="text-left px-4 py-3 theme-text">Mode</th>
                <th className="text-left px-4 py-3 theme-text">Frame encoding</th>
                <th className="text-left px-4 py-3 theme-text">Content-Type</th>
              </tr>
            </thead>
            <tbody className="theme-text-secondary">
              <tr className="border-b theme-border">
                <td className="px-4 py-3 font-medium text-purple-400">sse</td>
                <td className="px-4 py-3 font-mono text-xs">
                  optional <code>event:</code> line, optional <code>id:</code> line, one{' '}
                  <code>data:</code> line per line of <code>data</code>, then a blank line
                </td>
                <td className="px-4 py-3 font-mono text-xs">text/event-stream</td>
              </tr>
              <tr className="border-b theme-border">
                <td className="px-4 py-3 font-medium text-purple-400">ndjson</td>
                <td className="px-4 py-3 font-mono text-xs">{'<data>\\n'} per chunk</td>
                <td className="px-4 py-3 font-mono text-xs">application/x-ndjson</td>
              </tr>
              <tr>
                <td className="px-4 py-3 font-medium text-purple-400">chunked</td>
                <td className="px-4 py-3 font-mono text-xs">raw <code>{'<data>'}</code>, no framing</td>
                <td className="px-4 py-3 font-mono text-xs">text/plain</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="theme-text-secondary">
          SSE responses also get <code className="text-purple-400">Cache-Control: no-cache</code>,{' '}
          <code className="text-purple-400">Connection: keep-alive</code>, and{' '}
          <code className="text-purple-400">X-Accel-Buffering: no</code> so intermediate proxies
          don&apos;t buffer the stream. Headers merge in this order, later wins: server{' '}
          <code className="text-purple-400">defaultHeaders</code> → the mode&apos;s built-in
          headers → the route&apos;s own <code className="text-purple-400">response.headers</code> —
          so a route can override any streaming header explicitly.
        </p>
      </section>

      {/* Timing & caps */}
      <section>
        <h2 className="text-2xl font-semibold mb-4">Timing and caps</h2>
        <p className="theme-text-secondary mb-4">
          Delay for a given frame is <code className="text-purple-400">chunk.delayMs ?? stream.intervalMs ?? 50</code>.
          The stream is written straight to the socket, respecting backpressure, and every write
          happens before the next frame&apos;s delay starts.
        </p>
        <InfoBox type="warning" title="Every stream has a ceiling">
          A single frame&apos;s delay is clamped to <strong>60 seconds</strong>, a route may plan
          up to <strong>10,000 frames</strong>, and any live stream is hard-capped at{' '}
          <strong>10 minutes</strong> total — past that it is aborted and ended, and the request
          log entry records <code>aborted: true</code>. If a client disconnects mid-stream,
          Mocklify stops writing immediately; stopping a server also ends any streams still open
          rather than waiting on their sockets.
        </InfoBox>
      </section>

      {/* Dashboard editor */}
      <section>
        <h2 className="text-2xl font-semibold mb-4">Configuring it from the dashboard</h2>
        <p className="theme-text-secondary mb-4">
          Open a route in the dashboard and set <strong>Response Type</strong> to{' '}
          <strong>Stream (SSE / NDJSON / Chunked)</strong>:
        </p>
        <ul className="space-y-2 theme-text-secondary mb-4">
          <li>• <strong>Stream Mode</strong> — SSE, NDJSON, or Chunked</li>
          <li>• <strong>Interval (ms)</strong> — the shared gap between chunks</li>
          <li>• <strong>End stream with <code className="text-purple-400">data: [DONE]</code></strong> — SSE mode only</li>
          <li>
            • <strong>Content Source</strong> — toggle between{' '}
            <strong>Generator</strong> (protocol, model, tokens/sec, and a reply textarea with a{' '}
            <code className="text-purple-400">{'{{lastUserMessage}}'}</code> hint) and{' '}
            <strong>Manual Chunks</strong> (an ordered list of event / id / data / delay, with
            add, remove, and reorder)
          </li>
        </ul>
        <p className="theme-text-secondary">
          Stream routes carry a <strong>STREAM</strong> badge in the route list so they stand out
          alongside static, dynamic, proxy, and sequence routes.
        </p>
      </section>

      {/* LLM simulator */}
      <section>
        <h2 className="text-2xl font-semibold mb-4">LLM API simulator</h2>
        <p className="theme-text-secondary mb-4">
          Instead of a fixed chunk list, a stream can carry a{' '}
          <code className="text-purple-400">generator</code> that synthesizes a protocol-correct
          OpenAI or Anthropic response on the fly:
        </p>
        <CodeBlock
          title="Generator config"
          language="ts"
          code={`{
  protocol: "openai-chat" | "anthropic-messages";
  reply: string;             // Handlebars template for the assistant text (required)
  model?: string;             // fallback when the request body carries no model
  tokensPerSecond?: number;  // 1–2000, default 40 — paces streamed deltas
  chunkChars?: number;        // 1–512, default 16 — characters per delta segment
}`}
        />
        <p className="theme-text-secondary mb-4">
          <code className="text-purple-400">reply</code> is templated with the usual context plus
          a convenience variable, <code className="text-purple-400">{'{{lastUserMessage}}'}</code> —
          the text of the last <code className="text-purple-400">role: "user"</code> entry in the
          request body&apos;s <code className="text-purple-400">messages</code> array (it handles
          both plain string content and content-block arrays). The requested{' '}
          <code className="text-purple-400">model</code> field in the request body is echoed back
          verbatim; if the request doesn&apos;t send one, <code className="text-purple-400">generator.model</code>{' '}
          is used, falling back to <code className="text-purple-400">"mock-model"</code>.
        </p>
        <InfoBox type="tip" title="Stream vs. JSON is decided per request">
          The route&apos;s configured <code>mode</code> is irrelevant to a generator. Instead,
          Mocklify inspects the incoming request body&apos;s <code>stream</code> flag:{' '}
          <code>"stream": true</code> gets a real SSE stream, paced by{' '}
          <code>tokensPerSecond</code>; anything else (including the flag being absent) gets a
          single, immediate JSON completion — exactly like calling the real API either way.
          Streamed output is capped at the same 5-minute planned-duration ceiling as manual
          chunks (delays scale down proportionally if the reply would run longer).
        </InfoBox>
      </section>

      {/* OpenAI wire format */}
      <section>
        <h2 className="text-2xl font-semibold mb-4">OpenAI Chat Completions</h2>
        <p className="theme-text-secondary mb-4">
          Non-streaming responses match <code className="text-purple-400">chat.completion</code>;
          streaming responses are <code className="text-purple-400">chat.completion.chunk</code>{' '}
          SSE frames — a role-opening delta, one delta per text segment, a{' '}
          <code className="text-purple-400">finish_reason: "stop"</code> closer, an optional usage
          chunk when the request sets <code className="text-purple-400">stream_options.include_usage</code>,
          then <code className="text-purple-400">data: [DONE]</code>.
        </p>
        <CodeBlock
          title="curl — streaming"
          language="bash"
          code={`curl -N -X POST http://localhost:4010/v1/chat/completions \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "gpt-4o",
    "stream": true,
    "messages": [{ "role": "user", "content": "Say hello in five words" }]
  }'`}
        />
        <CodeBlock
          title="curl — non-streaming"
          language="bash"
          code={`curl -X POST http://localhost:4010/v1/chat/completions \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "gpt-4o",
    "messages": [{ "role": "user", "content": "Say hello in five words" }]
  }'`}
        />
      </section>

      {/* Anthropic wire format */}
      <section>
        <h2 className="text-2xl font-semibold mb-4">Anthropic Messages</h2>
        <p className="theme-text-secondary mb-4">
          Non-streaming responses match the <code className="text-purple-400">message</code> shape;
          streaming responses emit the full Anthropic event sequence —{' '}
          <code className="text-purple-400">message_start</code>,{' '}
          <code className="text-purple-400">content_block_start</code>,{' '}
          <code className="text-purple-400">ping</code>, one{' '}
          <code className="text-purple-400">content_block_delta</code> per text segment,{' '}
          <code className="text-purple-400">content_block_stop</code>,{' '}
          <code className="text-purple-400">message_delta</code>, then{' '}
          <code className="text-purple-400">message_stop</code>. There is no{' '}
          <code className="text-purple-400">[DONE]</code> terminator for this protocol.
        </p>
        <CodeBlock
          title="curl — streaming"
          language="bash"
          code={`curl -N -X POST http://localhost:4011/v1/messages \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "claude-sonnet-5",
    "stream": true,
    "messages": [{ "role": "user", "content": "Say hello in five words" }]
  }'`}
        />
        <CodeBlock
          title="curl — non-streaming"
          language="bash"
          code={`curl -X POST http://localhost:4011/v1/messages \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "claude-sonnet-5",
    "messages": [{ "role": "user", "content": "Say hello in five words" }]
  }'`}
        />
      </section>

      {/* Prebuilt templates */}
      <section>
        <h2 className="text-2xl font-semibold mb-4">Create Server from Template</h2>
        <p className="theme-text-secondary mb-4">
          Run <strong>Mocklify: Create Server from Template</strong> (command palette or the
          Servers view toolbar) and pick a template from the QuickPick to install a fully-wired
          simulator in one step — no manual route configuration needed.
        </p>
        <div className="theme-bg-card rounded-xl border theme-border overflow-x-auto mb-4">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b theme-border">
                <th className="text-left px-4 py-3 theme-text">Template</th>
                <th className="text-left px-4 py-3 theme-text">Port</th>
                <th className="text-left px-4 py-3 theme-text">Routes</th>
                <th className="text-left px-4 py-3 theme-text">Disabled error routes</th>
              </tr>
            </thead>
            <tbody className="theme-text-secondary">
              <tr className="border-b theme-border">
                <td className="px-4 py-3 font-medium text-purple-400">OpenAI API Simulator</td>
                <td className="px-4 py-3 font-mono">4010</td>
                <td className="px-4 py-3 font-mono text-xs">
                  POST /v1/chat/completions<br />GET /v1/models
                </td>
                <td className="px-4 py-3 font-mono text-xs">401, 429 (retry-after: 30), 400, 500</td>
              </tr>
              <tr>
                <td className="px-4 py-3 font-medium text-purple-400">Anthropic API Simulator</td>
                <td className="px-4 py-3 font-mono">4011</td>
                <td className="px-4 py-3 font-mono text-xs">
                  POST /v1/messages<br />GET /v1/models
                </td>
                <td className="px-4 py-3 font-mono text-xs">401, 429 (retry-after: 30), 529</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="theme-text-secondary">
          Each error route is tagged <code className="text-purple-400">negative</code> and
          disabled by default — toggle one on, or run{' '}
          <Link to="/chaos" className="text-purple-400 hover:underline">Simulate Scenario</Link>,
          to reproduce that failure on demand. Both templates' <code className="text-purple-400">/v1/models</code>{' '}
          route is a plain <code className="text-purple-400">static</code> response, so it works
          the same with or without a stream configured.
        </p>
      </section>

      {/* CLI note */}
      <section>
        <h2 className="text-2xl font-semibold mb-4">Streaming runs headless</h2>
        <p className="theme-text-secondary">
          Stream routes — manual chunks and LLM generators alike — are stored in{' '}
          <code className="text-purple-400">servers.json</code> like any other route, so they
          serve identically from the{' '}
          <Link to="/cli" className="text-purple-400 hover:underline">CLI</Link> in CI: point your
          app or test suite at <code className="text-purple-400">npx @mocklify/cli serve</code>{' '}
          and stream against it exactly as you would in the dashboard.
        </p>
      </section>

      {/* Known limitations */}
      <section>
        <h2 className="text-2xl font-semibold mb-4">Known limitations</h2>
        <ul className="space-y-2 theme-text-secondary">
          <li>
            • A <code className="text-purple-400">stream</code> response nested inside a{' '}
            <Link to="/sequences" className="text-purple-400 hover:underline">sequence</Link> is{' '}
            <strong>not</strong> served as a stream — only the top-level route{' '}
            <code className="text-purple-400">response.type</code> decides
          </li>
          <li>
            • A <Link to="/stateful" className="text-purple-400 hover:underline">stateful</Link>{' '}
            block on a stream route is ignored; the stream branch always wins
          </li>
        </ul>
      </section>
    </div>
  );
}
