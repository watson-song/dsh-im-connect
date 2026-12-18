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
const MAX_BODY_BYTES = 64 * 1024;
const API_BASE = `${FEISHU_API_PREFIX}/api`;
function sendJson(res, code, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(code, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
    });
    res.end(body);
}
function sendEmpty(res, code, message) {
    res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    res.end(message);
}
async function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        req.on('data', (chunk) => {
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
function sameOrigin(req, getOrigin) {
    const origin = req.headers.origin;
    if (origin === undefined)
        return true; // non-browser or plain same-origin GET client
    // Browser same-origin rule: the Origin's host:port equals the request's Host
    // header. Fall back to the server's advertised origin for proxies that
    // rewrite Host; a cross-site origin matches neither and is refused.
    let parsed;
    try {
        parsed = new URL(origin);
    }
    catch {
        return false;
    }
    const host = req.headers.host;
    if (host !== undefined && parsed.host === host)
        return true;
    try {
        return origin === getOrigin();
    }
    catch {
        return false;
    }
}
/**
 * Register the management route while `webServer` and `connection` are
 * available. Returns a disposer for the registration (the plugin also tears
 * everything down through its own `dispose` event).
 */
export function registerFeishuWebApi(ctx, api) {
    const child = ctx.inject(['webServer', 'connection'], (svc) => {
        const webServer = svc.webServer;
        const connection = svc.connection;
        // DSH 0.3.0+ authorizes a route itself from its `auth` policy (and passes
        // the admitted peer to the handler). Older web servers ignore `auth`, so
        // they still need the explicit admission call. Never do both: a duplicate
        // admission under 0.3.0 throws, which is what surfaced as HTTP 500.
        const legacyAuthorize = typeof webServer.authorize !== 'function';
        const route = {
            kind: 'prefix',
            path: FEISHU_API_PREFIX,
            auth: 'required',
            handler: (req, res) => {
                void handle(req, res).catch(() => {
                    if (!res.headersSent)
                        sendEmpty(res, 500, 'internal error');
                    else
                        res.destroy();
                });
            },
        };
        const handle = async (req, res) => {
            if (legacyAuthorize) {
                const admission = connection.admit(req);
                if (admission && typeof admission.rejection === 'number') {
                    sendEmpty(res, admission.rejection, admission.rejection === 401 ? 'unauthorized' : 'forbidden');
                    return;
                }
            }
            let url;
            try {
                url = new URL(req.url ?? '/', 'http://localhost.invalid');
            }
            catch {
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
                    let body;
                    try {
                        body = JSON.parse((await readBody(req)) || '{}');
                    }
                    catch {
                        sendJson(res, 400, { ok: false, error: 'invalid json body' });
                        return;
                    }
                    const chatId = body?.chatId;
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
                    let body;
                    try {
                        body = JSON.parse((await readBody(req)) || '{}');
                    }
                    catch {
                        sendJson(res, 400, { ok: false, error: 'invalid json body' });
                        return;
                    }
                    const b = body;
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
        if (typeof child === 'function')
            child();
    };
}
