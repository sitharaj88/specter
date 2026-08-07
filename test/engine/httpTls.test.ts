import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest';
import net from 'node:net';
import https from 'node:https';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HttpMockServer,
  generateSelfSignedTls,
  TlsMaterial,
} from '../../src/servers/HttpMockServer.js';
import {
  MockServerConfig,
  MockServerConfigSchema,
  RouteConfig,
  TlsConfigSchema,
  serverBaseUrl,
} from '../../src/types/core.js';
import { formatServerTable, startSelectedServers } from '../../src/cli/serve.js';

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

/**
 * Plain node https so we can opt out of certificate verification. Retries once:
 * the global agent keeps sockets alive, so the first call after a restart can
 * land on a socket the previous server already closed.
 */
async function httpsGet(
  port: number,
  path: string
): Promise<{ status: number; body: string; cert: { subject?: { CN?: string }; fingerprint?: string } }> {
  try {
    return await httpsGetOnce(port, path);
  } catch {
    return httpsGetOnce(port, path);
  }
}

function httpsGetOnce(
  port: number,
  path: string
): Promise<{ status: number; body: string; cert: { subject?: { CN?: string }; fingerprint?: string } }> {
  return new Promise((resolve, reject) => {
    const request = https.request(
      { host: '127.0.0.1', port, path, method: 'GET', rejectUnauthorized: false },
      (res) => {
        // The socket is detached once the response ends — read the peer cert now.
        const socket = res.socket as import('tls').TLSSocket | null;
        const cert = (socket?.getPeerCertificate?.() ?? {}) as {
          subject?: { CN?: string };
          fingerprint?: string;
        };
        let body = '';
        res.setEncoding('utf-8');
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body, cert }));
      }
    );
    request.on('error', reject);
    request.end();
  });
}

const staticRoute = (id: string, path: string): RouteConfig => ({
  id,
  name: id,
  enabled: true,
  method: 'GET',
  path,
  response: {
    type: 'static',
    statusCode: 200,
    body: { contentType: 'application/json', content: { ok: true, id } },
  },
});

const baseConfig = (port: number): MockServerConfig => ({
  id: '00000000-0000-0000-0000-000000000000',
  name: 'tls-test',
  port,
  protocol: 'http',
  enabled: true,
  routes: [staticRoute('secure', '/secure')],
});

let running: HttpMockServer | null = null;

afterEach(async () => {
  if (running) {
    await running.stop();
    running = null;
  }
});

async function boot(
  config: MockServerConfig,
  configRoot?: string
): Promise<HttpMockServer> {
  const server = new HttpMockServer(config, undefined, { configRoot });
  await server.start();
  running = server;
  return server;
}

describe('TLS / adminApi schema', () => {
  it('accepts enabled-only TLS and rejects empty paths', () => {
    expect(TlsConfigSchema.safeParse({ enabled: true }).success).toBe(true);
    expect(
      TlsConfigSchema.safeParse({ enabled: true, certPath: 'a.pem', keyPath: 'b.pem' }).success
    ).toBe(true);
    expect(TlsConfigSchema.safeParse({ enabled: true, certPath: '' }).success).toBe(false);
    expect(TlsConfigSchema.safeParse({}).success).toBe(false);
  });

  const schemaConfig = (port: number): MockServerConfig => ({
    ...baseConfig(port),
    routes: [{ ...staticRoute('secure', '/secure'), id: '11111111-2222-4333-8444-555555555555' }],
  });

  it('round-trips tls and settings.adminApi through MockServerConfigSchema', () => {
    const parsed = MockServerConfigSchema.safeParse({
      ...schemaConfig(3200),
      tls: { enabled: true, certPath: './certs/dev.pem', keyPath: './certs/dev.key' },
      settings: { adminApi: { enabled: false } },
    });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.tls?.certPath).toBe('./certs/dev.pem');
    expect(parsed.success && parsed.data.settings?.adminApi?.enabled).toBe(false);
  });

  it('leaves adminApi absent (⇒ enabled) when not configured', () => {
    const parsed = MockServerConfigSchema.parse(schemaConfig(3201));
    expect(parsed.settings?.adminApi).toBeUndefined();
    expect(parsed.tls).toBeUndefined();
  });
});

describe('serverBaseUrl', () => {
  it('is http without TLS and https with it', () => {
    const config = baseConfig(3100);
    expect(serverBaseUrl(config)).toBe('http://localhost:3100');
    expect(serverBaseUrl({ ...config, tls: { enabled: false } })).toBe('http://localhost:3100');
    expect(serverBaseUrl({ ...config, tls: { enabled: true } })).toBe('https://localhost:3100');
  });
});

describe('HttpMockServer — self-signed TLS', () => {
  it('serves real HTTPS with a generated localhost certificate', async () => {
    const port = await freePort();
    const server = await boot({ ...baseConfig(port), tls: { enabled: true } });

    expect(server.usesSelfSignedCert).toBe(true);

    const res = await httpsGet(port, '/secure');
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ ok: true, id: 'secure' });
    expect(res.cert.subject?.CN).toBe('localhost');
  }, 60_000);

  it('exposes tls: true through the admin health endpoint', async () => {
    const port = await freePort();
    await boot({ ...baseConfig(port), tls: { enabled: true } });

    const res = await httpsGet(port, '/__mocklify/health');
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ ok: true, tls: true, protocol: 'http' });
  }, 60_000);

  it('reuses the generated certificate across a restart in the same process', async () => {
    const port = await freePort();
    const server = await boot({ ...baseConfig(port), tls: { enabled: true } });
    const first = (await httpsGet(port, '/secure')).cert;
    expect(first.fingerprint).toBeTruthy();

    await server.stop();
    await server.start();

    const second = (await httpsGet(port, '/secure')).cert;
    expect(second.fingerprint).toBe(first.fingerprint);
  }, 60_000);

  it('plain HTTP is unaffected when tls is absent or disabled', async () => {
    const port = await freePort();
    const server = await boot({ ...baseConfig(port), tls: { enabled: false } });
    expect(server.usesSelfSignedCert).toBe(false);

    const res = await fetch(`http://127.0.0.1:${port}/secure`);
    expect(res.status).toBe(200);
  });
});

