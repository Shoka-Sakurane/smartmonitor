// Crea un respaldo de la base y conserva los 7 más recientes.
const fs = require('fs');
const path = require('path');
const { openDb } = require('../server/db');

(async () => {
  const db = openDb();
  const dir = path.join(__dirname, '..', 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const name = `smartmonitor-${new Date().toISOString().replace(/[:.]/g, '-')}.db`;
  await db.backup(path.join(dir, name));
  db.close();
  fs.readdirSync(dir).filter((f) => f.endsWith('.db')).sort().slice(0, -7)
    .forEach((f) => fs.unlinkSync(path.join(dir, f)));
  console.log('Respaldo creado:', path.join('backups', name));
})();
