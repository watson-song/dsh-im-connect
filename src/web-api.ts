import type { IncomingMessage, ServerResponse } from 'node:http';
import type { SessionRow } from './session-store.js';
import type { WeixinChannelStatus, WeixinLoginSnapshot } from './weixin.js';

/**
 * Web management API for the im-connect plugin.
 *
 * The plugin's client half (the sidebar panel) cannot reach the SessionStore
 * through any generic remote — settings/configForms only serves plugin
 * configuration — so the Host side registers one HTTP route on the shared
 * web server (`ctx.webServer`), the same extension point the shipped
 * packages use for their own browser-facing endpoints. The route declares
 * `auth: 'required'`, so the shared web server authenticates the GUI's
 * browser-session cookie before the handler runs and passes the admitted
 * `peer`; the handler must not call `connection.admit()` a second time.
 * (DSH 0.3.0 changed that method's request shape, and a duplicate admission
 * attempt throws, which surfaced as HTTP 500 in the panel.)
 *
 * Endpoints (all JSON, `Cache-Control: no-store`):
 *   GET  /im-connect/api/state              → bridge status + all mappings
 *   POST /im-connect/api/sessions/clear     → body { chatId }, drops one mapping
 *   POST /im-connect/api/sessions/clear-all → drops every mapping
 *
 * Mutations double-check the Origin header when the browser sent one, so a
 * cross-site form post cannot ride an authenticated cookie.
 */

/** Prefix claimed on the web server. `/plugins/*` belongs to bundle assets. */
export const FEISHU_API_PREFIX = '/im-connect';

/** Live bridge facts the panel renders; the secret value never crosses. */
export interface FeishuBridgeStatus {
  active: boolean;
  error: string | null;
  credentials: {
    /** Effective app id, shown verbatim by the panel (an identifier, not a secret). */
    appId: string;
    appIdSet: boolean;
    appIdValid: boolean;
    /** Presence only — the client renders a fixed-length mask for it. */
    appSecretSet: boolean;
  };
}

/** Operations the route handler needs from the plugin's apply() closure. */
export interface FeishuWebApi {
  status(): FeishuBridgeStatus;
  listSessions(): SessionRow[];
  clearSession(chatId: string): boolean;
  clearAllSessions(): number;
  storePath(): string;
  /** Live Weixin (iLink) channel facts for the panel. */
  weixinStatus(): WeixinChannelStatus;
  /** Begin a QR login (non-blocking); returns the current snapshot. */
  weixinLoginStart(): Promise<WeixinLoginSnapshot>;
  /** Abort login, delete the auth file, and stop the bridge. */
  weixinDisconnect(): Promise<void>;
  /**
   * Arm or disarm the completion notification for one session. When armed,
   * the plugin sends a Feishu message to the most recently active chat once
   * that session's current turn settles.
   */
  armNotify(sessionId: string, messageId: string, active: boolean): { armed: boolean };
  /** Recent bell outcomes (armed / sent / failed) keyed by messageId, plus which channels can deliver. */
  notifyState(): {
    outcomes: Array<{ messageId: string; sessionId: string; state: string; at: number }>;
    channels: { weixin: boolean; feishu: boolean };
  };
}

/** Minimal cordis Context face used here (the real Context is structural). */
interface PluginContext {
  inject(
    services: string[],
    callback: (services: Record<string, any>) => void | (() => void),
  ): unknown;
}

const MAX_BODY_BYTES = 64 * 1024;
const API_BASE = `${FEISHU_API_PREFIX}/api`;

function sendJson(res: ServerResponse, code: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function sendEmpty(res: ServerResponse, code: number, message: string): void {
  res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end(message);
}

async function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sameOrigin(req: IncomingMessage, getOrigin: () => string): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true; // non-browser or plain same-origin GET client
  // Browser same-origin rule: the Origin's host:port equals the request's Host
  // header. Fall back to the server's advertised origin for proxies that
  // rewrite Host; a cross-site origin matches neither and is refused.
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  const host = req.headers.host;
  if (host !== undefined && parsed.host === host) return true;
  try {
    return origin === getOrigin();
  } catch {
    return false;
  }
}

/**
 * Register the management route while `webServer` and `connection` are
 * available. Returns a disposer for the registration (the plugin also tears
 * everything down through its own `dispose` event).
 */
