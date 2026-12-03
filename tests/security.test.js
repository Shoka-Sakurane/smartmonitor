// R2U4 · Pruebas de seguridad y criptografía (SEC-xx). Cubren hashing, JWT, HTTPS, variables de entorno,
// cabeceras, CSRF, límite de tasa, política de contraseñas y bitácora de auditoría.
const request = require('supertest');
const bcrypt = require('bcryptjs');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openDb } = require('../server/db');
const { createApp } = require('../server/app');
const jwt = require('../server/jwt');
const { validateProduction, loadEnv } = require('../server/config');
const { checkPassword, inlineHashes } = require('../server/security');

const SAVED = { ...process.env };
afterEach(() => { for (const k of Object.keys(process.env)) if (!(k in SAVED)) delete process.env[k]; Object.assign(process.env, SAVED); });

let db, app;
beforeEach(() => { db = openDb(':memory:'); app = createApp(db); });

const login = async (u = 'admin', p = 'admin123') => {
  const agent = request.agent(app);
  await agent.post('/api/login').send({ username: u, password: p });
  return agent;
};
const tokenFor = async (u = 'admin', p = 'admin123') =>
  (await request(app).post('/api/auth/token').send({ username: u, password: p })).body.token;
const SECRET = 'x'.repeat(40);

// ---------- Hashing de contraseñas
test('SEC-01 las contraseñas se guardan como hash bcrypt, nunca en texto plano', () => {
  const rows = db.prepare('SELECT password_hash FROM users').all();
  for (const r of rows) {
    expect(r.password_hash).toMatch(/^\$2[aby]\$\d{2}\$/);
    expect(r.password_hash).not.toContain('admin123');
  }
  expect(bcrypt.compareSync('admin123', rows[0].password_hash)).toBe(true);
});

test('SEC-02 un hash con costo antiguo se actualiza al iniciar sesión', async () => {
  db.prepare('UPDATE users SET password_hash = ? WHERE username = ?').run(bcrypt.hashSync('admin123', 4), 'admin');
  process.env.BCRYPT_ROUNDS = '6';
  app = createApp(db);
  await request(app).post('/api/login').send({ username: 'admin', password: 'admin123' });
  const h = db.prepare("SELECT password_hash FROM users WHERE username = 'admin'").get().password_hash;
  expect(bcrypt.getRounds(h)).toBe(6);
  expect(bcrypt.compareSync('admin123', h)).toBe(true);
});

test('SEC-03 el mismo mensaje para usuario inexistente y contraseña incorrecta (sin enumeración de usuarios)', async () => {
  const a = await request(app).post('/api/login').send({ username: 'noexiste', password: 'xxxxxxxxxx' });
  const b = await request(app).post('/api/login').send({ username: 'admin', password: 'xxxxxxxxxx' });
  expect(a.status).toBe(401); expect(b.status).toBe(401);
  expect(a.body).toEqual(b.body);
});

test('SEC-04 cambio de contraseña: valida la actual, aplica la política y guarda un hash nuevo', async () => {
  const a = await login();
  expect((await a.post('/api/password').send({ current_password: 'mal', new_password: 'NuevaClave2026x' })).status).toBe(401);
  expect((await a.post('/api/password').send({ current_password: 'admin123', new_password: 'corta' })).status).toBe(400);
  expect((await a.post('/api/password').send({ current_password: 'admin123', new_password: 'NuevaClave2026x' })).status).toBe(200);
  expect((await request(app).post('/api/login').send({ username: 'admin', password: 'admin123' })).status).toBe(401);
  expect((await request(app).post('/api/login').send({ username: 'admin', password: 'NuevaClave2026x' })).status).toBe(200);
});

test('SEC-05 política de contraseñas', () => {
  expect(checkPassword('Abcdefgh1')).toMatch(/10 caracteres/);
  expect(checkPassword('abcdefghij1')).toMatch(/mayúsculas/);
  expect(checkPassword('Passwordx123')).toMatch(/común/);
  expect(checkPassword('OperadorSeguro9', 'operador')).toMatch(/usuario/);
  expect(checkPassword('Tr3sPerros-Azules')).toBeNull();
});

