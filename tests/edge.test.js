const request = require('supertest');
const { openDb } = require('../server/db');
const { createApp } = require('../server/app');
const { EdgeGateway } = require('../server/edge');

const wide = [{ id: 1, type: 'temperatura', min_value: -1000, max_value: 1000 },
  { id: 2, type: 'humedad', min_value: -1000, max_value: 1000 }, { id: 3, type: 'consumo', min_value: -1000, max_value: 1000 }];
let t, sent;
const make = (sensors = wide, extra = {}) => {
  t = 1_700_000_000_000; sent = [];
  return new EdgeGateway({ getSensors: () => sensors, transport: async (b) => { sent.push(...b); }, now: () => t, ...extra });
};
const run = (gw, cycles) => { for (let i = 0; i < cycles; i++) { t += 500; gw.sample(); } };

test('EDGE-01 el borde resume las muestras y reduce los datos enviados', () => {
  const gw = make();
  run(gw, 20); // 2 ventanas de 5 s
  const s = gw.status();
  expect(s.rawSamples).toBe(60);
  expect(s.producedMessages).toBe(6);
  expect(s.reductionPct).toBeGreaterThan(70);
});

test('EDGE-02 la alerta se genera en el borde en el mismo ciclo de muestreo', () => {
  const gw = make([{ id: 1, type: 'temperatura', min_value: 0, max_value: 1 }]);
  run(gw, 1);
  expect(gw.outbox).toHaveLength(1);
  expect(gw.outbox[0]).toMatchObject({ type: 'event', severity: 'crítica', limit_type: 'máximo' });
});

test('EDGE-03 sin enlace guarda los mensajes y los reenvía al volver, sin pérdidas', async () => {
  const gw = make();
  gw.setLink(false);
  run(gw, 40);
  expect(await gw.flush()).toBe(false);
  const guardados = gw.outbox.length;
  expect(guardados).toBe(12);
  gw.setLink(true);
  expect(await gw.flush()).toBe(true);
  expect(sent).toHaveLength(guardados);
  expect(gw.status().dropped).toBe(0);
});

test('EDGE-04 si el búfer se llena descarta lo más antiguo y lo cuenta', () => {
  const gw = make(wide, { maxBuffer: 5 });
  gw.setLink(false);
  run(gw, 40);
  expect(gw.outbox).toHaveLength(5);
  expect(gw.status().dropped).toBe(7);
});

test('EDGE-05 la nube acepta lotes válidos con su hora original y rechaza los inválidos', async () => {
  const db = openDb(':memory:');
  const app = createApp(db);
  const ts = '2026-12-01T10:00:00.000Z';
  const lote = [
    { type: 'reading', sensor_id: 1, value: 21.5, ts },
    { type: 'event', sensor_id: 1, value: 30, limit_type: 'máximo', threshold: 27, severity: 'crítica', ts },
    { type: 'reading', sensor_id: 999, value: 1, ts },
  ];
  const mala = await request(app).post('/api/edge/ingest').set('x-edge-key', 'otra').send(lote);
  expect(mala.status).toBe(401);
  const r = await request(app).post('/api/edge/ingest').set('x-edge-key', 'edge-dev-key').send(lote);
  expect(r.body).toEqual({ accepted: 2, rejected: 1 });
  expect(db.prepare('SELECT created_at FROM readings').get().created_at).toBe(ts);
  expect(db.prepare('SELECT COUNT(*) c FROM events').get().c).toBe(1);
});

test('EDGE-06 el estado del borde y el corte de enlace funcionan con permisos', async () => {
  const db = openDb(':memory:');
  const gw = make();
  const app = createApp(db, { edge: gw });
  const a = request.agent(app);
  await a.post('/api/login').send({ username: 'admin', password: 'admin123' });
  expect((await a.get('/api/edge/status')).body.link).toBe('conectado');
  expect((await a.post('/api/edge/link').send({ up: false })).body.link).toBe('sin enlace');
  const o = request.agent(app);
  await o.post('/api/login').send({ username: 'operador', password: 'operador123' });
  expect((await o.post('/api/edge/link').send({ up: true })).status).toBe(403);
  const sinEdge = request.agent(createApp(openDb(':memory:')));
  await sinEdge.post('/api/login').send({ username: 'admin', password: 'admin123' });
  expect((await sinEdge.get('/api/edge/status')).body.enabled).toBe(false);
});
