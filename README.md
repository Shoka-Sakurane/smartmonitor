# SmartMonitor – Dashboard de monitoreo IoT simulado

Funciones: login con roles, CRUD de sensores y umbrales, simulador de lecturas, gráficas por periodo,
eventos automáticos con filtros, alertas visuales, estadísticas y exportación a CSV.

## Cómo ejecutarlo (VS Code)
1. Abre esta carpeta en VS Code y la terminal (Ctrl+`).
2. `npm install`
3. `npm start` y abre http://localhost:3000
4. `npm test` para correr las pruebas.

Usuarios de prueba: `admin` / `admin123` y `operador` / `operador123` (cámbialos antes de desplegar).

## Variables de entorno
| Variable | Uso | Por defecto |
|---|---|---|
| `PORT` | Puerto del servidor | 3000 |
| `SESSION_SECRET` | Secreto de sesión (obligatorio si `NODE_ENV=production`) | solo desarrollo |
| `ADMIN_PASSWORD`, `OPERADOR_PASSWORD` | Contraseñas iniciales (solo al crear la base) | admin123 / operador123 |
| `RETENTION_DAYS` | Días que se conservan las lecturas | 7 |
| `SIM_INTERVAL_MS` | Intervalo del simulador | 3000 |
| `DB_PATH` | Ruta de la base SQLite | data/smartmonitor.db |
| `JWT_SECRET` | Secreto para firmar los JWT (obligatorio en producción) | solo desarrollo |
| `EDGE_API_KEY` | Clave de la pasarela Edge (obligatoria en producción) | solo desarrollo |
| `BCRYPT_ROUNDS` | Costo del hash de contraseñas | 12 |
| `TLS_CERT_FILE`, `TLS_KEY_FILE` | Activan HTTPS nativo | — |
| `TRUST_PROXY` | `1` si un proxy/hosting termina el HTTPS | — |

Las variables también pueden ir en un archivo `.env` (copia `.env.example`); las del sistema tienen prioridad.

## Estructura
- `server/` API Express, SQLite, simulador y eventos
- `client/` interfaz web (panel, gráficas, eventos)
- `tests/` pruebas con Jest y Supertest

## Resiliencia y recuperación
- **Salud:** `GET /api/health` devuelve 200 si la base responde y 503 si falla (para el hosting o un monitor).
- **Respaldo:** `npm run backup` crea una copia en `backups/` y conserva las 7 más recientes.
- **Restauración:** detén el servidor, copia el respaldo elegido sobre `data/smartmonitor.db` y vuelve a ejecutar `npm start`.
- **Apagado ordenado:** al recibir Ctrl+C o una señal de apagado, el servidor termina las solicitudes y cierra la base.
- **Prueba de carga:** `npm run bench` mide latencia y rendimiento de la API en tu equipo.

## Modo Edge (tecnología emergente, simulada)
Una pasarela de borde simulada mide cada 500 ms, evalúa alertas localmente, resume los datos cada 5 s y los envía a la nube
(`POST /api/edge/ingest`). Si se pierde el enlace, guarda los mensajes y los reenvía al volver.
- Activar: `EDGE_MODE=1 npm start` (el simulador directo se desactiva).
- Estado: `GET /api/edge/status`. Cortar o restablecer el enlace: `POST /api/edge/link` con `{"up": false}` (administrador).
- Clave de la pasarela: variable `EDGE_API_KEY` (obligatoria en producción).
- Demostración con métricas: `npm run edge-demo`.

## Seguridad y criptografía (R2U4)
Detalle completo, checklist OWASP y correcciones en [SECURITY.md](SECURITY.md).
- **HTTPS:** `npm run gen-cert` crea un certificado de prueba; con `TLS_CERT_FILE` y `TLS_KEY_FILE` el servidor escucha en HTTPS. En producción se redirige a HTTPS y se envía HSTS (con hosting detrás de proxy, define `TRUST_PROXY=1`).
- **Contraseñas:** hash bcrypt (costo 12, se actualiza solo al iniciar sesión), política de contraseñas y cambio desde la pestaña *Seguridad* (`POST /api/password`).
- **JWT:** `POST /api/auth/token` con usuario y contraseña devuelve un token de 15 min; úsalo con `Authorization: Bearer <token>`. `POST /api/auth/revoke` lo invalida.
- **Variables de entorno:** secretos fuera del código; en producción el servidor no arranca si faltan, son cortos o son de ejemplo.
- **Auditoría:** bitácora de eventos de seguridad (`GET /api/audit`, solo administrador) visible en la pestaña *Seguridad*.
- **Revisión de dependencias:** `npm run audit`.