export function registerFeishuWebApi(ctx: PluginContext, api: FeishuWebApi): () => void {
  const child = ctx.inject(['webServer', 'connection'], (svc) => {
    const webServer = svc.webServer;
    const connection = svc.connection;
    // DSH 0.3.0+ authorizes a route itself from its `auth` policy (and passes
    // the admitted peer to the handler). Older web servers ignore `auth`, so
    // they still need the explicit admission call. Never do both: a duplicate
    // admission under 0.3.0 throws, which is what surfaced as HTTP 500.
    const legacyAuthorize = typeof webServer.authorize !== 'function';

    const route = {
      kind: 'prefix' as const,
      path: FEISHU_API_PREFIX,
      auth: 'required' as const,
      handler: (req: IncomingMessage, res: ServerResponse): void => {
        void handle(req, res).catch(() => {
          if (!res.headersSent) sendEmpty(res, 500, 'internal error');
          else res.destroy();
        });
      },
    };

    const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      if (legacyAuthorize) {
        const admission = connection.admit(req) as { rejection?: number };
        if (admission && typeof admission.rejection === 'number') {
          sendEmpty(res, admission.rejection, admission.rejection === 401 ? 'unauthorized' : 'forbidden');
          return;
        }
      }

      let url: URL;
      try {
        url = new URL(req.url ?? '/', 'http://localhost.invalid');
      } catch {
        sendEmpty(res, 400, 'bad request');
        return;
      }
      const pathname = url.pathname;

      if (req.method === 'GET' && pathname === `${API_BASE}/state`) {
        sendJson(res, 200, {
          bridge: api.status(),
          weixin: api.weixinStatus(),
          sessions: api.listSessions(),
          storePath: api.storePath(),
        });
        return;
      }

      if (req.method === 'GET' && pathname === `${API_BASE}/notify/state`) {
        sendJson(res, 200, { ok: true, outcomes: api.notifyState() });
        return;
      }

      if (req.method === 'POST') {
        if (!sameOrigin(req, () => webServer.getOrigin())) {
          sendEmpty(res, 403, 'cross-origin refused');
          return;
        }
        if (pathname === `${API_BASE}/sessions/clear`) {
          let body: unknown;
          try {
            body = JSON.parse((await readBody(req)) || '{}');
          } catch {
            sendJson(res, 400, { ok: false, error: 'invalid json body' });
            return;
          }
          const chatId = (body as { chatId?: unknown })?.chatId;
          if (typeof chatId !== 'string' || chatId.length === 0) {
            sendJson(res, 400, { ok: false, error: 'chatId required' });
            return;
          }
          const removed = api.clearSession(chatId);
          sendJson(res, 200, { ok: true, removed });
          return;
        }
        if (pathname === `${API_BASE}/sessions/clear-all`) {
          const cleared = api.clearAllSessions();
          sendJson(res, 200, { ok: true, cleared });
          return;
        }
        if (pathname === `${API_BASE}/weixin/login`) {
          const weixin = await api.weixinLoginStart();
          sendJson(res, 200, { ok: true, weixin });
          return;
        }
        if (pathname === `${API_BASE}/weixin/disconnect`) {
          await api.weixinDisconnect();
          sendJson(res, 200, { ok: true });
          return;
        }
        if (pathname === `${API_BASE}/notify/arm`) {
          let body: unknown;
          try {
            body = JSON.parse((await readBody(req)) || '{}');
          } catch {
            sendJson(res, 400, { ok: false, error: 'invalid json body' });
            return;
          }
          const b = body as { sessionId?: unknown; messageId?: unknown; active?: unknown };
          if (typeof b.sessionId !== 'string' || b.sessionId.length === 0) {
            sendJson(res, 400, { ok: false, error: 'sessionId required' });
            return;
          }
          const messageId = typeof b.messageId === 'string' ? b.messageId : '';
          const active = b.active === true;
          const out = api.armNotify(b.sessionId, messageId, active);
          sendJson(res, 200, { ok: true, ...out });
          return;
        }
        sendJson(res, 404, { ok: false, error: 'not found' });
        return;
      }

      if (req.method === 'HEAD') {
        res.writeHead(200).end();
        return;
      }
      if (req.method !== 'GET' && req.method !== 'POST') {
        res.writeHead(req.method === 'OPTIONS' ? 204 : 405, { allow: 'GET, POST, HEAD' });
        res.end();
        return;
      }
      // Known method, unknown path under the prefix.
      sendJson(res, 404, { ok: false, error: 'not found' });
    };

    return svc.effect(() => webServer.register(route), 'im-connect: web management api route');
  });

  return () => {
    if (typeof child === 'function') child();
  };
}
