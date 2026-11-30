const request = require('supertest');
const { openDb } = require('../server/db');
const { createApp } = require('../server/app');
const { tick, purge } = require('../server/simulator');

let db, app;
beforeEach(() => { db = openDb(':memory:'); app = createApp(db); });

const login = async (u, p) => {
  const agent = request.agent(app);
  await agent.post('/api/login').send({ username: u, password: p });
  return agent;
};
const sensor = { name: 'Presión caldera', type: 'presion', min_value: 1000, max_value: 1030 };

test('rechaza credenciales incorrectas', async () => {
  const r = await request(app).post('/api/login').send({ username: 'admin', password: 'mal' });
  expect(r.status).toBe(401);
});

test('las rutas protegidas exigen sesión', async () => {
  expect((await request(app).get('/api/sensors')).status).toBe(401);
});

test('el administrador crea, edita umbrales y elimina sensores', async () => {
  const a = await login('admin', 'admin123');
  const created = await a.post('/api/sensors').send(sensor);
  expect(created.status).toBe(201);
  expect(created.body.unit).toBe('hPa');
  const upd = await a.put(`/api/sensors/${created.body.id}`).send({ ...sensor, min_value: 990, max_value: 1040 });
  expect(upd.body.max_value).toBe(1040);
  expect((await a.delete(`/api/sensors/${created.body.id}`)).status).toBe(200);
});

test('el operador no puede crear sensores', async () => {
  const o = await login('operador', 'operador123');
  expect((await o.post('/api/sensors').send(sensor)).status).toBe(403);
});

test('valida umbrales incorrectos', async () => {
  const a = await login('admin', 'admin123');
  const r = await a.post('/api/sensors').send({ ...sensor, min_value: 50, max_value: 10 });
  expect(r.status).toBe(400);
});

test('el simulador guarda una lectura por sensor activo', async () => {
  const n = tick(db);
  const a = await login('admin', 'admin123');
  const r = await a.get('/api/readings?limit=100');
  expect(r.body).toHaveLength(n);
});

test('una lectura dentro del rango no genera eventos', async () => {
  tick(db);
  const a = await login('admin', 'admin123');
  expect((await a.get('/api/events')).body).toHaveLength(0);
});

test('una lectura fuera de rango genera un evento filtrable por severidad', async () => {
  const a = await login('admin', 'admin123');
  await a.post('/api/sensors').send({ name: 'Temp estricta', type: 'temperatura', min_value: 0, max_value: 1 });
  tick(db);
  const todos = await a.get('/api/events');
  expect(todos.body).toHaveLength(1);
  expect(todos.body[0].severity).toBe('crítica');
  expect((await a.get('/api/events?severity=advertencia')).body).toHaveLength(0);
});

test('devuelve estadísticas y filtra lecturas por rango de tiempo', async () => {
  tick(db);
  const a = await login('admin', 'admin123');
  const st = await a.get('/api/sensors/1/stats?minutes=60');
  expect(st.body.n).toBe(1);
  expect((await a.get('/api/readings?sensor_id=1&minutes=60')).body).toHaveLength(1);
});

test('la exportación CSV incluye encabezados aunque no haya datos', async () => {
  const a = await login('operador', 'operador123');
  const r = await a.get('/api/export/events.csv');
  expect(r.status).toBe(200);
  expect(r.text.startsWith('id,sensor_name,value')).toBe(true);
});

test('el operador no puede editar ni eliminar sensores', async () => {
  const o = await login('operador', 'operador123');
  expect((await o.put('/api/sensors/1').send(sensor)).status).toBe(403);
  expect((await o.delete('/api/sensors/1')).status).toBe(403);
});

test('el CSV escapa comillas y neutraliza fórmulas', async () => {
  const a = await login('admin', 'admin123');
  await a.post('/api/sensors').send({ name: '=HYPERLINK("x")', type: 'temperatura', min_value: 0, max_value: 1 });
  tick(db);
  const r = await a.get('/api/export/events.csv');
  expect(r.text).toContain('"\'=HYPERLINK(""x"")"');
});

test('bloquea el inicio de sesión tras 5 intentos fallidos', async () => {
  for (let i = 0; i < 5; i++) await request(app).post('/api/login').send({ username: 'admin', password: 'mal' });
  const r = await request(app).post('/api/login').send({ username: 'admin', password: 'admin123' });
  expect(r.status).toBe(429);
});

test('la purga elimina solo lecturas antiguas', () => {
  tick(db);
  db.prepare("INSERT INTO readings (sensor_id, value, created_at) VALUES (1, 1, '2000-01-01T00:00:00.000Z')").run();
  expect(purge(db, 7)).toBe(1);
  expect(db.prepare('SELECT COUNT(*) c FROM readings').get().c).toBe(3);
});

test('no revela la tecnología del servidor en las cabeceras', async () => {
  const r = await request(app).get('/');
  expect(r.headers['x-powered-by']).toBeUndefined();
});
