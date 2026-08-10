import { buildApp } from './app';
import { env } from './config/env';
import { pool } from './config/db';
import { bootstrapDefaultTenant } from './modules/tenants/tenants.bootstrap';
import { deleteExpiredRefreshTokens } from './modules/auth/auth.repository';
import { runInactivityCheck } from './modules/conversations/inactivity.service';

const app = buildApp();

// Los refresh tokens caducados solo ocupan espacio; se purgan al arrancar y una
// vez al dia, sin necesidad de un scheduler aparte.
const CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

// El aviso de inactividad tiene que notarse a los pocos minutos de que el
// cliente se quedo callado, asi que corre mucho mas seguido que la limpieza
// de tokens. 30s de margen es suficiente contra el umbral de 2 min.
const INACTIVITY_CHECK_INTERVAL_MS = 30 * 1000;

async function purgeExpiredTokens(): Promise<void> {
  try {
    const removed = await deleteExpiredRefreshTokens();
    if (removed > 0) {
      app.log.info({ removed }, 'Purged expired refresh tokens');
    }
  } catch (err) {
    app.log.error(err, 'Failed to purge expired refresh tokens');
  }
}

async function start(): Promise<void> {
  try {
    await bootstrapDefaultTenant();
    await purgeExpiredTokens();

    const cleanupTimer = setInterval(purgeExpiredTokens, CLEANUP_INTERVAL_MS);
    cleanupTimer.unref();

    const inactivityTimer = setInterval(runInactivityCheck, INACTIVITY_CHECK_INTERVAL_MS);
    inactivityTimer.unref();

    await app.listen({ port: env.PORT, host: '0.0.0.0' });
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

async function shutdown(): Promise<void> {
  await app.close();
  await pool.end();
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

start();
