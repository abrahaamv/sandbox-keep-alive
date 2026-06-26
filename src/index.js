import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import readline from 'readline';
import { ClerkClient, probeClerkUrl } from './clerk.js';
import { SandboxClient } from './sandbox.js';

function log(...args) {
  console.log(`[${new Date().toISOString()}]`, ...args);
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function ask(query) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => rl.question(query, answer => { rl.close(); resolve(answer); }));
}

const ENV_PATH = path.resolve('.env');

function updateEnv(keyValues) {
  let content = fs.readFileSync(ENV_PATH, 'utf-8');
  for (const [key, value] of Object.entries(keyValues)) {
    const re = new RegExp(`^${key}=.*$`, 'm');
    if (re.test(content)) {
      content = content.replace(re, `${key}=${value}`);
    } else {
      content += `\n${key}=${value}`;
    }
  }
  fs.writeFileSync(ENV_PATH, content, 'utf-8');
}

function requireEnv(key) {
  if (!process.env[key]) {
    console.error(`Falta variable requerida: ${key}`);
    process.exit(1);
  }
}

requireEnv('ORCHIDS_EMAIL');
requireEnv('ORCHIDS_PASSWORD');
requireEnv('ORCHIDS_API');

const apiVersion = process.env.CLERK_API_VERSION || '2025-11-10';
const createFlag = process.argv.includes('--create');
const hasIds = !!(process.env.PROJECT_ID && process.env.SANDBOX_ID);
const webUrl = process.env.SPACE_URL || 'https://www.orchids.app';

let shouldCreate = createFlag;
if (!createFlag && !hasIds) {
  const ans = await ask('No hay PROJECT_ID / SANDBOX_ID en .env. ¿Crear un nuevo espacio? (s/N): ');
  if (!['s', 'si', 'y', 'yes'].includes(ans.toLowerCase())) {
    console.error('Abortando. Usa --create o configura PROJECT_ID y SANDBOX_ID en .env.');
    process.exit(1);
  }
  shouldCreate = true;
}

const clerkBase = await probeClerkUrl(apiVersion);
log(`Clerk API base: ${clerkBase}`);

const clerk = new ClerkClient({
  baseUrl: clerkBase,
  apiVersion,
  email: process.env.ORCHIDS_EMAIL,
  password: process.env.ORCHIDS_PASSWORD,
  cookies: {},
});

const sandbox = new SandboxClient({
  apiUrl: process.env.ORCHIDS_API,
  projectId: process.env.PROJECT_ID,
  sandboxId: process.env.SANDBOX_ID,
  template: process.env.TEMPLATE,
});

const INT = {
  touch: +process.env.TOUCH_INTERVAL_MS || 60000,
  jwt: +process.env.JWT_REFRESH_INTERVAL_MS || 45000,
  poll: +process.env.POLL_INTERVAL_MS || 30000,
  codeServer: +process.env.CODE_SERVER_INTERVAL_MS || 300000,
};

let running = true;

process.on('SIGINT', () => { running = false; log('Deteniendo...'); process.exit(0); });
process.on('SIGTERM', () => { running = false; log('Deteniendo...'); process.exit(0); });

async function call(fn, label) {
  const start = performance.now();
  try {
    const result = await fn();
    log(`${label} OK (${Math.round(performance.now() - start)}ms)`);
    return result;
  } catch (e) {
    log(`${label} FAIL (${Math.round(performance.now() - start)}ms): ${e.message}`);
    return null;
  }
}

