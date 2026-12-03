// Mide latencia (media, p50, p95, p99) y rendimiento de la API en este equipo.
const { openDb } = require('../server/db');
const { createApp } = require('../server/app');
const { tick } = require('../server/simulator');
process.env.API_RATE_MAX = process.env.API_RATE_MAX || '10000000'; // R2U4: el benchmark mide la API sin el límite de solicitudes por IP

(async () => {
  const db = openDb(':memory:');
  for (let i = 0; i < 400; i++) tick(db);
  const srv = createApp(db).listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin123' }) });
  const cookie = r.headers.get('set-cookie').split(';')[0];
  const get = (p) => fetch(base + p, { headers: { cookie } }).then((x) => x.text());
  const pct = (a, p) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))];
  for (const path of ['/api/readings/latest', '/api/readings?sensor_id=1&limit=300&minutes=60']) {
    for (let i = 0; i < 50; i++) await get(path);
    const t = [];
    for (let i = 0; i < 500; i++) { const s = performance.now(); await get(path); t.push(performance.now() - s); }
    const media = t.reduce((a, b) => a + b, 0) / t.length;
    console.log(path, `media ${media.toFixed(2)} p50 ${pct(t, .5).toFixed(2)} p95 ${pct(t, .95).toFixed(2)} p99 ${pct(t, .99).toFixed(2)} máx ${Math.max(...t).toFixed(2)} ms`);
  }
  let ok = 0, err = 0;
  const end = Date.now() + 5000;
  await Promise.all(Array.from({ length: 20 }, async () => {
    while (Date.now() < end) {
      try { const x = await fetch(base + '/api/readings/latest', { headers: { cookie } }); await x.text(); x.ok ? ok++ : err++; }
      catch { err++; }
    }
  }));
  console.log(`Rendimiento con 20 clientes en 5 s: ${(ok / 5).toFixed(0)} solicitudes/s (${ok} correctas, ${err} errores)`);
  srv.close();
})();
