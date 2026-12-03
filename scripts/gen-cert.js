// R2U4 · Genera un certificado TLS autofirmado para PRUEBAS locales (no usar en producción: allí se usa un certificado real
// de una autoridad como Let's Encrypt, normalmente administrado por el hosting o por un proxy inverso).
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '..', 'certs');
fs.mkdirSync(dir, { recursive: true });
const key = path.join(dir, 'localhost-key.pem'), cert = path.join(dir, 'localhost-cert.pem');
try {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '365',
    '-keyout', key, '-out', cert, '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'pipe' });
} catch (e) {
  console.error('No se pudo ejecutar openssl. Instálalo (en Windows viene con Git for Windows) y vuelve a intentar.\n' + (e.stderr || e.message));
  process.exit(1);
}
try { fs.chmodSync(key, 0o600); } catch { /* en Windows no aplica */ }
console.log(`Certificado creado:\n  ${cert}\n  ${key}\n\nAgrega a tu .env:\n  TLS_CERT_FILE=certs/localhost-cert.pem\n  TLS_KEY_FILE=certs/localhost-key.pem\nLuego ejecuta npm start y abre https://localhost:3000 (el navegador avisará que el certificado es autofirmado).`);
