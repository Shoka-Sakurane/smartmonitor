// R2U4 · Variables de entorno: carga de .env (sin dependencias) y validación de secretos.
// Los valores ya definidos en el entorno del sistema tienen prioridad sobre el archivo .env.
const fs = require('fs');
const path = require('path');

function loadEnv(file = path.join(__dirname, '..', '.env')) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return false; }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/i);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
  return true;
}

const isProd = () => process.env.NODE_ENV === 'production';
const isTest = () => process.env.NODE_ENV === 'test';

// Costo de bcrypt: 12 por defecto (más lento = más difícil de atacar por fuerza bruta). En pruebas se baja para que sean rápidas.
const bcryptRounds = () => {
  const n = Number(process.env.BCRYPT_ROUNDS);
  if (Number.isInteger(n) && n >= 4 && n <= 15) return n;
  return isTest() ? 4 : 12;
};

const DEV_PASSWORDS = ['admin123', 'operador123'];
const WEAK = /^(changeme|cambiame|secret|password|solo-para-desarrollo|edge-dev-key|dev-jwt-secret)/i;

// En producción no se arranca con secretos ausentes, cortos o con los valores de desarrollo.
function validateProduction(env = process.env) {
  if (env.NODE_ENV !== 'production') return [];
  const problems = [];
  for (const k of ['SESSION_SECRET', 'JWT_SECRET', 'EDGE_API_KEY']) {
    const v = env[k];
    if (!v) problems.push(`${k} no está definida`);
    else if (v.length < 32) problems.push(`${k} debe tener al menos 32 caracteres`);
    else if (WEAK.test(v)) problems.push(`${k} usa un valor de ejemplo o de desarrollo`);
  }
  for (const k of ['ADMIN_PASSWORD', 'OPERADOR_PASSWORD']) {
    const v = env[k];
    if (!v) problems.push(`${k} no está definida (se usaría la contraseña de demostración)`);
    else if (DEV_PASSWORDS.includes(v)) problems.push(`${k} es una contraseña de demostración`);
  }
  if (env.JWT_SECRET && env.JWT_SECRET === env.SESSION_SECRET) problems.push('JWT_SECRET y SESSION_SECRET deben ser distintos');
  return problems;
}

function assertProductionConfig(env = process.env) {
  const p = validateProduction(env);
  if (p.length) throw new Error('Configuración insegura para producción:\n - ' + p.join('\n - '));
}

module.exports = { loadEnv, isProd, isTest, bcryptRounds, validateProduction, assertProductionConfig };