test('SEC-06 la cookie de sesión es HttpOnly, SameSite=Strict y con nombre propio', async () => {
  const agent = request.agent(app);
  const pre = await agent.get('/api/health'); // no crea sesión: no hay cookie previa
  expect(pre.headers['set-cookie']).toBeUndefined();
  const r = await agent.post('/api/login').send({ username: 'admin', password: 'admin123' });
  const cookie = r.headers['set-cookie'][0];
  expect(cookie).toMatch(/^sm\.sid=/);
  expect(cookie).toMatch(/HttpOnly/i);
  expect(cookie).toMatch(/SameSite=Strict/i);
});

// ---------- JWT
test('SEC-07 JWT: se emite con login válido y da acceso a la API como Bearer', async () => {
  const bad = await request(app).post('/api/auth/token').send({ username: 'admin', password: 'mal' });
  expect(bad.status).toBe(401);
  const t = await request(app).post('/api/auth/token').send({ username: 'admin', password: 'admin123' });
  expect(t.status).toBe(200);
  expect(t.body).toMatchObject({ token_type: 'Bearer', expires_in: 900 });
  expect(t.body.token.split('.')).toHaveLength(3);
  const r = await request(app).get('/api/sensors').set('Authorization', 'Bearer ' + t.body.token);
  expect(r.status).toBe(200);
  expect((await request(app).get('/api/me').set('Authorization', 'Bearer ' + t.body.token)).body.username).toBe('admin');
});

test('SEC-08 JWT: respeta los roles (el operador no puede crear sensores)', async () => {
  const t = await tokenFor('operador', 'operador123');
  const r = await request(app).post('/api/sensors').set('Authorization', 'Bearer ' + t)
    .send({ name: 'X', type: 'humedad', min_value: 1, max_value: 2 });
  expect(r.status).toBe(403);
});

test('SEC-09 JWT: rechaza token alterado, algoritmo none, firma ajena y basura', async () => {
  const t = await tokenFor();
  const [h, p, s] = t.split('.');
  const adminPayload = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url')), role: 'admin', sub: 2 })).toString('base64url');
  const none = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const forged = jwt.sign({ sub: 1, role: 'admin' }, 'otro-secreto-distinto-de-40-caracteres!!').token;
  for (const bad of [`${h}.${adminPayload}.${s}`, `${none}.${p}.`, `${none}.${p}.${s}`, forged, 'abc', ''])
    expect((await request(app).get('/api/sensors').set('Authorization', 'Bearer ' + bad)).status).toBe(401);
});

test('SEC-10 JWT: un token expirado o con otra audiencia no es válido', () => {
  const { token } = jwt.sign({ sub: 1 }, SECRET, { expiresInSec: 60, now: Date.now() - 120000 });
  expect(() => jwt.verify(token, SECRET)).toThrow(/expirado/);
  const ok = jwt.sign({ sub: 1 }, SECRET, { expiresInSec: 60 }).token;
  expect(jwt.verify(ok, SECRET).sub).toBe(1);
  const [h, p] = ok.split('.');
  const body = JSON.parse(Buffer.from(p, 'base64url')); body.aud = 'otro';
  const crypto = require('crypto');
  const p2 = Buffer.from(JSON.stringify(body)).toString('base64url');
  const sig = crypto.createHmac('sha256', SECRET).update(h + '.' + p2).digest('base64url');
  expect(() => jwt.verify(`${h}.${p2}.${sig}`, SECRET)).toThrow(/audiencia/);
});

test('SEC-11 JWT: un token revocado deja de funcionar', async () => {
  const t = await tokenFor();
  expect((await request(app).post('/api/auth/revoke').set('Authorization', 'Bearer ' + t)).status).toBe(200);
  expect((await request(app).get('/api/sensors').set('Authorization', 'Bearer ' + t)).status).toBe(401);
});

test('SEC-12 JWT: si el usuario ya no existe, su token deja de valer', async () => {
  const t = await tokenFor('operador', 'operador123');
  db.prepare("DELETE FROM users WHERE username = 'operador'").run();
  expect((await request(app).get('/api/sensors').set('Authorization', 'Bearer ' + t)).status).toBe(401);
});

