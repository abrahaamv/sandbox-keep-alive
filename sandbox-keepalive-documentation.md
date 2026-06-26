# Sandbox Keep-Alive — Orchids.app

Script que mantiene vivo un sandbox de [Orchids.app](https://www.orchids.app) mediante refresco periódico de sesión Clerk, polling del sandbox, reconexión SSE, y reinicio automático de code-server. Soporta creación de nuevos espacios con `--create`.

## Requisitos

- Node.js 18+ (con soporte para `fetch` nativo)
- npm
- PM2 (opcional, para producción)

## Instalación

```bash
cd sandbox-keep-alive
npm install
cp .env.example .env
```

Editar `.env` con las credenciales de Orchids.app.

## Variables de entorno

| Variable | Requerida | Descripción |
|---|---|---|
| `ORCHIDS_EMAIL` | Sí | Correo de la cuenta Orchids.app |
| `ORCHIDS_PASSWORD` | Sí | Contraseña de la cuenta |
| `ORCHIDS_API` | Sí | URL base de la API backend de Orchids |
| `ORCHIDS_API` | Sí | URL base de la API backend de Orchids |
| `PROJECT_ID` | No* | UUID del proyecto (lo asigna `--create`) |
| `SANDBOX_ID` | No* | UUID del sandbox (lo asigna `--create`) |
| `CLERK_BASE_URL` | No | Default: `https://clerk.orchids.app` |
| `CLERK_API_VERSION` | No | Default: `2025-11-10` |
| `TEMPLATE` | No | Template del proyecto. Default: `any` |
| `TOUCH_INTERVAL_MS` | No | Cada cuánto hacer touch de sesión (default: 60000) |
| `JWT_REFRESH_INTERVAL_MS` | No | Cada cuánto refrescar JWT (default: 45000) |
| `POLL_INTERVAL_MS` | No | Cada cuánto consultar puertos (default: 30000) |
| `CODE_SERVER_INTERVAL_MS` | No | Cada cuánto reiniciar code-server (default: 300000) |

\* Sin `PROJECT_ID`/`SANDBOX_ID` el script pregunta interactivamente si crear uno nuevo, a menos que se pase `--create`.

## Uso

### Crear un nuevo espacio

```bash
node src/index.js --create
```

Flujo:
1. Autenticación Clerk (sign-in en un solo paso)
2. Creación de proyecto via API REST (`POST /projects/create-with-name`)
3. Navegación a la página RSC del proyecto para obtener el `sandboxId`
4. Inicio de code-server
5. Guardado de `PROJECT_ID` y `SANDBOX_ID` en `.env`
6. Loop keep-alive (touch + JWT + poll + code-server + SSE)

Salida:
```
============================================================
  VS Code:
  https://13337-<sandboxId>.orchids.cloud/?folder=/home/user/app

  App Preview (cuando cargue):
  https://3000-<sandboxId>.orchids.cloud

  Dashboard web:
  https://www.orchids.app/~/sandbox/<sandboxId>
============================================================
```

### Usar espacio existente

```bash
node src/index.js
```

Requiere `PROJECT_ID` y `SANDBOX_ID` en `.env`.

### Producción con PM2

```bash
npm run pm2          # Iniciar
npm run pm2:stop     # Detener
npm run pm2:logs     # Ver logs
```

El archivo `ecosystem.config.js` ya está configurado.

## Arquitectura

```
src/
├── index.js     → Orquestador (CLI, --create, intervals, SSE)
├── clerk.js     → Cliente Clerk (sign-in, touch, refresh JWT)
└── sandbox.js   → Cliente API Orchids (proyectos, sandbox, code-server, SSE)
```

### ClerkClient (`clerk.js`)

- **`signIn()`**: Autenticación en un solo paso. Envía `POST /v1/client/sign_ins` con `strategy=password`, `identifier` y `password`. Obtiene `sessionId` y JWT. Extrae `userId` del `sub` del JWT.
- **`touch()`**: Refresca la sesión en Clerk (`POST /v1/client/sessions/{id}/touch`).
- **`refreshToken()`**: Obtiene un nuevo JWT (`POST /v1/client/sessions/{id}/tokens`).
- **`probeClerkUrl()`**: Prueba candidatos de URL Clerk y retorna el que responda.

### SandboxClient (`sandbox.js`)

- **`createProject(name, userId)`**: Crea proyecto via `POST /projects/create-with-name`. Actualiza `this.projectId`.
- **`getCodebaseManifest(sandboxId)`**: Obtiene el manifest del codebase.
- **`navigateToProject(webUrl, cookieStr)`**: Navega a la página RSC del proyecto (`GET /projects/{id}?_rsc=nav`) y extrae `sandboxId` de la respuesta RSC con regex `/sandboxId":"([^"]+)"/`.
- **`startCodeServer(sandboxId)`**: Inicia code-server. Requiere `{sandboxId, projectId}`. Retorna `{codeServerUrl}`.
- **`pollPorts(sandboxId)`**: Consulta puertos escuchando en el sandbox.
- **`connectSSE(onEvent, onError)`**: Conexión SSE al sandbox para eventos en vivo.

### Orquestador (`index.js`)

- **`--create`**: Crea proyecto + navega RSC + inicia code-server + guarda `.env`.
- **Sin flags y sin IDs**: Pregunta interactivamente si crear.
- **Intervals**: touch (60s), JWT refresh (45s), poll (30s), code-server restart (5min).
- **SSE loop**: Reconexión automática cada 5s en caso de desconexión.
- **Manejo de expiración**: Si un poll devuelve 401, refresca JWT automáticamente.

## API Endpoints descubiertos

| Endpoint | Método | Propósito |
|---|---|---|
| `POST /v1/client` | Clerk | Crear cliente Clerk |
| `POST /v1/client/sign_ins` | Clerk | Sign-in (un paso, con password directo) |
| `POST /v1/client/sessions/{id}/touch` | Clerk | Touch de sesión |
| `POST /v1/client/sessions/{id}/tokens` | Clerk | Refrescar JWT |
| `GET /projects/{id}?_rsc=nav` | Web (RSC) | Navegar al proyecto (contiene `sandboxId`) |
| `POST /projects/create-with-name` | Backend | Crear proyecto |
| `POST /sandbox/code-server/start` | Backend | Iniciar code-server |
| `GET /sandbox/listening-ports/{sandboxId}` | Backend | Puertos activos |
| `GET /sandbox/sse/sandbox-status/{sandboxId}` | Backend | SSE de estado del sandbox |

## Notas técnicas

- **SandboxId**: No se obtiene de la REST API directamente. La API de creación retorna `sandboxId: null`. El `sandboxId` se descubre navegando a la página RSC del proyecto en la web app.
- **Cookie `__session`**: No la asigna Clerk en la respuesta de sign-in. Se obtiene llamando `refreshToken()` y seteándola manualmente como `clerk.cookies.__session = jwt`. Esto permite autenticarse en los endpoints RSC de Next.js.
- **Límite de espacios**: La cuenta tiene máximo 3 sandboxes activos. Verificar proyectos existentes antes de crear.
- **Clerk sign-in**: Es un solo paso (`POST /v1/client/sign_ins` con password en el body), no dos pasos (sign_ins + attempt_first_factor) como documentan otros ejemplos.
- **Timeout de code-server**: El primer inicio puede tardar ~20s. El intervalo de reinicio es de 5 minutos.
- **Puertos**: code-server corre en puerto 13337, la app preview en puerto 3000.

## Solución de problemas

| Síntoma | Causa | Solución |
|---|---|---|
| `401 Unauthorized` | JWT expirado | El script refresca automáticamente |
| `Sandbox not found` | `sandboxId` incorrecto | Verificar `.env` o crear nuevo con `--create` |
| `fetch failed` en poll | Timeout de red | El intervalo reintenta automáticamente |
| Límite de 3 espacios | Cuenta llena | Revisar proyectos y eliminar los que no se usen |
| `Sign in FALL` | Clerk caído o URL incorrecta | Verificar `CLERK_BASE_URL` o eliminar para auto-detect |
## Límite de espacios

La cuenta de Orchids.app tiene un máximo de **3 sandboxes activos**. Para verificar los proyectos existentes:

```bash
# Listar proyectos (usa el server action de Next.js)
node -e "
import('dotenv/config');
const { ClerkClient, probeClerkUrl } = await import('./src/clerk.js');
const clerk = new ClerkClient({
  baseUrl: await probeClerkUrl(),
  apiVersion: '2025-11-10',
  email: process.env.ORCHIDS_EMAIL,
  password: process.env.ORCHIDS_PASSWORD,
  cookies: {},
});
await clerk.signIn();
const jwt = await clerk.refreshToken();
clerk.cookies.__session = jwt;
const cookieStr = Object.entries(clerk.cookies).filter(([,v])=>v).map(([k,v])=>k+'='+v).join('; ');
const sa = await fetch('https://www.orchids.app/', {
  method: 'POST',
  headers: {
    'User-Agent': 'Mozilla/5.0',
    'Accept': 'text/x-component',
    'Content-Type': 'text/plain;charset=UTF-8',
    'next-action': '40694d7fab437d5e169ab9b9d2316dcfd76088c55d',
    'Cookie': cookieStr,
    'Origin': 'https://www.orchids.app',
    'Referer': 'https://www.orchids.app/',
  },
  body: JSON.stringify([clerk.userId]),
});
const txt = await sa.text();
const m = txt.match(/\[.*\]/s);
if (m) console.log('Proyectos:', JSON.parse(m[0]).map(p => p.name + ' (' + p.id + ')').join(', '));
"
```
