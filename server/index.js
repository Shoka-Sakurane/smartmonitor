const { openDb } = require('./db');
const { createApp } = require('./app');
const { start } = require('./simulator');

const db = openDb();
const port = process.env.PORT || 3000;
const server = createApp(db).listen(port, () => console.log(`SmartMonitor en http://localhost:${port}`));
const stopSimulator = start(db, Number(process.env.SIM_INTERVAL_MS) || 3000);

// Apagado ordenado: detiene el simulador, termina solicitudes en curso y cierra la base.
function shutdown(signal) {
  console.log(`${signal} recibido: cerrando de forma ordenada...`);
  stopSimulator();
  server.close(() => { try { db.close(); } catch { /* ya cerrada */ } process.exit(0); });
  setTimeout(() => process.exit(1), 5000).unref();
}
['SIGINT', 'SIGTERM'].forEach((s) => process.on(s, () => shutdown(s)));
process.on('unhandledRejection', (e) => console.error('Promesa rechazada sin manejar:', e));