describe('HttpMockServer — bring-your-own certificate', () => {
  let dir: string;
  let material: TlsMaterial;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mocklify-tls-'));
    material = generateSelfSignedTls();
    await writeFile(join(dir, 'cert.pem'), material.cert, 'utf-8');
    await writeFile(join(dir, 'key.pem'), material.key, 'utf-8');
    await writeFile(join(dir, 'not-a-cert.txt'), 'hello', 'utf-8');
  }, 60_000);

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('serves HTTPS from absolute PEM paths', async () => {
    const port = await freePort();
    const server = await boot({
      ...baseConfig(port),
      tls: { enabled: true, certPath: join(dir, 'cert.pem'), keyPath: join(dir, 'key.pem') },
    });

    expect(server.usesSelfSignedCert).toBe(false);
    expect((await httpsGet(port, '/secure')).status).toBe(200);
  }, 60_000);

  it('resolves relative PEM paths against the configRoot', async () => {
    const port = await freePort();
    const server = await boot(
      { ...baseConfig(port), tls: { enabled: true, certPath: 'cert.pem', keyPath: 'key.pem' } },
      dir
    );

    expect(server.usesSelfSignedCert).toBe(false);
    expect((await httpsGet(port, '/secure')).status).toBe(200);
  }, 60_000);

  it('fails with a clear message when only one path is given', async () => {
    const port = await freePort();
    const server = new HttpMockServer({
      ...baseConfig(port),
      tls: { enabled: true, certPath: join(dir, 'cert.pem') },
    });
    const errors: string[] = [];
    server.onEvent((e) => {
      if (e.type === 'server:error') errors.push(e.error);
    });

    await expect(server.start()).rejects.toThrow(
      'TLS requires both certPath and keyPath, or neither'
    );
    expect(server.state.status).toBe('error');
    expect(errors).toEqual(['TLS requires both certPath and keyPath, or neither']);
  });

  it('fails with a clear message when the certificate file is missing', async () => {
    const port = await freePort();
    const missing = join(dir, 'nope.pem');
    const server = new HttpMockServer({
      ...baseConfig(port),
      tls: { enabled: true, certPath: missing, keyPath: join(dir, 'key.pem') },
    });
    const errors: string[] = [];
    server.onEvent((e) => {
      if (e.type === 'server:error') errors.push(e.error);
    });

    await expect(server.start()).rejects.toThrow(
      new RegExp(`^TLS certificate could not be read: ${missing.replace(/\\/g, '\\\\')}: `)
    );
    expect(errors[0]).toContain('TLS certificate could not be read');
    expect(server.state.status).toBe('error');
  });

  it('fails with a clear message when the key file is missing', async () => {
    const port = await freePort();
    const server = new HttpMockServer({
      ...baseConfig(port),
      tls: { enabled: true, certPath: join(dir, 'cert.pem'), keyPath: join(dir, 'nope.pem') },
    });

    await expect(server.start()).rejects.toThrow(/^TLS private key could not be read: /);
  });

  it('fails when a configured file is not PEM', async () => {
    const port = await freePort();
    const server = new HttpMockServer({
      ...baseConfig(port),
      tls: { enabled: true, certPath: join(dir, 'not-a-cert.txt'), keyPath: join(dir, 'key.pem') },
    });

    await expect(server.start()).rejects.toThrow(/not a PEM file$/);
  });

  it('CLI serve shows an https URL and announces the generated certificate', async () => {
    const port = await freePort();
    const logs: string[] = [];
    const io = { log: (l: string) => logs.push(l), error: () => {} };
    const config: MockServerConfig = {
      ...baseConfig(port),
      name: 'secure-api',
      tls: { enabled: true },
    };

    const started = await startSelectedServers([config], { quiet: true }, io);
    try {
      expect(formatServerTable(started.running)).toContain(`https://localhost:${port}`);
      expect(logs).toContain('secure-api: self-signed certificate — use curl -k or trust it');
    } finally {
      await started.stop();
    }
  }, 60_000);

  it('CLI serve resolves relative cert paths against the config root', async () => {
    const port = await freePort();
    const logs: string[] = [];
    const io = { log: (l: string) => logs.push(l), error: () => {} };
    const config: MockServerConfig = {
      ...baseConfig(port),
      tls: { enabled: true, certPath: 'cert.pem', keyPath: 'key.pem' },
    };

    const started = await startSelectedServers(
      [config],
      { quiet: true, workspaceRoot: dir },
      io
    );
    try {
      expect(started.running).toHaveLength(1);
      expect((await httpsGet(port, '/secure')).status).toBe(200);
      // BYO certs are not announced as self-signed
      expect(logs).toHaveLength(0);
    } finally {
      await started.stop();
    }
  }, 60_000);

  it('a failed TLS start leaves the port free for a retry', async () => {
    const port = await freePort();
    const broken = new HttpMockServer({
      ...baseConfig(port),
      tls: { enabled: true, keyPath: join(dir, 'key.pem') },
    });
    await expect(broken.start()).rejects.toThrow();

    const server = await boot(baseConfig(port));
    expect((await fetch(`http://127.0.0.1:${port}/secure`)).status).toBe(200);
    expect(server.state.status).toBe('running');
  });
});
