import { Link } from 'react-router-dom';
import PageHeader from '../components/PageHeader';
import CodeBlock from '../components/CodeBlock';
import InfoBox from '../components/InfoBox';
import Feature from '../components/Feature';
import { Lock, Search, ListChecks, ToggleLeft, RotateCcw, Flame, EyeOff, KeyRound } from 'lucide-react';

export default function AdminApi() {
  return (
    <div className="space-y-8">
      <PageHeader
        title="Admin & Verification API"
        description="A WireMock-style runtime REST API mounted on every running HTTP mock server, plus per-server HTTPS/TLS — assert what your app called from any test framework, over plain HTTP."
      />

      {/* Overview */}
      <section>
        <h2 className="text-2xl font-semibold mb-4">What it is</h2>
        <p className="theme-text-secondary mb-4">
          Every running <code className="text-purple-400">http</code>-protocol mock server exposes
          a small admin router at <code className="text-purple-400">/__mocklify</code>: inspect
          recent requests, assert call counts for test assertions, flip a route on or off at
          runtime for scenario tests, reset in-memory state, and override chaos for the duration of
          a run. It's on by default and needs nothing configured — point any test framework (Jest,
          Vitest, pytest, JUnit, Playwright, plain curl…) at{' '}
          <code className="text-purple-400">http://localhost:&lt;port&gt;/__mocklify/verify</code>{' '}
          and assert.
        </p>
        <InfoBox type="info" title="Invisible to your mocks">
          Any request whose path starts with <code>/__mocklify</code> is intercepted{' '}
          <strong>before</strong> route matching. It is never matched against your routes, never
          subject to chaos, per-route delay, or contract validation, and never written to the
          request log or counted toward <code>requestCount</code> — so pinging the admin API from
          your test setup can't throw off the very assertions you're making with it.
        </InfoBox>
        <div className="grid sm:grid-cols-2 gap-4 mt-4">
          <Feature
            icon={Search}
            title="Inspect requests"
            description="A 1000-entry ring buffer of every request the server has received, filterable by method, path, and match status."
          />
          <Feature
            icon={ListChecks}
            title="Verify call counts"
            description="POST /verify answers pass/fail with atLeast / atMost / exactly bounds — the assertion primitive for CI."
          />
          <Feature
            icon={ToggleLeft}
            title="Runtime scenario toggles"
            description="Flip a disabled failure route on mid-test with PATCH /routes/:id — never persisted, cleared on restart."
          />
          <Feature
            icon={RotateCcw}
            title="State reset & chaos override"
            description="Clear stateful collections, sequences, or hit counters between tests, and override chaos without touching servers.json."
          />
        </div>
      </section>

      {/* Turning it off */}
      <section>
        <h2 className="text-2xl font-semibold mb-4">Turning it off</h2>
        <p className="theme-text-secondary mb-4">
          The admin API is enabled unless a server explicitly opts out. In the dashboard, use the{' '}
          <strong>Admin API</strong> toggle in the server modal; in <code className="text-purple-400">servers.json</code>:
        </p>
        <CodeBlock
          language="json"
          code={`{
  "settings": {
    "adminApi": { "enabled": false }
  }
}`}
        />
        <p className="theme-text-secondary">
          With it disabled, <code className="text-purple-400">/__mocklify/*</code> falls through to
          the normal mock-404 flow — as if the admin API didn't exist.
        </p>
      </section>

      {/* Path matching rules */}
      <section>
        <h2 className="text-2xl font-semibold mb-4">Path matching rules</h2>
        <p className="theme-text-secondary mb-4">
          <code className="text-purple-400">requests?path=</code> and{' '}
          <code className="text-purple-400">verify.path</code> both use the same matcher — note
          this is deliberately <strong>not</strong> the route-matching rules used for mocks:
        </p>
        <ul className="space-y-2 theme-text-secondary mb-4">
          <li>• <strong>Exact match</strong> — <code className="text-purple-400">/api/orders</code> matches only that path</li>
          <li>• <strong>Express-style <code className="text-purple-400">:param</code></strong> — <code className="text-purple-400">/users/:id</code> matches <code className="text-purple-400">/users/42</code></li>
          <li>• <strong>Trailing wildcard</strong> — <code className="text-purple-400">/api/*</code> matches any path with one or more deeper segments (<code className="text-purple-400">/api/a</code>, <code className="text-purple-400">/api/a/b</code>, …), but not <code className="text-purple-400">/api</code> itself</li>
        </ul>
      </section>

      {/* Endpoint reference */}
      <section>
        <h2 className="text-2xl font-semibold mb-4">Endpoint reference</h2>
        <p className="theme-text-secondary mb-4">
          All responses are <code className="text-purple-400">application/json; charset=utf-8</code>.
          An invalid body returns <code className="text-purple-400">400 {'{ "error": string }'}</code>;
          any path under the prefix that doesn't match a known endpoint returns{' '}
          <code className="text-purple-400">404 {'{ "error": "Unknown admin endpoint", "endpoints": [...] }'}</code>.
        </p>

        {/* GET /health */}
        <h3 className="text-xl font-semibold mt-8 mb-3">
          <span className="text-purple-400 font-mono text-lg mr-2">GET</span>/__mocklify/health
        </h3>
        <p className="theme-text-secondary mb-3">Liveness and identity check for the server.</p>
        <CodeBlock
          title="Response"
          language="json"
          code={`{
  "ok": true,
  "id": "srv_abc123",
  "name": "Payments API",
  "port": 3000,
  "protocol": "http",
  "tls": false,
  "startedAt": "2026-08-07T09:58:11.004Z",
  "uptimeMs": 812345,
  "requestCount": 214
}`}
        />
        <CodeBlock
          title="curl"
          language="bash"
          code={`curl http://localhost:3000/__mocklify/health`}
        />

        {/* GET /requests */}
        <h3 className="text-xl font-semibold mt-8 mb-3">
          <span className="text-purple-400 font-mono text-lg mr-2">GET</span>/__mocklify/requests
        </h3>
        <p className="theme-text-secondary mb-3">
          The buffered request log, newest first — up to the last <strong>1000</strong> requests
          (cleared on server start).
        </p>
        <div className="theme-bg-card rounded-xl border theme-border overflow-x-auto mb-4">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b theme-border">
                <th className="text-left px-4 py-3 theme-text">Query param</th>
                <th className="text-left px-4 py-3 theme-text">Meaning</th>
              </tr>
            </thead>
            <tbody className="theme-text-secondary">
              <tr className="border-b theme-border">
                <td className="px-4 py-3 font-mono text-purple-400">method</td>
                <td className="px-4 py-3">Exact match, case-insensitive</td>
              </tr>
              <tr className="border-b theme-border">
                <td className="px-4 py-3 font-mono text-purple-400">path</td>
                <td className="px-4 py-3">Exact / <code>:param</code> / trailing <code>*</code>, see above</td>
              </tr>
              <tr className="border-b theme-border">
                <td className="px-4 py-3 font-mono text-purple-400">matched</td>
                <td className="px-4 py-3"><code>true</code> or <code>false</code> — whether a mock route answered the request</td>
              </tr>
              <tr>
                <td className="px-4 py-3 font-mono text-purple-400">limit</td>
                <td className="px-4 py-3">Default 100, max 1000</td>
              </tr>
            </tbody>
          </table>
        </div>
        <CodeBlock
          title="Response"
          language="json"
          code={`{
  "total": 2,
  "requests": [
    {
      "timestamp": "2026-08-07T10:15:32.120Z",
      "routeId": "route_abc123",
      "request": {
        "method": "POST",
        "path": "/api/orders",
        "url": "/api/orders",
        "headers": { "content-type": "application/json" },
        "query": {},
        "body": { "sku": "WIDGET-1", "qty": 2 }
      },
      "response": {
        "statusCode": 201,
        "headers": { "content-type": "application/json" },
        "body": { "id": "ord_1" },
        "duration": 4
      },
      "matched": true
    }
  ]
}`}
        />
        <p className="theme-text-secondary mb-3">
          Each entry is the logged request/response shape minus the server-internal{' '}
          <code className="text-purple-400">id</code> and <code className="text-purple-400">serverId</code>{' '}
          fields; <code className="text-purple-400">total</code> reflects the filters, not{' '}
          <code className="text-purple-400">limit</code>.
        </p>
        <CodeBlock
          title="curl"
          language="bash"
          code={`curl "http://localhost:3000/__mocklify/requests?method=POST&path=/api/orders&limit=20"`}
        />

        {/* DELETE /requests */}
        <h3 className="text-xl font-semibold mt-8 mb-3">
          <span className="text-purple-400 font-mono text-lg mr-2">DELETE</span>/__mocklify/requests
        </h3>
        <p className="theme-text-secondary mb-3">
          Empties the request buffer — useful between test cases. Hit counters (used by{' '}
          <code className="text-purple-400">GET /routes</code>) are <strong>not</strong> affected;
          reset those with <code className="text-purple-400">POST /state/reset</code>.
        </p>
        <CodeBlock title="Response" language="json" code={`{ "cleared": 47 }`} />
        <CodeBlock
          title="curl"
          language="bash"
          code={`curl -X DELETE http://localhost:3000/__mocklify/requests`}
        />

        {/* POST /verify */}
        <h3 className="text-xl font-semibold mt-8 mb-3">
          <span className="text-purple-400 font-mono text-lg mr-2">POST</span>/__mocklify/verify
        </h3>
        <p className="theme-text-secondary mb-3">
          The assertion primitive: count buffered requests matching your criteria and check them
          against bounds.
        </p>
        <CodeBlock
          title="Body (all fields optional)"
          language="ts"
          code={`{
  method?: string;
  path?: string;              // exact / :param / trailing *
  bodyContains?: string;      // substring match against the JSON-stringified body
  headers?: Record<string, string>;  // each matched case-insensitively
  query?: Record<string, string>;
  atLeast?: number;
  atMost?: number;
  exactly?: number;
  // Omit atLeast/atMost/exactly entirely and Mocklify defaults to { atLeast: 1 } —
  // "was this called at all?"
}`}
        />
        <CodeBlock
          title="Response"
          language="json"
          code={`{
  "pass": true,
  "count": 1,
  "expected": { "atLeast": 1 },
  "requests": [ /* up to 10 matching entries, same shape as GET /requests */ ]
}`}
        />
        <CodeBlock
          title="curl — was /api/orders called with a matching header?"
          language="bash"
          code={`curl -X POST http://localhost:3000/__mocklify/verify \\
  -H "Content-Type: application/json" \\
  -d '{
    "method": "POST",
    "path": "/api/orders",
    "headers": { "Authorization": "Bearer test-token" },
    "atLeast": 1
  }'`}
        />
        <InfoBox type="tip" title="exactly-once assertions">
          Use <code>{'{ "exactly": 1 }'}</code> to assert idempotency (e.g. a webhook handler that
          must fire exactly once), and <code>{'{ "atMost": 0 }'}</code> to assert an endpoint was
          never called at all.
        </InfoBox>

        {/* GET /routes */}
        <h3 className="text-xl font-semibold mt-8 mb-3">
          <span className="text-purple-400 font-mono text-lg mr-2">GET</span>/__mocklify/routes
        </h3>
        <p className="theme-text-secondary mb-3">
          Every route on the server with its effective enabled state, hit count, and whether a
          runtime override is currently active.
        </p>
        <CodeBlock
          title="Response"
          language="json"
          code={`{
  "routes": [
    {
      "id": "route_abc123",
      "name": "Create order",
      "method": "POST",
      "path": "/api/orders",
      "enabled": true,
      "hits": 12,
      "runtimeOverride": false
    }
  ]
}`}
        />
        <p className="theme-text-secondary mb-3">
          <code className="text-purple-400">enabled</code> is the <strong>effective</strong> value
          (the runtime override, if one is set, otherwise the route's configured{' '}
          <code className="text-purple-400">enabled</code>).
        </p>
        <CodeBlock
          title="curl"
          language="bash"
          code={`curl http://localhost:3000/__mocklify/routes`}
        />

        {/* PATCH /routes/:id */}
        <h3 className="text-xl font-semibold mt-8 mb-3">
          <span className="text-purple-400 font-mono text-lg mr-2">PATCH</span>/__mocklify/routes/:id
        </h3>
        <p className="theme-text-secondary mb-3">
          Flip a route on or off at runtime — the scenario-switching primitive: enable a disabled
          500 route mid-test, then let it revert on the next restart or config update.
        </p>
        <CodeBlock title="Body" language="ts" code={`{ enabled: boolean }`} />
        <CodeBlock
          title="Response"
          language="json"
          code={`{ "id": "route_abc123", "enabled": true, "runtimeOnly": true }`}
        />
        <p className="theme-text-secondary mb-3">
          Unknown route id → <code className="text-purple-400">404 {'{ "error": "Unknown route id" }'}</code>.
        </p>
        <CodeBlock
          title="curl — turn on a disabled failure route"
          language="bash"
          code={`curl -X PATCH http://localhost:3000/__mocklify/routes/route_500_error \\
  -H "Content-Type: application/json" \\
  -d '{ "enabled": true }'`}
        />
        <InfoBox type="warning" title="Not persisted">
          Runtime route overrides live in memory only. They are never written to{' '}
          <code>servers.json</code>, and are cleared both on server restart and on{' '}
          <code>updateConfig</code> (e.g. editing the server in the dashboard) — so a test that
          forgets to revert its own toggle can't leak into the next run.
        </InfoBox>

        {/* POST /state/reset */}
        <h3 className="text-xl font-semibold mt-8 mb-3">
          <span className="text-purple-400 font-mono text-lg mr-2">POST</span>/__mocklify/state/reset
        </h3>
        <p className="theme-text-secondary mb-3">
          Clear runtime state between test cases without restarting the server.
        </p>
        <CodeBlock
          title="Body (optional)"
          language="ts"
          code={`{ scope?: "stateful" | "sequences" | "hits" | "all" }  // default "all"`}
        />
        <div className="theme-bg-card rounded-xl border theme-border overflow-x-auto mb-4">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b theme-border">
                <th className="text-left px-4 py-3 theme-text">Scope</th>
                <th className="text-left px-4 py-3 theme-text">Clears</th>
              </tr>
            </thead>
            <tbody className="theme-text-secondary">
              <tr className="border-b theme-border">
                <td className="px-4 py-3 font-mono text-purple-400">stateful</td>
                <td className="px-4 py-3">
                  <Link to="/stateful" className="text-purple-400 hover:underline">Stateful</Link> in-memory collections
                </td>
              </tr>
              <tr className="border-b theme-border">
                <td className="px-4 py-3 font-mono text-purple-400">sequences</td>
                <td className="px-4 py-3">
                  <Link to="/sequences" className="text-purple-400 hover:underline">Response sequence</Link> cursors for this server
                </td>
              </tr>
              <tr className="border-b theme-border">
                <td className="px-4 py-3 font-mono text-purple-400">hits</td>
                <td className="px-4 py-3">Per-route hit counters (shown by <code>GET /routes</code>)</td>
              </tr>
              <tr>
                <td className="px-4 py-3 font-mono text-purple-400">all</td>
                <td className="px-4 py-3">All three (default when <code>scope</code> is omitted)</td>
              </tr>
            </tbody>
          </table>
        </div>
        <CodeBlock title="Response" language="json" code={`{ "reset": ["stateful", "sequences", "hits"] }`} />
        <CodeBlock
          title="curl — reset everything between test files"
          language="bash"
          code={`curl -X POST http://localhost:3000/__mocklify/state/reset \\
  -H "Content-Type: application/json" \\
  -d '{}'`}
        />

        {/* PUT/DELETE /chaos */}
        <h3 className="text-xl font-semibold mt-8 mb-3">
          <span className="text-purple-400 font-mono text-lg mr-2">PUT</span>/__mocklify/chaos
          <span className="theme-text-secondary text-base font-normal"> · </span>
          <span className="text-purple-400 font-mono text-lg mr-2">DELETE</span>/__mocklify/chaos
        </h3>
        <p className="theme-text-secondary mb-3">
          Override the server's{' '}
          <Link to="/chaos" className="text-purple-400 hover:underline">chaos</Link> config for the
          duration of a test run, without touching <code className="text-purple-400">servers.json</code>.
          A <code className="text-purple-400">PUT</code> replaces the effective server-level chaos
          until you <code className="text-purple-400">DELETE</code> it (reverting to the configured
          value) or restart the server; per-route chaos overrides still win over both, per the
          normal <code className="text-purple-400">matchedRoute.chaos ?? server.chaos</code> precedence.
        </p>
        <CodeBlock
          title="PUT body — same shape as the chaos config"
          language="json"
          code={`{ "enabled": true, "failureRate": 0.5, "failureStatus": 500, "minDelayMs": 200, "maxDelayMs": 800 }`}
        />
        <CodeBlock title="PUT response" language="json" code={`{ "chaos": { "enabled": true, "failureRate": 0.5, "failureStatus": 500, "minDelayMs": 200, "maxDelayMs": 800 } }`} />
        <CodeBlock title="DELETE response" language="json" code={`{ "chaos": null }`} />
        <CodeBlock
          title="curl — inject 100% failures for a resilience test, then revert"
          language="bash"
          code={`curl -X PUT http://localhost:3000/__mocklify/chaos \\
  -H "Content-Type: application/json" \\
  -d '{ "enabled": true, "failureRate": 1, "failureStatus": 503 }'

# ...run the test that expects the app to handle a down backend...

curl -X DELETE http://localhost:3000/__mocklify/chaos`}
        />
      </section>

      {/* TLS section */}
      <section>
        <h2 className="text-2xl font-semibold mb-4">HTTPS/TLS</h2>
        <p className="theme-text-secondary mb-4">
          Any <code className="text-purple-400">http</code>-protocol server can serve over TLS by
          adding a <code className="text-purple-400">tls</code> block, in the dashboard's{' '}
          <strong>HTTPS / TLS</strong> section or directly in{' '}
          <code className="text-purple-400">servers.json</code>:
        </p>
        <CodeBlock
          language="ts"
          code={`tls?: {
  enabled: boolean;
  certPath?: string;  // PEM; relative paths resolve against the config root
  keyPath?: string;   // PEM
}`}
        />
        <div className="grid sm:grid-cols-2 gap-4 mb-4">
          <Feature
            icon={KeyRound}
            title="Bring your own cert"
            description="Set both certPath and keyPath to PEM files. Relative paths resolve against the config root: the workspace root in the extension, the directory holding servers.json in the CLI."
          />
          <Feature
            icon={Lock}
            title="Auto-generated self-signed cert"
            description="Leave both paths empty and Mocklify generates a 2048-bit, 365-day certificate for localhost / 127.0.0.1 / 0.0.0.0 in memory at server start — nothing is written to disk."
          />
        </div>
        <p className="theme-text-secondary mb-4">
          The generated pair is cached on the server instance, so restarting the server within the
          same process reuses the same certificate instead of generating a new one each time.
          Setting only one of <code className="text-purple-400">certPath</code> /{' '}
          <code className="text-purple-400">keyPath</code>, or pointing either at a file that can't
          be read, fails the server start with a clear error rather than silently falling back to
          plain HTTP.
        </p>
        <CodeBlock
          title="servers.json — bring your own cert"
          language="json"
          code={`{
  "name": "Payments API",
  "port": 3443,
  "protocol": "http",
  "tls": {
    "enabled": true,
    "certPath": "certs/localhost.pem",
    "keyPath": "certs/localhost-key.pem"
  }
}`}
        />
        <CodeBlock
          title="servers.json — auto-generated self-signed cert"
          language="json"
          code={`{
  "name": "Payments API",
  "port": 3443,
  "protocol": "http",
  "tls": { "enabled": true }
}`}
        />
        <p className="theme-text-secondary mb-4">
          Every place Mocklify shows this server's address — the tree view, dashboard, status bar,
          AI tool output, generated docs and exports (curl examples, HAR), and{' '}
          <Link to="/cli" className="text-purple-400 hover:underline">CLI</Link>{' '}
          <code className="text-purple-400">serve</code> output — switches to{' '}
          <code className="text-purple-400">https://localhost:&lt;port&gt;</code> automatically.
        </p>
        <CodeBlock
          title="curl against a self-signed cert"
          language="bash"
          code={`curl -k https://localhost:3443/api/users`}
        />
        <InfoBox type="info" title="mocklify serve notice">
          The CLI prints a one-line notice whenever it generates a self-signed certificate:{' '}
          <code>&lt;server&gt;: self-signed certificate — use curl -k or trust it</code>.
        </InfoBox>
      </section>

      {/* Known limitations */}
      <section>
        <h2 className="text-2xl font-semibold mb-4">Known limitations</h2>
        <ul className="space-y-2 theme-text-secondary">
          <li className="flex gap-2">
            <EyeOff className="w-5 h-5 shrink-0 mt-0.5 theme-text-muted" />
            <span>
              Both HTTPS/TLS and the admin API are <strong>HTTP-protocol only</strong> in this
              release — <Link to="/graphql" className="text-purple-400 hover:underline">GraphQL</Link>{' '}
              and <Link to="/websocket" className="text-purple-400 hover:underline">WebSocket</Link>{' '}
              servers don't serve TLS or mount <code className="text-purple-400">/__mocklify</code>,
              and the dashboard shows a note in place of the controls for those protocols.
            </span>
          </li>
          <li className="flex gap-2">
            <Flame className="w-5 h-5 shrink-0 mt-0.5 theme-text-muted" />
            <span>
              Runtime overrides made through the admin API (<code className="text-purple-400">PATCH /routes/:id</code>,{' '}
              <code className="text-purple-400">PUT</code>/<code className="text-purple-400">DELETE /chaos</code>) live
              in process memory only. They are never written to{' '}
              <code className="text-purple-400">servers.json</code> and are cleared on server
              restart or the next config update — restart your server (or call the reset/DELETE
              endpoint) to get back to a clean baseline between test suites.
            </span>
          </li>
        </ul>
      </section>
    </div>
  );
}
