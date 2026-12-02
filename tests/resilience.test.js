const request = require('supertest');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openDb } = require('../server/db');
const { createApp } = require('../server/app');
const { tick, safeTick } = require('../server/simulator');

let db, app;
beforeEach(() => {
  db = openDb(':memory:'); app = createApp(db);
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const loginAgent = async () => {
  const a = request.agent(app);
  await a.post('/api/login').send({ username: 'admin', password: 'admin123' });
  return a;
};

test('RES-01 /api/health responde ok con la base disponible', async () => {
  const r = await request(app).get('/api/health');
  expect(r.status).toBe(200);
  expect(r.body.db).toBe('ok');
});

test('RES-02 si la base falla, /api/health responde 503 y el servidor sigue vivo', async () => {
  db.close();
  expect((await request(app).get('/api/health')).status).toBe(503);
  expect((await request(app).get('/api/health')).status).toBe(503);
});

test('RES-03 un error de base de datos devuelve JSON sin detalles internos', async () => {
  const a = await loginAgent();
  db.close();
  const r = await a.get('/api/sensors');
  expect(r.status).toBe(500);
  expect(r.headers['content-type']).toMatch(/json/);
  expect(JSON.stringify(r.body)).not.toMatch(/node_modules|SQLITE| at /i);
});

test('RES-04 el simulador no tumba el proceso si la base falla', () => {
  db.close();
  expect(() => safeTick(db)).not.toThrow();
  expect(safeTick(db)).toBe(false);
});

test('RES-05 se puede respaldar y restaurar la base sin perder datos', async () => {
  const a = await loginAgent();
  await a.post('/api/sensors').send({ name: 'Respaldo prueba', type: 'presion', min_value: 1000, max_value: 1030 });
  tick(db);
  const file = path.join(os.tmpdir(), `sm-backup-${Date.now()}.db`);
  await db.backup(file);
  const restored = openDb(file);
  expect(restored.prepare("SELECT COUNT(*) c FROM sensors WHERE name = 'Respaldo prueba'").get().c).toBe(1);
  expect(restored.prepare('SELECT COUNT(*) c FROM readings').get().c).toBeGreaterThan(0);
  restored.close();
  fs.unlinkSync(file);
});

test('RES-06 un cuerpo JSON mal formado devuelve 400 en JSON', async () => {
  const r = await request(app).post('/api/login').set('Content-Type', 'application/json').send('{"username":');
  expect(r.status).toBe(400);
  expect(r.headers['content-type']).toMatch(/json/);
});
