const { openDb } = require('./db');
const { createApp } = require('./app');
const { start } = require('./simulator');
const { EdgeGateway } = require('./edge');

const db = openDb();
const port = process.env.PORT || 3000;
const edgeKey = process.env.EDGE_API_KEY || 'edge-dev-key';

// Modo Edge (simulado): la pasarela produce los datos y los envía a la nube por HTTP.
const edge = process.env.EDGE_MODE === '1' ? new EdgeGateway({
  getSensors: () => db.prepare('SELECT * FROM sensors WHERE active = 1').all(),
  transport: async (batch) => {
    const r = await fetch(`http://127.0.0.1:${port}/api/edge/ingest`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-edge-key': edgeKey }, body: JSON.stringify(batch) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
  },
}) : null;

const server = createApp(db, { edge }).listen(port, () => console.log(`SmartMonitor en http://localhost:${port}${edge ? ' (modo Edge simulado)' : ''}`));
const stopSource = edge ? edge.start() : start(db, Number(process.env.SIM_INTERVAL_MS) || 3000);

// Apagado ordenado: detiene la fuente de datos, termina solicitudes en curso y cierra la base.
function shutdown(signal) {
  console.log(`${signal} recibido: cerrando de forma ordenada...`);
  stopSource();
  server.close(() => { try { db.close(); } catch { /* ya cerrada */ } process.exit(0); });
  setTimeout(() => process.exit(1), 5000).unref();
}
['SIGINT', 'SIGTERM'].forEach((s) => process.on(s, () => shutdown(s)));
process.on('unhandledRejection', (e) => console.error('Promesa rechazada sin manejar:', e));
