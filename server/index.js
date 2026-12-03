// R2U4: primero se cargan las variables de entorno (.env) y se valida que producción no use secretos débiles.
const { loadEnv, assertProductionConfig } = require('./config');
loadEnv();
assertProductionConfig();

const fs = require('fs');
const http = require('http');
const https = require('https');
const { openDb } = require('./db');
const { createApp } = require('./app');
const { start } = require('./simulator');
const { EdgeGateway } = require('./edge');

const db = openDb();
const port = process.env.PORT || 3000;
const edgeKey = process.env.EDGE_API_KEY || 'edge-dev-key';
// HTTPS nativo: con TLS_CERT_FILE y TLS_KEY_FILE el servidor escucha en HTTPS (genera un certificado de prueba con `npm run gen-cert`).
const tls = process.env.TLS_CERT_FILE && process.env.TLS_KEY_FILE
  ? { cert: fs.readFileSync(process.env.TLS_CERT_FILE), key: fs.readFileSync(process.env.TLS_KEY_FILE), minVersion: 'TLSv1.2' } : null;

// Envío HTTPS de la pasarela hacia la propia nube: confía solo en el certificado del servidor.
const postHttps = (batch) => new Promise((resolve, reject) => {
  const body = JSON.stringify(batch);
  const r = https.request({ host: '127.0.0.1', port, path: '/api/edge/ingest', method: 'POST', ca: tls.cert, servername: 'localhost',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'x-edge-key': edgeKey } },
  (res) => { res.resume(); res.statusCode < 300 ? resolve() : reject(new Error('HTTP ' + res.statusCode)); });
  r.on('error', reject); r.end(body);
});

// Modo Edge (simulado): la pasarela produce los datos y los envía a la nube por HTTP.
const edge = process.env.EDGE_MODE === '1' ? new EdgeGateway({
  getSensors: () => db.prepare('SELECT * FROM sensors WHERE active = 1').all(),
  transport: async (batch) => {
    if (tls) return postHttps(batch);
    const r = await fetch(`http://127.0.0.1:${port}/api/edge/ingest`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-edge-key': edgeKey }, body: JSON.stringify(batch) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
  },
}) : null;

const app = createApp(db, { edge });
const server = (tls ? https.createServer(tls, app) : http.createServer(app))
  .listen(port, () => console.log(`SmartMonitor en ${tls ? 'https' : 'http'}://localhost:${port}${edge ? ' (modo Edge simulado)' : ''}`));
// Con HTTPS, un puerto HTTP opcional (HTTP_REDIRECT_PORT) solo redirige hacia la versión segura.
const redirect = tls && process.env.HTTP_REDIRECT_PORT ? http.createServer((req, res) => {
  const host = (req.headers.host || 'localhost').replace(/:\d+$/, '');
  res.writeHead(308, { Location: `https://${host}${port === 443 ? '' : ':' + port}${req.url}` }).end();
}).listen(process.env.HTTP_REDIRECT_PORT) : null;
const stopSource = edge ? edge.start() : start(db, Number(process.env.SIM_INTERVAL_MS) || 3000);

// Apagado ordenado: detiene la fuente de datos, termina solicitudes en curso y cierra la base.
function shutdown(signal) {
  console.log(`${signal} recibido: cerrando de forma ordenada...`);
  stopSource();
  redirect?.close();
  server.close(() => { try { db.close(); } catch { /* ya cerrada */ } process.exit(0); });
  setTimeout(() => process.exit(1), 5000).unref();
}
['SIGINT', 'SIGTERM'].forEach((s) => process.on(s, () => shutdown(s)));
process.on('unhandledRejection', (e) => console.error('Promesa rechazada sin manejar:', e));
