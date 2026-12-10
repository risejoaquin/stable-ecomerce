import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const cookieName = '__Host-gw_operator';
const sessionAge = 8 * 60 * 60;
const limitMs = 60_000;
const fail = (status, message) => Object.assign(new Error(message), { status });
const hash = value => createHash('sha256').update(value).digest();
const safeMethod = method => method === 'GET' || method === 'HEAD';
function canonicalOrigin(site) {
  try {
    const url = new URL(site);
    if (url.protocol === 'https:' && url.origin === site) return url.origin;
  } catch {}
  return '';
}
function loopbackOrigin(req) {
  // Permit an unconfigured URL only for an explicitly local development server.
  const host = req.headers.host;
  if (!['::1','127.0.0.1','::ffff:127.0.0.1'].includes(req.socket?.remoteAddress)) return '';
  return typeof host === 'string' && /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/.test(host) ? 'http://' + host : '';
}

export function makeOperatorAuth({ operatorKey = '', site = '', now = Date.now } = {}) {
  const enabled = typeof operatorKey === 'string' && operatorKey.length >= 20 && operatorKey.length <= 300 && operatorKey.trim() === operatorKey;
  const keyDigest = enabled ? hash(operatorKey) : null;
  const configuredOrigin = canonicalOrigin(site);
  const sessions = new Map();
  const attempts = new Map();
  const operations = new Map([
    ['/api/operators/login', 'POST'],
    ['/api/operators/session', 'GET'],
    ['/api/operators/logout', 'POST']
  ]);

  function assertSameOrigin(req, required = false) {
    const fetchSite = req.headers['sec-fetch-site'];
    if (fetchSite !== undefined && fetchSite !== 'same-origin' && !(fetchSite === 'none' && safeMethod(req.method))) {
      throw fail(403, 'Solicitud de otro sitio rechazada.');
    }
    const expected = configuredOrigin || loopbackOrigin(req);
    const origin = req.headers.origin;
    if (required && !expected) throw fail(503, 'Configura la URL de la caja.');
    if (origin !== expected && (origin !== undefined || required)) throw fail(403, 'Origen no permitido.');
  }
  function sessionId(req) {
    const cookie = req.headers.cookie;
    if (typeof cookie !== 'string') return '';
    const tags = cookie.split(';').map(v => v.trim()).filter(v => v.startsWith(cookieName + '='));
    if (tags.length !== 1) return '';
    const token = tags[0].slice(cookieName.length + 1);
    return /^[a-zA-Z0-9_-]{43}$/.test(token) ? hash(token).toString('hex') : '';
  }
  function check(req) {
    if (!enabled) throw fail(503, 'Caja no configurada.');
    assertSameOrigin(req);
    const id = sessionId(req);
    const expiry = sessions.get(id);
    if (expiry > now()) {
      if (req.method && !safeMethod(req.method)) assertSameOrigin(req, true);
      return true;
    }
    if (expiry) sessions.delete(id);
    throw fail(401, 'Inicia sesión para usar la caja.');
  }
  function setCookie(res, value, maxAge) {
    res.setHeader('Set-Cookie', cookieName + '=' + value + '; Path=/; Max-Age=' + maxAge + '; HttpOnly; Secure; SameSite=Strict');
  }
  function rateLimit(req) {
    const current = now();
    const ip = req.socket.remoteAddress || 'unknown';
    // The deployed proxy may share an address; don't trust forwarded IP values supplied by a client.
    for (const [address, slot] of attempts) if (slot.until <= current) attempts.delete(address);
    if (attempts.size >= 2048 && !attempts.has(ip)) throw fail(429, 'Intenta nuevamente en un minuto.');
    const slot = attempts.get(ip) || { count: 0, until: current + limitMs };
    if (slot.count >= 12) throw fail(429, 'Demasiados intentos. Espera un minuto.');
    return { ip, slot };
  }
  async function route({ req, res, p, m, respond, jsonBody }) {
    const method = operations.get(p);
    if (!method) return false;
    if (m !== method) throw fail(405, 'Método no permitido.');
    if (!enabled) throw fail(503, 'Caja no configurada.');
    assertSameOrigin(req, m === 'POST');
    if (p.endsWith('/session')) {
      check(req);
      respond(200, { authenticated: true });
      return true;
    }
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw fail(415, 'Se espera JSON.');
    if (p.endsWith('/logout')) {
      sessions.delete(sessionId(req));
      setCookie(res, '', 0);
      respond(200, { authenticated: false });
      return true;
    }
    const { ip, slot } = rateLimit(req);
    // Count attempts before awaiting the body, including concurrent ones.
    attempts.set(ip, slot);
    ++slot.count;
    const { body } = await jsonBody(req, 2048);
    if (typeof body?.key !== 'string' || body.key.length > 300 || !timingSafeEqual(hash(body.key), keyDigest)) {
      throw fail(401, 'La llave de operador no es válida.');
    }
    attempts.delete(ip);
    const current = now();
    for (const [id, expiry] of sessions) if (expiry <= current) sessions.delete(id);
    sessions.delete(sessionId(req));
    if (sessions.size >= 1024) throw fail(503, 'Demasiadas sesiones activas. Cierra una sesión e inténtalo nuevamente.');
    const token = randomBytes(32).toString('base64url');
    sessions.set(hash(token).toString('hex'), current + sessionAge * 1000);
    setCookie(res, token, sessionAge);
    respond(200, { authenticated: true });
    return true;
  }
  return { check, route };
}