// ---------- Variables de entorno
test('SEC-13 producción rechaza secretos ausentes, cortos o de ejemplo', () => {
  expect(validateProduction({ NODE_ENV: 'development' })).toEqual([]);
  const p = validateProduction({ NODE_ENV: 'production', SESSION_SECRET: 'corto', JWT_SECRET: SECRET, EDGE_API_KEY: 'edge-dev-key'.padEnd(40, 'x'),
    ADMIN_PASSWORD: 'admin123' });
  expect(p.join('|')).toMatch(/SESSION_SECRET debe tener/);
  expect(p.join('|')).toMatch(/EDGE_API_KEY usa un valor/);
  expect(p.join('|')).toMatch(/ADMIN_PASSWORD es una contraseña de demostración/);
  expect(p.join('|')).toMatch(/OPERADOR_PASSWORD no está definida/);
  const good = { NODE_ENV: 'production', SESSION_SECRET: 'a'.repeat(40), JWT_SECRET: 'b'.repeat(40), EDGE_API_KEY: 'c'.repeat(40),
    ADMIN_PASSWORD: 'Admin-Segura-2026', OPERADOR_PASSWORD: 'Oper-Segura-2026' };
  expect(validateProduction(good)).toEqual([]);
  expect(validateProduction({ ...good, JWT_SECRET: good.SESSION_SECRET }).join()).toMatch(/distintos/);
});

test('SEC-14 sin JWT_SECRET el servidor no arranca en producción', () => {
  process.env.NODE_ENV = 'production'; process.env.SESSION_SECRET = SECRET; delete process.env.JWT_SECRET;
  expect(() => createApp(db)).toThrow(/JWT_SECRET/);
});

test('SEC-15 loadEnv lee .env sin pisar variables ya definidas', () => {
  const f = path.join(os.tmpdir(), `sm-env-${Date.now()}.env`);
  fs.writeFileSync(f, '# comentario\nSM_TEST_A=uno\nSM_TEST_B="con espacios"\nSM_TEST_C=desde-archivo\n');
  process.env.SM_TEST_C = 'del-sistema';
  expect(loadEnv(f)).toBe(true);
  expect(process.env.SM_TEST_A).toBe('uno');
  expect(process.env.SM_TEST_B).toBe('con espacios');
  expect(process.env.SM_TEST_C).toBe('del-sistema');
  fs.unlinkSync(f);
  expect(loadEnv(f)).toBe(false);
});

// ---------- HTTPS
test('SEC-16 con HTTPS obligatorio, una solicitud insegura que llega por proxy se redirige', async () => {
  app = createApp(db, { forceHttps: true });
  const r = await request(app).get('/api/health').set('X-Forwarded-For', '203.0.113.9').set('Host', 'monitor.example.com');
  expect(r.status).toBe(308);
  expect(r.headers.location).toBe('https://monitor.example.com/api/health');
  const w = await request(app).post('/api/login').set('X-Forwarded-For', '203.0.113.9').send({ username: 'admin', password: 'admin123' });
  expect(w.status).toBe(403);
});

test('SEC-17 detrás de un proxy HTTPS (TRUST_PROXY) se acepta y se envía HSTS; la cookie lleva Secure en producción', async () => {
  Object.assign(process.env, { NODE_ENV: 'production', TRUST_PROXY: '1', SESSION_SECRET: SECRET, JWT_SECRET: 'j'.repeat(40),
    EDGE_API_KEY: 'e'.repeat(40), BCRYPT_ROUNDS: '4' });
  app = createApp(db);
  const r = await request(app).post('/api/login').set('X-Forwarded-Proto', 'https').set('X-Forwarded-For', '203.0.113.9')
    .send({ username: 'admin', password: 'admin123' });
  expect(r.status).toBe(200);
  expect(r.headers['strict-transport-security']).toMatch(/max-age=\d+/);
  expect(r.headers['set-cookie'][0]).toMatch(/; Secure/i);
});

test('SEC-18 la conexión local de la pasarela Edge sigue funcionando con HTTPS obligatorio', async () => {
  app = createApp(db, { forceHttps: true });
  const r = await request(app).get('/api/health');
  expect(r.status).toBe(200);
});

