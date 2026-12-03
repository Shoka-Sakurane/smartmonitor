# SmartMonitor · Seguridad y criptografía (R2U4)

Versión 0.6.0. Este documento resume lo implementado, la auditoría basada en OWASP Top 10 (2021) y las correcciones aplicadas.
No se eliminó ninguna función existente: todo es adición o endurecimiento de lo que ya había.

## 1. Conceptos de criptografía aplicados

| Concepto | Qué se hizo | Dónde |
|---|---|---|
| **HTTPS / TLS** | HTTPS nativo con `TLS_CERT_FILE` y `TLS_KEY_FILE` (mínimo TLS 1.2). Redirección 308 de HTTP a HTTPS, cabecera HSTS y cookie `Secure` en producción. `npm run gen-cert` crea un certificado autofirmado solo para pruebas. La pasarela Edge usa HTTPS confiando únicamente en el certificado del servidor. | `server/index.js`, `server/security.js`, `scripts/gen-cert.js` |
| **Hashing de contraseñas** | bcrypt con sal automática y costo 12 (configurable con `BCRYPT_ROUNDS`). Los hashes con costo menor se actualizan solos al iniciar sesión. Política de contraseñas (10 a 72 caracteres, mayúsculas, minúsculas, números, sin el usuario ni palabras comunes). Se compara contra un hash falso si el usuario no existe, para que el tiempo de respuesta no revele qué usuarios existen. | `server/app.js`, `server/db.js`, `server/security.js` |
| **Variables de entorno** | Ningún secreto en el código. Carga de `.env` (sin dependencias; las variables del sistema tienen prioridad). En producción el servidor **no arranca** si faltan `SESSION_SECRET`, `JWT_SECRET`, `EDGE_API_KEY`, `ADMIN_PASSWORD` u `OPERADOR_PASSWORD`, si miden menos de 32 caracteres (secretos), si son valores de ejemplo, o si `JWT_SECRET` repite a `SESSION_SECRET`. `.env`, `certs/`, `*.pem` y `*.key` están en `.gitignore`. | `server/config.js`, `.env.example` |
| **JWT** | HS256 con `crypto` de Node. Algoritmo fijo (se rechaza `none`), firma comparada en tiempo constante, expiración obligatoria (15 min), emisor y audiencia verificados, `jti` único y lista de revocación. El usuario debe seguir existiendo y el rol se lee de la base, no del token. Se acepta junto a la sesión con cookie. | `server/jwt.js`, `server/app.js` |

### Uso del JWT
```bash
# 1) obtener token
curl -k -X POST https://localhost:3000/api/auth/token -H "Content-Type: application/json" \
     -d '{"username":"admin","password":"<tu contraseña>"}'
# 2) usarlo
curl -k https://localhost:3000/api/sensors -H "Authorization: Bearer <token>"
# 3) revocarlo antes de que venza
curl -k -X POST https://localhost:3000/api/auth/revoke -H "Authorization: Bearer <token>"
```
(`-k` solo es necesario con el certificado autofirmado de pruebas.)

### Puesta en marcha segura
1. `cp .env.example .env` y llenar todos los valores. Generar secretos: `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`.
2. Pruebas locales con HTTPS: `npm run gen-cert`, agregar `TLS_CERT_FILE`/`TLS_KEY_FILE` al `.env` y `npm start`.
3. En un hosting con HTTPS propio (Render, Railway, etc.): `NODE_ENV=production`, `TRUST_PROXY=1` y los secretos como variables del panel del hosting. **Sin `TRUST_PROXY=1` detrás de un proxy, la redirección a HTTPS entraría en bucle.**

## 2. Auditoría básica (checklist OWASP Top 10 2021)

Método: revisión manual del código de la versión 0.5 y pruebas automatizadas. Estado: ✅ cumple · 🔧 corregido en esta versión · ⚠️ riesgo residual.

| # | Categoría | Revisión | Estado |
|---|---|---|---|
| A01 | Control de acceso roto | Rutas protegidas por `auth` y `admin`; el operador no puede crear, editar ni borrar sensores (ya probado). Faltaba defensa explícita contra CSRF. | ✅ roles · 🔧 CSRF (H-01) |
| A02 | Fallos criptográficos | Sin HTTPS, HSTS ni cookie `Secure`; bcrypt con costo 10; secretos de desarrollo aceptados en producción. | 🔧 H-02, H-03, H-04 |
| A03 | Inyección | Todas las consultas SQL usan parámetros; la salida HTML se escapa con `esc()`; el CSV neutraliza fórmulas. Sin CSP como segunda barrera contra XSS. | ✅ SQL/XSS/CSV · 🔧 CSP (H-05) |
| A04 | Diseño inseguro | Solo el login tenía límite de intentos; la API y la ingesta del borde no tenían límite de solicitudes. | 🔧 H-06 |
| A05 | Configuración incorrecta | Sin cabeceras de seguridad; límite de cuerpo implícito. Ya estaban: `x-powered-by` desactivado y errores sin detalles internos. | 🔧 H-07, H-08 |
| A06 | Componentes vulnerables | Dependencias mínimas y con versión fija en `package-lock.json`. **`npm audit` no se pudo ejecutar** (sin acceso a la red en el entorno de desarrollo de este cambio); se agregó `npm run audit` para correrlo. | ⚠️ pendiente de ejecutar (R-06) |
| A07 | Fallas de autenticación | Fijación de sesión; tiempo de respuesta distinto si el usuario no existe; sin política ni cambio de contraseña; sesión sin vencimiento. Ya existía el bloqueo tras 5 intentos fallidos. | 🔧 H-09, H-10, H-11 |
| A08 | Integridad de software y datos | Ingesta del borde con clave comparada en tiempo constante y validación de cada mensaje (ya existía); JWT firmado con algoritmo fijo. | ✅ |
| A09 | Registro y monitoreo | No había bitácora de eventos de seguridad. | 🔧 H-12 |
| A10 | SSRF | La única solicitud saliente es la de la pasarela Edge hacia una dirección fija local; ningún dato del usuario define destinos. | ✅ no aplica |

