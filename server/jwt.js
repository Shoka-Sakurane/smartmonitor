// R2U4 · JWT (JSON Web Token) con firma HMAC-SHA256 (HS256), usando solo el módulo crypto de Node.
// Reglas de seguridad: algoritmo fijo (se rechaza "none" y cualquier otro), comparación de firma en
// tiempo constante, expiración obligatoria, emisor/audiencia verificados y identificador único (jti).
const crypto = require('crypto');

const b64u = (b) => Buffer.from(b).toString('base64url');
const fromB64u = (s) => Buffer.from(s, 'base64url');
const ISS = 'smartmonitor', AUD = 'smartmonitor-api';

function secretOf(env = process.env) {
  if (env.JWT_SECRET) return env.JWT_SECRET;
  if (env.NODE_ENV === 'production') throw new Error('Define JWT_SECRET antes de iniciar en producción');
  return 'dev-jwt-secret-solo-para-desarrollo';
}

function sign(payload, secret, { expiresInSec = 900, now = Date.now() } = {}) {
  const iat = Math.floor(now / 1000);
  const body = { ...payload, iss: ISS, aud: AUD, iat, exp: iat + expiresInSec, jti: crypto.randomUUID() };
  const head = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const data = head + '.' + b64u(JSON.stringify(body));
  const sig = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  return { token: data + '.' + sig, payload: body };
}

// Devuelve el contenido si el token es válido; lanza Error con un motivo si no lo es.
function verify(token, secret, { now = Date.now() } = {}) {
  if (typeof token !== 'string' || token.length > 4096) throw new Error('Token inválido');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Token inválido');
  let head, body;
  try { head = JSON.parse(fromB64u(parts[0])); body = JSON.parse(fromB64u(parts[1])); }
  catch { throw new Error('Token inválido'); }
  if (head.alg !== 'HS256' || head.typ !== 'JWT') throw new Error('Algoritmo no permitido');
  const expected = crypto.createHmac('sha256', secret).update(parts[0] + '.' + parts[1]).digest();
  const given = fromB64u(parts[2]);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) throw new Error('Firma inválida');
  if (body.iss !== ISS || body.aud !== AUD) throw new Error('Emisor o audiencia inválidos');
  if (!Number.isFinite(body.exp) || body.exp <= Math.floor(now / 1000)) throw new Error('Token expirado');
  return body;
}

module.exports = { sign, verify, secretOf };
