const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const path = require('path');
const crypto = require('crypto');
const { bcryptRounds, isProd } = require('./config');
const jwt = require('./jwt');
const { securityHeaders, httpsRedirect, sameOrigin, rateLimit, checkPassword, audit } = require('./security');

const UNITS = { temperatura: '°C', humedad: '%', consumo: 'W', presion: 'hPa' };

function parseSensor(b = {}) {
  const name = String(b.name || '').trim();
  const min = Number(b.min_value);
  const max = Number(b.max_value);
  if (!name) return { error: 'El nombre es obligatorio' };
  if (!UNITS[b.type]) return { error: 'Tipo inválido: usa ' + Object.keys(UNITS).join(', ') };
  if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max)
    return { error: 'El umbral mínimo debe ser menor que el máximo' };
  return { values: [name, b.type, UNITS[b.type], min, max, b.active === false ? 0 : 1] };
}

const since = (minutes) => (minutes > 0 ? new Date(Date.now() - minutes * 60000).toISOString() : null);

// CSV correcto: comillas dobles escapadas como "" y protección contra fórmulas (=, +, -, @) en textos.
const cell = (v) => {
  let s = String(v ?? '');
  if (typeof v === 'string' && /^[=+\-@]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const csv = (cols, rows) =>
  [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n');

function createApp(db, opts = {}) {
  const secret = process.env.SESSION_SECRET;
  if (!secret && process.env.NODE_ENV === 'production')
    throw new Error('Define SESSION_SECRET antes de iniciar en producción');
  const app = express();
  app.disable('x-powered-by');
  // R2U4: detrás de un proxy/hosting con HTTPS, TRUST_PROXY=1 permite saber si la conexión original era segura.
  const tp = process.env.TRUST_PROXY;
  if (tp) app.set('trust proxy', /^\d+$/.test(tp) ? Number(tp) : tp === 'true' ? true : tp);
  const forceHttps = opts.forceHttps ?? (process.env.FORCE_HTTPS ? process.env.FORCE_HTTPS === '1' : isProd());
  const jwtSecret = jwt.secretOf();
  const rounds = bcryptRounds();
  const dummyHash = bcrypt.hashSync('contraseña-inexistente', rounds); // iguala el tiempo de respuesta si el usuario no existe
  app.use(securityHeaders({ htmlFile: path.join(__dirname, '..', 'client', 'index.html'), hsts: forceHttps }));
  if (forceHttps) app.use(httpsRedirect());
  app.use(express.json({ limit: process.env.JSON_LIMIT || '256kb' }));
  app.use(sameOrigin());
  app.use('/api/', rateLimit({ max: Number(process.env.API_RATE_MAX) || 600, message: 'Demasiadas solicitudes. Espera un momento.' }));
  app.use(session({
    name: 'sm.sid', secret: secret || 'solo-para-desarrollo',
    resave: false, saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'strict', secure: isProd() ? true : 'auto', maxAge: 8 * 60 * 60 * 1000 },
  }));
  app.use(express.static(path.join(__dirname, '..', 'client')));
  app.use('/vendor', express.static(path.join(__dirname, '..', 'node_modules', 'chart.js', 'dist')));

  // R2U4: se acepta la sesión (cookie) o un JWT en la cabecera "Authorization: Bearer <token>".
  const revoked = new Map(); // jti -> exp (segundos). Lista de tokens revocados antes de expirar.
  const bearerUser = (req) => {
    const m = /^Bearer (\S+)$/.exec(req.get('authorization') || '');
    if (!m) return null;
    try {
      const c = jwt.verify(m[1], jwtSecret);
      if (revoked.has(c.jti)) return null;
      const u = db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(c.sub); // el usuario debe seguir existiendo
      return u ? { ...u, jti: c.jti, exp: c.exp, via: 'jwt' } : null;
    } catch { return null; }
  };
  const auth = (req, res, next) => {
    req.user = req.session.user || bearerUser(req);
    req.user ? next() : res.status(401).json({ error: 'Inicia sesión para continuar' });
  };
  const admin = (req, res, next) =>
    (req.user || req.session.user)?.role === 'admin' ? next() : res.status(403).json({ error: 'Solo el administrador puede hacer esto' });

  // --- Autenticación (HU-01) con límite de intentos fallidos por IP
  const attempts = new Map();
  const MAX_ATTEMPTS = 5, LOCK_MS = 15 * 60 * 1000;
  const isLocked = (ip) => {
    const a = attempts.get(ip);
    if (!a) return false;
    if (Date.now() > a.until) { attempts.delete(ip); return false; }
    return a.n >= MAX_ATTEMPTS;
  };
  const registerFail = (ip) => {
    const a = attempts.get(ip) || { n: 0 };
    attempts.set(ip, { n: a.n + 1, until: Date.now() + LOCK_MS });
  };
  // Verifica usuario y contraseña con límite de intentos; devuelve el usuario o responde el error.
  const authenticate = (req, res) => {
    if (isLocked(req.ip)) {
      audit(db, req, 'login_bloqueado', { user: { username: String(req.body?.username || '').slice(0, 50) } });
      res.status(429).json({ error: 'Demasiados intentos fallidos. Espera unos minutos.' });
      return null;
    }
    const { username, password } = req.body || {};
    const u = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username || ''));
    const ok = bcrypt.compareSync(String(password || ''), u ? u.password_hash : dummyHash) && !!u;
    if (!ok) {
      registerFail(req.ip);
      audit(db, req, 'login_fallido', { user: { username: String(username || '').slice(0, 50) } });
      res.status(401).json({ error: 'Usuario o contraseña incorrectos' });
      return null;
    }
    attempts.delete(req.ip);
    if (bcrypt.getRounds(u.password_hash) < rounds) // actualiza hashes antiguos al costo actual sin que el usuario lo note
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(String(password), rounds), u.id);
    return u;
  };
  app.post('/api/login', (req, res) => {
    const u = authenticate(req, res);
    if (!u) return;
    // Nueva sesión tras autenticar: evita la fijación de sesión (session fixation).
    req.session.regenerate((err) => {
      if (err) return res.status(500).json({ error: 'Error interno. Intenta de nuevo en unos minutos.' });
      req.session.user = { id: u.id, username: u.username, role: u.role };
      audit(db, req, 'login_ok', { user: req.session.user });
      res.json(req.session.user);
    });
  });
  app.post('/api/logout', (req, res) => {
    audit(db, req, 'logout');
    req.session.destroy(() => res.clearCookie('sm.sid').json({ ok: true }));
  });
  app.get('/api/me', auth, (req, res) => res.json({ id: req.user.id, username: req.user.username, role: req.user.role }));

  // --- R2U4 · JWT: emisión y revocación de tokens de acceso para clientes de la API (vencen en JWT_TTL_MIN, 15 min por defecto)
  app.post('/api/auth/token', (req, res) => {
    const u = authenticate(req, res);
    if (!u) return;
    const ttl = (Number(process.env.JWT_TTL_MIN) || 15) * 60;
    const { token, payload } = jwt.sign({ sub: u.id, username: u.username, role: u.role }, jwtSecret, { expiresInSec: ttl });
    audit(db, req, 'token_emitido', { user: u, detail: 'jti=' + payload.jti });
    res.json({ token, token_type: 'Bearer', expires_in: ttl });
  });
  app.post('/api/auth/revoke', auth, (req, res) => {
    if (req.user.via !== 'jwt') return res.status(400).json({ error: 'Usa el token (Authorization: Bearer) que quieres revocar' });
    revoked.set(req.user.jti, req.user.exp);
    for (const [j, exp] of revoked) if (exp <= Date.now() / 1000) revoked.delete(j);
    audit(db, req, 'token_revocado', { detail: 'jti=' + req.user.jti });
    res.json({ ok: true });
  });

  // --- R2U4 · Cambio de contraseña (hash bcrypt + política de contraseñas) y consulta de la bitácora de auditoría
  app.post('/api/password', auth, (req, res) => {
    if (isLocked(req.ip)) return res.status(429).json({ error: 'Demasiados intentos fallidos. Espera unos minutos.' });
    const { current_password, new_password } = req.body || {};
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!u || !bcrypt.compareSync(String(current_password || ''), u.password_hash)) {
      registerFail(req.ip);
      audit(db, req, 'password_cambio_fallido');
      return res.status(401).json({ error: 'La contraseña actual es incorrecta' });
    }
    const problem = checkPassword(new_password, u.username);
    if (problem) return res.status(400).json({ error: problem });
    if (new_password === current_password) return res.status(400).json({ error: 'La nueva contraseña debe ser distinta a la actual' });
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(new_password, rounds), u.id);
    attempts.delete(req.ip);
    audit(db, req, 'password_cambiada');
    res.json({ ok: true });
  });
  app.get('/api/audit', auth, admin, (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 100, 1), 500);
    const rows = req.query.action
      ? db.prepare('SELECT * FROM audit_log WHERE action = ? ORDER BY id DESC LIMIT ?').all(String(req.query.action), limit)
      : db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit);
    res.json(rows);
  });

  // Salud del servicio: lo usa el hosting para saber si debe reiniciar o dejar de enviar tráfico.
  app.get('/api/health', (req, res) => {
    try {
      db.prepare('SELECT 1').get();
      res.json({ status: 'ok', db: 'ok', uptime_s: Math.round(process.uptime()) });
    } catch {
      res.status(503).json({ status: 'degraded', db: 'error' });
    }
  });

  // --- Sensores y umbrales (HU-02, HU-07)
  app.get('/api/sensors', auth, (req, res) => res.json(db.prepare('SELECT * FROM sensors ORDER BY id').all()));

  app.post('/api/sensors', auth, admin, (req, res) => {
    const { values, error } = parseSensor(req.body);
    if (error) return res.status(400).json({ error });
    const info = db.prepare(
      'INSERT INTO sensors (name, type, unit, min_value, max_value, active) VALUES (?,?,?,?,?,?)').run(...values);
    audit(db, req, 'sensor_creado', { detail: `id=${info.lastInsertRowid}` });
    res.status(201).json(db.prepare('SELECT * FROM sensors WHERE id = ?').get(info.lastInsertRowid));
  });

  app.put('/api/sensors/:id', auth, admin, (req, res) => {
    const { values, error } = parseSensor(req.body);
    if (error) return res.status(400).json({ error });
    const info = db.prepare(
      'UPDATE sensors SET name=?, type=?, unit=?, min_value=?, max_value=?, active=? WHERE id=?').run(...values, req.params.id);
    if (!info.changes) return res.status(404).json({ error: 'Sensor no encontrado' });
    audit(db, req, 'sensor_modificado', { detail: `id=${req.params.id}` });
    res.json(db.prepare('SELECT * FROM sensors WHERE id = ?').get(req.params.id));
  });

  app.delete('/api/sensors/:id', auth, admin, (req, res) => {
    const info = db.prepare('DELETE FROM sensors WHERE id = ?').run(req.params.id);
    if (!info.changes) return res.status(404).json({ error: 'Sensor no encontrado' });
    audit(db, req, 'sensor_eliminado', { detail: `id=${req.params.id}` });
    res.json({ ok: true });
  });

  // --- Lecturas, rango de tiempo y estadísticas (HU-04, HU-05, HU-06, HU-11, HU-14)
  app.get('/api/readings/latest', auth, (req, res) =>
    res.json(db.prepare(`
      SELECT s.*, r.value, r.created_at AS read_at FROM sensors s
      LEFT JOIN readings r ON r.id = (SELECT MAX(id) FROM readings WHERE sensor_id = s.id)
      ORDER BY s.id`).all()));

  app.get('/api/readings', auth, (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 50, 1), 500);
    const sid = parseInt(req.query.sensor_id);
    const from = since(Number(req.query.minutes));
    const w = [], p = [];
    if (Number.isInteger(sid)) { w.push('sensor_id = ?'); p.push(sid); }
    if (from) { w.push('created_at >= ?'); p.push(from); }
    const rows = db.prepare(
      `SELECT * FROM readings ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`).all(...p, limit);
    res.json(rows.reverse());
  });

  app.get('/api/sensors/:id/stats', auth, (req, res) => {
    const from = since(Number(req.query.minutes));
    res.json(db.prepare(
      `SELECT COUNT(*) AS n, ROUND(AVG(value), 2) AS avg, MIN(value) AS min, MAX(value) AS max
       FROM readings WHERE sensor_id = ? ${from ? 'AND created_at >= ?' : ''}`).get(...[req.params.id, from].filter(Boolean)));
  });

  // --- Eventos (HU-08, HU-09) y exportación CSV (HU-13)
  const eventRows = (q, limit) => {
    const w = [], p = [];
    if (q.sensor_id) { w.push('e.sensor_id = ?'); p.push(q.sensor_id); }
    if (q.severity) { w.push('e.severity = ?'); p.push(q.severity); }
    if (q.from) { w.push('e.created_at >= ?'); p.push(q.from); }
    if (q.to) { w.push('e.created_at <= ?'); p.push(q.to + 'T23:59:59.999Z'); }
    return db.prepare(`SELECT e.*, s.name AS sensor_name, s.unit FROM events e JOIN sensors s ON s.id = e.sensor_id
      ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY e.id DESC LIMIT ?`).all(...p, limit);
  };
  app.get('/api/events', auth, (req, res) =>
    res.json(eventRows(req.query, Math.min(parseInt(req.query.limit) || 100, 1000))));

  app.get('/api/export/:kind', auth, (req, res) => {
    const kind = req.params.kind.replace('.csv', '');
    let body;
    if (kind === 'events')
      body = csv(['id', 'sensor_name', 'value', 'limit_type', 'threshold', 'severity', 'created_at'], eventRows(req.query, 10000));
    else if (kind === 'readings')
      body = csv(['id', 'sensor_id', 'value', 'created_at'],
        db.prepare('SELECT * FROM readings ORDER BY id DESC LIMIT 10000').all());
    else return res.status(404).json({ error: 'Exportación no disponible' });
    audit(db, req, 'exportacion_csv', { detail: kind });
    res.type('text/csv').attachment(`${kind}.csv`).send(body);
  });

  // --- Tecnología emergente: Edge (simulada). La pasarela de borde envía lotes a esta ruta.
  const edgeKey = process.env.EDGE_API_KEY || (process.env.NODE_ENV === 'production' ? null : 'edge-dev-key');
  const sameKey = (a) => {
    if (!edgeKey || typeof a !== 'string') return false;
    const x = Buffer.from(a), y = Buffer.from(edgeKey);
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  };
  app.post('/api/edge/ingest', rateLimit({ max: Number(process.env.EDGE_RATE_MAX) || 120, message: 'Demasiados envíos del borde' }), (req, res) => {
    if (!edgeKey) return res.status(503).json({ error: 'Ingesta de borde desactivada: define EDGE_API_KEY' });
    if (!sameKey(req.get('x-edge-key'))) { audit(db, req, 'edge_clave_invalida'); return res.status(401).json({ error: 'Clave de borde inválida' }); }
    const msgs = req.body;
    if (!Array.isArray(msgs) || msgs.length > 1000) return res.status(400).json({ error: 'Se espera un arreglo de hasta 1000 mensajes' });
    const ids = new Set(db.prepare('SELECT id FROM sensors').all().map((s) => s.id));
    const insR = db.prepare('INSERT INTO readings (sensor_id, value, created_at) VALUES (?,?,?)');
    const insE = db.prepare('INSERT INTO events (sensor_id, value, limit_type, threshold, severity, created_at) VALUES (?,?,?,?,?,?)');
    let accepted = 0, rejected = 0;
    db.transaction(() => {
      for (const m of msgs) {
        const ts = new Date(m?.ts);
        if (!ids.has(m?.sensor_id) || !Number.isFinite(m?.value) || Number.isNaN(ts.getTime())) { rejected++; continue; }
        if (m.type === 'reading') insR.run(m.sensor_id, m.value, ts.toISOString());
        else if (m.type === 'event' && ['advertencia', 'crítica'].includes(m.severity)
          && ['máximo', 'mínimo'].includes(m.limit_type) && Number.isFinite(m.threshold))
          insE.run(m.sensor_id, m.value, m.limit_type, m.threshold, m.severity, ts.toISOString());
        else { rejected++; continue; }
        accepted++;
      }
    })();
    res.json({ accepted, rejected });
  });
  app.get('/api/edge/status', auth, (req, res) => res.json(opts.edge ? opts.edge.status() : { enabled: false }));
  app.post('/api/edge/link', auth, admin, (req, res) => {
    if (!opts.edge) return res.status(404).json({ error: 'El modo Edge no está activo' });
    opts.edge.setLink(req.body?.up !== false);
    audit(db, req, 'edge_enlace', { detail: req.body?.up === false ? 'cortado' : 'restablecido' });
    res.json(opts.edge.status());
  });

  // Manejo central de errores: nunca se muestran detalles internos al usuario.
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err.type === 'entity.parse.failed')
      return res.status(400).json({ error: 'El cuerpo de la solicitud no es un JSON válido' });
    if (err.type === 'entity.too.large')
      return res.status(413).json({ error: 'La solicitud es demasiado grande' });
    console.error('Error no controlado:', err.message);
    res.status(500).json({ error: 'Error interno. Intenta de nuevo en unos minutos.' });
  });

  return app;
}

module.exports = { createApp };