## 3. Correcciones de seguridad implementadas

| ID | Hallazgo (v0.5) | Corrección (v0.6) | Prueba |
|---|---|---|---|
| H-01 | Solo `SameSite=Lax` contra CSRF | `SameSite=Strict` y rechazo (403) de solicitudes que modifican datos con `Origin` de otro sitio | SEC-20 |
| H-02 | Tráfico y cookie sin cifrado obligatorio | HTTPS nativo, redirección, HSTS, cookie `Secure` en producción | SEC-16, 17, 18 |
| H-03 | bcrypt costo 10 | Costo 12 configurable y actualización automática de hashes antiguos | SEC-01, 02 |
| H-04 | Valores de desarrollo (`admin123`, `edge-dev-key`, secreto de sesión) podían usarse en producción | Validación al arrancar con rechazo de secretos ausentes, cortos o de ejemplo | SEC-13, 14, 15 |
| H-05 | Sin CSP | CSP restrictiva; el único script en línea se permite por hash SHA-256 calculado al arrancar (sin `unsafe-inline` en scripts) | SEC-19, 26 |
| H-06 | Sin límite de solicitudes | Límite por IP: API (600/min) e ingesta del borde (120/min), respuesta 429 con `Retry-After` | SEC-22 |
| H-07 | Sin cabeceras de seguridad | `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, COOP/CORP, `Cache-Control: no-store` en `/api` | SEC-19 |
| H-08 | Límite de cuerpo implícito (100 kb) | Límite explícito de 256 kb (`JSON_LIMIT`) y respuesta 413 | SEC-21 |
| H-09 | Fijación de sesión | Nueva sesión al iniciar sesión, cookie de 8 h, nombre propio y limpieza al cerrar sesión | SEC-06 |
| H-10 | Enumeración de usuarios por tiempo de respuesta | Comparación contra hash falso y mensaje idéntico | SEC-03 |
| H-11 | Sin política ni cambio de contraseña | Política de contraseñas y `POST /api/password` | SEC-04, 05 |
| H-12 | Sin bitácora de seguridad | Tabla `audit_log` (inicios de sesión, bloqueos, tokens, cambios de contraseña y de sensores, exportaciones, claves de borde inválidas); `GET /api/audit` solo para el administrador; retención de 90 días; nunca guarda contraseñas ni tokens | SEC-23, 24, 25 |

Además se agregaron 26 pruebas automatizadas (SEC-01 a SEC-26); las 27 pruebas anteriores siguen pasando sin cambios.

## 4. Riesgos residuales y trabajo pendiente

| ID | Riesgo | Mitigación propuesta |
|---|---|---|
| R-01 | Las sesiones, el bloqueo por intentos y la lista de tokens revocados viven en memoria: se pierden al reiniciar y no escalan a varias instancias. | Almacén de sesiones persistente (SQLite o Redis) |
| R-02 | El bloqueo por IP puede afectar a usuarios que comparten IP y no frena a un atacante que cambia de IP. | Bloqueo adicional por cuenta con desbloqueo temporal |
| R-03 | JWT con secreto compartido (HS256), sin token de renovación. | Tokens de renovación o claves asimétricas (RS256/ES256) |
| R-04 | Una sola clave compartida para la pasarela Edge (heredado de R1U4). | Clave por dispositivo con rotación |
| R-05 | La CSP permite estilos en línea (`style-src 'unsafe-inline'`) por los atributos `style` de la interfaz. | Mover los estilos a clases CSS |
| R-06 | `npm audit` pendiente de ejecutar; `bcryptjs` es una implementación en JavaScript más lenta que `bcrypt` nativo. | Ejecutar `npm run audit` en cada entrega; evaluar `bcrypt` nativo |
| R-07 | Sin autenticación de dos factores ni recuperación de contraseña. | TOTP para el administrador |
| R-08 | El certificado autofirmado es solo para pruebas locales. | Certificado real (por ejemplo Let's Encrypt) en producción |