async function seq() {
  log('=== Sandbox Keep-Alive ===');
  log(`Email: ${process.env.ORCHIDS_EMAIL}`);

  const signedIn = await call(() => clerk.signIn(), 'Sign in');
  if (!signedIn) { log('FATAL: No se pudo autenticar'); process.exit(1); }
  log(`Session ID: ${clerk.sessionId}`);
  if (signedIn.jwt) sandbox.setJWT(signedIn.jwt);

  if (shouldCreate) {
    log('Creando nuevo proyecto...');
    const project = await call(() => sandbox.createProject('mi-espacio', clerk.userId), 'Crear proyecto');
    if (!project || project.__expired) { log('FATAL: No se pudo crear proyecto'); process.exit(1); }
    log(`Project ID: ${sandbox.projectId}`);

    log('Navegando al proyecto para obtener sandbox...');
    const jwt = await clerk.refreshToken();
    if (jwt) sandbox.setJWT(jwt);
    clerk.cookies.__session = jwt;
    const cookieStr = Object.entries(clerk.cookies).filter(([,v])=>v).map(([k,v])=>k+'='+v).join('; ');

    for (let attempt = 1; attempt <= 3; attempt++) {
      const sbId = await call(() => sandbox.navigateToProject(webUrl, cookieStr), `Navegar RSC (${attempt})`);
      if (sandbox.sandboxId) break;
      log('Sandbox no listo, iniciando...');
      await call(() => sandbox.getCodebaseManifest(), 'Manifest');
      await sleep(2000);
    }

    if (!sandbox.sandboxId) {
      log('FATAL: No se obtuvo sandbox ID');
      process.exit(1);
    }

    log(`Sandbox ID: ${sandbox.sandboxId}`);
    updateEnv({ PROJECT_ID: sandbox.projectId, SANDBOX_ID: sandbox.sandboxId });
  } else {
    log(`Proyecto: ${sandbox.projectId}`);
    log(`Sandbox: ${sandbox.sandboxId}`);
  }

  const csResult = await call(() => sandbox.startCodeServer(), 'Code-server start');
  const codeUrl = csResult?.codeServerUrl || '';
  await call(() => sandbox.pollPorts(), 'Poll inicial');

  if (!sandbox.sandboxId) {
    log('FATAL: No hay sandbox ID');
    process.exit(1);
  }

  console.log('');
  console.log('='.repeat(60));
  if (codeUrl) {
    console.log('  VS Code:');
    console.log(`  ${codeUrl}/?folder=/home/user/app`);
    console.log('');
  }
  console.log('  App Preview (cuando cargue):');
  console.log(`  https://3000-${sandbox.sandboxId}.orchids.cloud`);
  console.log('');
  console.log('  Dashboard web:');
  console.log(`  ${webUrl}/~/sandbox/${sandbox.sandboxId}`);
  console.log('='.repeat(60));
  console.log('');

  setInterval(async () => {
    await call(() => clerk.touch(), 'Touch');
  }, INT.touch);

  setInterval(async () => {
    const t = await call(() => clerk.refreshToken(), 'JWT');
    if (t) sandbox.setJWT(t);
  }, INT.jwt);

  setInterval(async () => {
    const ports = await call(() => sandbox.pollPorts(), 'Poll');
    if (ports?.__expired) {
      log('Token expirado, refrescando...');
      const t = await call(() => clerk.refreshToken(), 'JWT (refresh)');
      if (t) sandbox.setJWT(t);
    }
  }, INT.poll);

  setInterval(async () => {
    await call(() => sandbox.startCodeServer(), 'Code-server');
  }, INT.codeServer);

  let appUrlShown = false;
  (async function sseLoop() {
    while (running) {
      const start = performance.now();
      await sandbox.connectSSE(
        (data) => {
          log(`SSE < ${data}`);
          if (!appUrlShown) {
            try {
              const parsed = JSON.parse(data);
              if (parsed.appPreviewUrl) {
                console.log(`\n  App Preview: ${parsed.appPreviewUrl}\n`);
                appUrlShown = true;
              }
            } catch {}
          }
        },
        async (err) => {
          log(`SSE error (${Math.round(performance.now() - start)}ms): ${err}`);
          if (err === 'token_expired') {
            const t = await call(() => clerk.refreshToken(), 'JWT (SSE)');
            if (t) sandbox.setJWT(t);
          }
        },
      );
      log(`SSE desconectado (${Math.round(performance.now() - start)}ms)`);
      if (running) {
        log('SSE reconectando en 5s...');
        await sleep(5000);
      }
    }
  })();

  log('Keep-alive activo. Ctrl+C para detener.');
}

seq().catch((e) => {
  log('FATAL:', e.message);
  process.exit(1);
});
