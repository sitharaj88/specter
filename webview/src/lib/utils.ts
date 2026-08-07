import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * `http(s)://localhost:<port>` for a server, based on `tls.enabled`. Mirror of
 * the `serverBaseUrl` helper in src/types/core.ts — use everywhere the
 * dashboard renders/copies a server's base URL so TLS servers show https.
 */
export function serverBaseUrl(server: { port: number; tls?: { enabled: boolean } }): string {
  return `${server.tls?.enabled ? 'https' : 'http'}://localhost:${server.port}`;
}

/** The Admin & Verification API base path mounted on every running HTTP mock server. */
export function adminApiUrl(server: { port: number; tls?: { enabled: boolean } }): string {
  return `${serverBaseUrl(server)}/__mocklify`;
}

declare global {
  interface Window {
    __MOCKLIFY_VERSION__?: string;
  }
}

/** Extension version injected into the webview HTML by WebViewManager. */
export function extensionVersion(): string {
  return window.__MOCKLIFY_VERSION__ || '';
}
