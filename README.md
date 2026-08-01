# whatsapp-order-bot-backend

Backend de automatizacion de pedidos por WhatsApp/Instagram para restaurantes. Node.js 20+, TypeScript estricto, Fastify 5, PostgreSQL, Zod, pino.

## Setup

```bash
npm install
cp .env.example .env   # completar con valores reales
npm run dev
```

Requiere una base de datos Postgres ya desplegada con las tablas `users`, `conversations`, `menu_items`, `orders`, `order_logs` (ver seccion Base de datos).

## Scripts

| Script | Descripcion |
|---|---|
| `npm run dev` | Servidor con reload (`tsx watch`) |
| `npm run build` | Compila a `dist/` |
| `npm start` | Corre el build compilado |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Corre tests con vitest |

## Variables de entorno

Ver `.env.example`. Todas se validan con Zod al arrancar (`src/config/env.ts`); el proceso falla inmediatamente si falta alguna requerida.

| Variable | Descripcion |
|---|---|
| `PORT` | Puerto HTTP (default 3000) |
| `DATABASE_URL` | Connection string de Postgres |
| `META_ACCESS_TOKEN` | Token de acceso a Graph API |
| `META_APP_SECRET` | Secreto de la app de Meta, usado para verificar `X-Hub-Signature-256` |
| `PHONE_NUMBER_ID` | ID del numero de WhatsApp Business |
| `VERIFY_TOKEN` | Token para la verificacion GET del webhook |
| `RESTAURANT_NAME` | Nombre usado en los mensajes automaticos |
| `MENU_LINK` | URL publica del menu |
| `CORS_ORIGINS` | Origenes permitidos, separados por coma |
| `NODE_ENV` | `development` \| `production` \| `test` |
| `ADMIN_API_KEY` | Minimo 32 caracteres. Requerida en el header `X-API-Key` de las rutas administrativas |

## Arquitectura

```
src/
  config/       env.ts (validacion Zod), db.ts (pool pg)
  modules/
    webhooks/       recibe eventos de Meta, verifica firma, delega a conversations
    conversations/  maquina de estados pura (state-machine.ts) + orquestacion (service)
    orders/         CRUD de pedidos, transiciones de estado, order_logs
    menu/           CRUD de items del menu
    whatsapp/       cliente HTTP hacia Graph API (envio de mensajes)
    users/          repositorio de usuarios (upsert al iniciar conversacion)
  plugins/      error-handler, cors, sanitize, request-logger, api-key-auth (todos usan
                fastify-plugin para romper la encapsulacion de Fastify y aplicarse a nivel global)
  shared/       AppError, ApiResponse, order-parser (fuzzy matching), phone-validator
  app.ts        arma la instancia de Fastify y registra plugins/rutas
  server.ts     entry point, maneja SIGTERM/SIGINT
```

### Formato de respuesta

```ts
// exito
{ success: true, data: T }
// error
{ success: false, error: { code: string, message: string } }
```

### Maquina de estados de conversacion

Funcion pura `processMessage(currentState, message, context) -> { newState, responseMessage, sideEffects, pendingOrder }` en `src/modules/conversations/state-machine.ts`.

| Estado | Al procesar un mensaje en este estado |
|---|---|
| 0 INITIAL | Saluda, crea/actualiza el usuario, pasa a 1 |
| 1 MENU_SENT | Envia el link del menu + lista interactiva, pasa a 2 |
| 2 TAKING_ORDER | Parsea el texto contra el menu; si matchea pasa a 3 con resumen, si no se queda en 2 |
| 3 CONFIRMING | "si" crea la orden y pasa a 4; "no" vuelve a 2 |
| 4 ORDER_PLACED | Cualquier mensaje nuevo reinicia el flujo, pasa a 0 |

El pedido pendiente (`pendingOrder`) no se persiste en una columna aparte: al entrar a `CONFIRMING` se re-parsea `conversation.last_message` (el texto original del pedido) contra el menu vigente cuando llega el siguiente mensaje.

### Parseo de pedidos

`src/shared/utils/order-parser.ts`: separa el texto por comas/saltos de linea/"y"/"+", extrae cantidad (numero o palabra en espanol) y nombre por segmento, y hace fuzzy matching (distancia de Levenshtein normalizada + bonus por substring) contra `menuItems`. Retorna `null` si ningun segmento supera el `threshold` (default 0.6).

### Seguridad

- Firma de Meta (`X-Hub-Signature-256`) verificada con HMAC-SHA256 sobre el body crudo (capturado en `app.ts` via un content-type parser custom) y comparada con `crypto.timingSafeEqual`.
- Rate limiting con `@fastify/rate-limit` aplicado especificamente a `/api/orders` (30 req/min).
- CORS restringido a `CORS_ORIGINS`.
- Sanitizacion de strings del body (trim, remocion de bytes nulos) antes de validar.
- Errores nunca exponen stack traces al cliente en `NODE_ENV=production`.
- Rutas administrativas protegidas con API key (`src/plugins/api-key-auth.plugin.ts`): requieren
  el header `X-API-Key` con el valor de `ADMIN_API_KEY`, comparado con `crypto.timingSafeEqual`.
  Rutas protegidas: `GET /api/orders`, `GET /api/orders/:id`, `PATCH /api/orders/:id/status`,
  `POST /api/menu`, `PATCH /api/menu/:id`. `GET /api/menu`, `/webhooks/meta` y `/health` siguen
  siendo publicas. Sin el header (o con uno incorrecto) responde `401 UNAUTHORIZED`.

### Eliminacion de pedidos (soft delete)

`DELETE /api/orders/:id` implementa un borrado logico: la fila y su historial (`order_logs`) se conservan en la base de datos, pero el pedido se marca como eliminado (`deleted_at = NOW()`) y deja de aparecer en los listados. Todos los endpoints de lectura (`GET /api/orders`, `GET /api/orders/:id`) excluyen automaticamente los pedidos eliminados.

Para recuperar un pedido eliminado, ejecutar manualmente: `UPDATE orders SET deleted_at = NULL WHERE id = ...`.

## Deployment

`render.yaml` incluido para desplegar directo en Render (blueprint). Configurar las variables marcadas `sync: false` desde el dashboard.
