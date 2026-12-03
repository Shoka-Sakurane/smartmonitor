// R2U4 · Seguridad: cabeceras HTTP, redirección a HTTPS, defensa CSRF, límite de tasa,
// política de contraseñas y bitácora de auditoría. Sin dependencias externas.
const crypto = require('crypto');
const fs = require('fs');

// --- Cabeceras de seguridad (OWASP A05). El hash se calcula con saltos de línea LF porque el navegador normaliza CRLF antes de verificarlo. La CSP permite solo el script en línea del panel, identificado por su hash SHA-256.
function inlineHashes(htmlFile) {
  let html = '';
  try { html = fs.readFileSync(htmlFile, 'utf8'); } catch { return []; }
  const out = [];
  for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi))
    out.push("'sha256-" + crypto.createHash('sha256').update(m[1].replace(/\r\n?/g, '\n')).digest('base64') + "'");
  return out;
}

function securityHeaders({ htmlFile, hsts = false }) {
  const csp = [
    "default-src 'self'", `script-src 'self' ${inlineHashes(htmlFile).join(' ')}`.trim(),
    "style-src 'self' 'unsafe-inline'", "img-src 'self' data:", "connect-src 'self'",
    "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; ');
  return (req, res, next) => {
    res.set({
      'Content-Security-Policy': csp,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'geolocation=(), camera=(), microphone=()',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    if (hsts || req.secure) res.set('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
    if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
    next();
  };
}

// --- HTTPS obligatorio (OWASP A02). Las llamadas internas por loopback sin proxy (la pasarela Edge local) se aceptan.
const isLoopback = (a = '') => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(a);
function httpsRedirect() {
  return (req, res, next) => {
    if (req.secure) return next();
    if (isLoopback(req.socket.remoteAddress) && !req.get('x-forwarded-proto') && !req.get('x-forwarded-for')) return next();
    const host = (req.get('host') || '').replace(/:\d+$/, '') + (process.env.HTTPS_PORT && process.env.HTTPS_PORT !== '443' ? ':' + process.env.HTTPS_PORT : '');
    if (req.method === 'GET' || req.method === 'HEAD') return res.redirect(308, `https://${host}${req.originalUrl}`);
    res.status(403).json({ error: 'Se requiere HTTPS' });
  };
}

// --- Defensa CSRF (OWASP A01): si el navegador envía Origin en una solicitud que modifica datos, debe ser el mismo sitio.
function sameOrigin() {
  return (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.get('origin');
    if (!origin) return next();
    let host;
    try { host = new URL(origin).host; } catch { host = null; }
    if (host && host === req.get('host')) return next();
    res.status(403).json({ error: 'Origen no permitido' });
  };
}

// --- Límite de solicitudes por IP en ventana fija (OWASP A04). Mitiga fuerza bruta y abuso de la API.
function rateLimit({ windowMs = 60000, max = 300, message = 'Demasiadas solicitudes. Intenta más tarde.' } = {}) {
  const hits = new Map();
  const timer = setInterval(() => { const t = Date.now(); for (const [k, v] of hits) if (t > v.reset) hits.delete(k); }, windowMs);
  timer.unref();
  return (req, res, next) => {
    const t = Date.now(), k = req.ip;
    let h = hits.get(k);
    if (!h || t > h.reset) { h = { n: 0, reset: t + windowMs }; hits.set(k, h); }
    if (++h.n > max) {
      res.set('Retry-After', String(Math.ceil((h.reset - t) / 1000)));
      return res.status(429).json({ error: message });
    }
    next();
  };
}

// --- Política de contraseñas (OWASP A07) para contraseñas nuevas.
const COMMON = ['password', 'contraseña', 'contrasena', '12345678', 'qwertyuiop', 'admin123', 'operador123', 'smartmonitor'];
function checkPassword(pw, username = '') {
  if (typeof pw !== 'string') return 'La contraseña es obligatoria';
  if (pw.length < 10) return 'La contraseña debe tener al menos 10 caracteres';
  if (pw.length > 72) return 'La contraseña no puede pasar de 72 caracteres'; // límite real de bcrypt
  if (!/[a-z]/.test(pw) || !/[A-Z]/.test(pw) || !/\d/.test(pw)) return 'Usa mayúsculas, minúsculas y números';
  const low = pw.toLowerCase();
  if (username && low.includes(String(username).toLowerCase())) return 'La contraseña no debe contener el nombre de usuario';
  if (COMMON.some((c) => low.includes(c))) return 'La contraseña es demasiado común';
  return null;
}

// --- Bitácora de auditoría (OWASP A09). Nunca se guardan contraseñas, tokens ni claves.
function audit(db, req, action, { user, detail = '' } = {}) {
  try {
    const u = user || req?.user || req?.session?.user;
    db.prepare('INSERT INTO audit_log (user_id, username, action, detail, ip) VALUES (?,?,?,?,?)')
      .run(u?.id ?? null, u?.username ?? null, action, String(detail).slice(0, 300), req?.ip ?? null);
  } catch (e) { console.error('No se pudo escribir la bitácora:', e.message); }
}

module.exports = { securityHeaders, httpsRedirect, sameOrigin, rateLimit, checkPassword, audit, inlineHashes };