// ---------- Cabeceras, CSRF, límites
test('SEC-19 cabeceras de seguridad y CSP con el hash exacto del script del panel', async () => {
  const r = await request(app).get('/');
  expect(r.headers['x-content-type-options']).toBe('nosniff');
  expect(r.headers['x-frame-options']).toBe('DENY');
  expect(r.headers['referrer-policy']).toBe('no-referrer');
  const csp = r.headers['content-security-policy'];
  expect(csp).toMatch(/default-src 'self'/);
  expect(csp).toMatch(/frame-ancestors 'none'/);
  expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
  const hashes = inlineHashes(path.join(__dirname, '..', 'client', 'index.html'));
  expect(hashes.length).toBeGreaterThan(0);
  for (const h of hashes) expect(csp).toContain(h);
  expect((await request(app).get('/api/health')).headers['cache-control']).toBe('no-store');
});

test('SEC-20 CSRF: una solicitud que modifica datos desde otro origen se rechaza', async () => {
  const a = await login();
  const body = { name: 'CSRF', type: 'humedad', min_value: 1, max_value: 2 };
  expect((await a.post('/api/sensors').set('Origin', 'https://sitio-malo.example').send(body)).status).toBe(403);
  expect((await a.post('/api/sensors').set('Origin', 'http://127.0.0.1').set('Host', '127.0.0.1').send(body)).status).toBe(201);
});

test('SEC-21 cuerpos demasiado grandes se rechazan con 413', async () => {
  const r = await request(app).post('/api/login').send({ username: 'a'.repeat(300000), password: 'x' });
  expect(r.status).toBe(413);
});

test('SEC-22 la ingesta del borde tiene límite de solicitudes y rechaza claves incorrectas', async () => {
  process.env.EDGE_RATE_MAX = '3';
  app = createApp(db);
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await request(app).post('/api/edge/ingest').set('x-edge-key', 'mala').send([])).status);
  expect(codes).toEqual([401, 401, 401, 429, 429]);
});

// ---------- Auditoría
test('SEC-23 la bitácora registra inicios de sesión, cambios y accesos denegados, sin guardar contraseñas', async () => {
  await request(app).post('/api/login').send({ username: 'admin', password: 'clave-incorrecta-123' });
  const a = await login();
  await a.post('/api/sensors').send({ name: 'Auditado', type: 'humedad', min_value: 1, max_value: 2 });
  await a.post('/api/password').send({ current_password: 'admin123', new_password: 'NuevaClave2026x' });
  const rows = (await a.get('/api/audit')).body;
  const acts = rows.map((r) => r.action);
  expect(acts).toEqual(expect.arrayContaining(['login_fallido', 'login_ok', 'sensor_creado', 'password_cambiada']));
  const dump = JSON.stringify(rows);
  for (const secret of ['clave-incorrecta-123', 'NuevaClave2026x', 'admin123']) expect(dump).not.toContain(secret);
});

test('SEC-24 solo el administrador consulta la bitácora', async () => {
  expect((await request(app).get('/api/audit')).status).toBe(401);
  const o = await login('operador', 'operador123');
  expect((await o.get('/api/audit')).status).toBe(403);
});

test('SEC-25 la bitácora purga registros más viejos que AUDIT_RETENTION_DAYS', () => {
  db.prepare("INSERT INTO audit_log (action, created_at) VALUES ('vieja', '2000-01-01T00:00:00.000Z')").run();
  db.prepare("INSERT INTO audit_log (action) VALUES ('reciente')").run();
  const file = path.join(os.tmpdir(), `sm-audit-${Date.now()}.db`);
  const d2 = openDb(file);
  d2.prepare("INSERT INTO audit_log (action, created_at) VALUES ('vieja', '2000-01-01T00:00:00.000Z')").run();
  d2.close();
  const d3 = openDb(file);
  expect(d3.prepare("SELECT COUNT(*) c FROM audit_log WHERE action = 'vieja'").get().c).toBe(0);
  d3.close(); fs.unlinkSync(file);
});

test('SEC-26 la CSP calcula el hash igual con saltos de línea CRLF (como los normaliza el navegador)', () => {
  const crypto = require('crypto');
  const f = path.join(os.tmpdir(), `sm-crlf-${Date.now()}.html`);
  const js = 'const a = 1;\nconst b = 2;\n';
  fs.writeFileSync(f, `<html><script>${js.replace(/\n/g, '\r\n')}</script></html>`);
  const expected = "'sha256-" + crypto.createHash('sha256').update(js).digest('base64') + "'";
  expect(inlineHashes(f)).toEqual([expected]);
  fs.unlinkSync(f);
});
