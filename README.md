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

## Estructura
- `server/` API Express, SQLite, simulador y eventos
- `client/` interfaz web (panel, gráficas, eventos)
- `tests/` pruebas con Jest y Supertest
