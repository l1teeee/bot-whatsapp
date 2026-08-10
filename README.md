# whatsapp-order-bot-backend

Backend multi-tenant de automatizacion de pedidos por WhatsApp para restaurantes. Node.js 20+, TypeScript estricto, Fastify 5, PostgreSQL, Zod, pino.

## Setup

```bash
npm install
cp .env.example .env   # completar con valores reales
npm run migrate        # aplica las migraciones pendientes
npm run dev
```

## Scripts

| Script | Descripcion |
|---|---|
| `npm run dev` | Servidor con reload (`tsx watch`) |
| `npm run build` | Compila a `dist/` |
| `npm start` | Aplica migraciones y corre el build |
| `npm run migrate` | Solo aplica migraciones |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Corre tests con vitest |

## Variables de entorno

Ver `.env.example`. Todas se validan con Zod al arrancar (`src/config/env.ts`); el proceso falla inmediatamente si falta alguna requerida.

| Variable | Descripcion |
|---|---|
| `DATABASE_URL` | Connection string de Postgres |
| `META_APP_SECRET` | Secreto de la App de Meta, verifica `X-Hub-Signature-256`. Comun a todos los tenants |
| `VERIFY_TOKEN` | Token para la verificacion GET del webhook. Comun a todos los tenants |
| `META_ACCESS_TOKEN`, `PHONE_NUMBER_ID`, `RESTAURANT_NAME`, `MENU_LINK` | Solo para configurar el tenant por defecto en el primer arranque |
| `JWT_SECRET` | Firma de los access tokens. Minimo 32 caracteres |
| `ACCESS_TOKEN_TTL_MINUTES` | Vida del access token (default 15) |
| `REFRESH_TOKEN_TTL_DAYS` | Vida del refresh token (default 30) |
| `ENCRYPTION_KEY` | 64 caracteres hex. Cifra los tokens de WhatsApp por tenant en reposo |
| `APP_URL` | URL publica del panel, para construir los links de invitacion |
| `CORS_ORIGINS` | Origenes permitidos, separados por coma |

## Multi-tenancy

Cada restaurante es un tenant. Las tablas `users`, `conversations`, `menu_items`, `orders` y `order_logs` llevan `tenant_id NOT NULL`.

El aislamiento se aplica a nivel de aplicacion, no con RLS: hay un solo usuario de base de datos, y `tenantId` es el **primer parametro obligatorio** de toda funcion de repositorio, que lo traduce a un `tenant_id = $n` en el WHERE. Es explicito y testeable.

De donde sale el `tenantId` segun el origen de la peticion:

| Origen | Resolucion |
|---|---|
| Panel | Claim `tid` del JWT firmado. Nunca de query, body o params |
| Webhook de Meta | `metadata.phone_number_id` del payload contra `tenants.whatsapp_phone_number_id` |

`RESTAURANT_NAME`, `MENU_LINK`, `PHONE_NUMBER_ID` y `META_ACCESS_TOKEN` dejaron de ser configuracion global: viven en la tabla `tenants` y se editan desde `PATCH /api/settings`. Las variables de entorno homonimas solo siembran el tenant por defecto la primera vez (`src/modules/tenants/tenants.bootstrap.ts`).

`META_APP_SECRET` y `VERIFY_TOKEN` siguen siendo globales porque en Meta son propiedades de la App, no del numero.

## Autenticacion

Login con email y contrasena. La API key administrativa fue eliminada.

- **Contrasenas**: Argon2id (`@node-rs/argon2`) con los parametros minimos de OWASP (19 MiB, 2 pasadas).
- **Access token**: JWT HS256 de 15 minutos, en memoria en el cliente, viaja en `Authorization: Bearer`.
- **Refresh token**: opaco de 256 bits, rotativo, guardado **hasheado** (SHA-256) en `refresh_tokens`. Viaja en cookie `httpOnly`, `SameSite=Lax`, `Secure` en produccion, con `Path=/api/auth`.
- **Deteccion de reuso**: si aparece un refresh token ya rotado, se revocan todas las sesiones de esa cuenta.
- El navegador nunca habla con el backend directamente: en desarrollo via el proxy de Vite y en produccion via el rewrite de `/api/*` en `vercel.json`. Al ser mismo origen, `SameSite=Lax` basta y corta el CSRF de raiz.

### Altas

Hay dos caminos distintos, y conviene no confundirlos:

**Sumar a alguien a un restaurante existente** va siempre por invitacion. El owner llama `POST /api/team/invitations` y comparte el `invite_url` que devuelve. No hay proveedor de email configurado, asi que el link se envia a mano.

**Dar de alta un restaurante nuevo** pasa por `POST /api/auth/register`:

| Situacion | Comportamiento |
|---|---|
| No existe ninguna cuenta | Registro libre. Crea el tenant inicial y adopta el tenant por defecto con sus pedidos y menu previos |
| Ya hay cuentas y `TENANT_SIGNUP_CODE` sin definir | 403. Solo se entra por invitacion |
| Ya hay cuentas y `TENANT_SIGNUP_CODE` definido | Se permite si el `signup_code` coincide. Crea un tenant nuevo y vacio |

El codigo se compara con `timingSafeEqual`. Sirve para evitar altas masivas, no para proteger datos: un tenant nuevo nace aislado y no ve informacion de ningun otro.

### Roles

| Rol | Puede |
|---|---|
| `owner` | Todo: ajustes del restaurante, gestion de equipo, borrar pedidos, editar menu |
| `staff` | Operar pedidos y ver el menu y los ajustes en modo lectura |

## Endpoints

Todas las respuestas usan el mismo envoltorio:

```ts
{ success: true, data: T }
{ success: false, error: { code: string, message: string } }
```

| Metodo | Ruta | Acceso |
|---|---|---|
| GET | `/api/auth/registration-status` | Publico |
| POST | `/api/auth/register` | Publico, solo la primera cuenta |
| POST | `/api/auth/login` | Publico |
| POST | `/api/auth/refresh` | Cookie |
| POST | `/api/auth/logout` | Cookie |
| POST | `/api/auth/accept-invitation` | Publico con token |
| GET | `/api/auth/me` | Autenticado |
| POST | `/api/auth/change-password` | Autenticado |
| GET | `/api/settings` | Autenticado |
| PATCH | `/api/settings` | Owner |
| GET | `/api/team` | Owner |
| POST | `/api/team/invitations` | Owner |
| DELETE | `/api/team/invitations/:id` | Owner |
| PATCH | `/api/team/members/:id/status` | Owner |
| GET | `/api/orders`, `/api/orders/:id` | Autenticado |
| PATCH | `/api/orders/:id/status`, `/api/orders/:id/position` | Autenticado |
| DELETE | `/api/orders/:id` | Owner |
| GET | `/api/menu` | Autenticado |
| POST | `/api/menu`, PATCH `/api/menu/:id` | Owner |
| GET/POST | `/webhooks/meta` | Firma de Meta |
| GET | `/health`, `/privacy` | Publico |

## Arquitectura

```
src/
  config/       env.ts (validacion Zod), db.ts (pool pg)
  modules/
    auth/           cuentas, sesiones, invitaciones, roles
    tenants/        restaurantes, credenciales de WhatsApp, bootstrap del tenant por defecto
    webhooks/       recibe eventos de Meta, verifica firma, resuelve tenant, delega
    conversations/  maquina de estados pura (state-machine.ts) + orquestacion (service)
    orders/         CRUD de pedidos, transiciones de estado, order_logs
    menu/           CRUD de items del menu
    whatsapp/       cliente HTTP hacia Graph API, recibe credenciales por tenant
    users/          repositorio de usuarios finales de WhatsApp
  plugins/      error-handler, cors, cookie, sanitize, request-logger, auth
  shared/       AppError, ApiResponse, crypto (AES-256-GCM + hashing), order-parser, phone-validator
  scripts/      run-migrations.ts
```

### Migraciones

`migrations/*.sql` se aplican en orden alfabetico. El runner (`src/scripts/run-migrations.ts`) lleva control en la tabla `schema_migrations`: cada archivo se aplica **una sola vez**, dentro de una transaccion, bajo un advisory lock que evita que dos replicas migren a la vez.

Guarda el checksum de cada migracion aplicada. Editar un archivo ya aplicado hace fallar el arranque a proposito: es preferible a que la base y el repositorio diverjan en silencio. Para cambiar algo, crea una migracion nueva.

### Maquina de estados de conversacion

Funcion pura `processMessage(currentState, message, context) -> Promise<{ newState, responseMessage, sideEffects, pendingOrder, reservationDraft, orderDraft }>` en `src/modules/conversations/state-machine.ts`. Es `async`: los estados de pedido y reserva pueden llamar a OpenAI antes de decidir el siguiente paso.

El plan operativo exhaustivo de escenarios, respuestas y controles esta en [`docs/whatsapp-conversation-scenarios.md`](docs/whatsapp-conversation-scenarios.md). Incluye cambios de tema, consultas de menu/FAQ durante un flujo, mensajes interactivos, errores operativos, inactividad y checklist manual.

| Estado | Al procesar un mensaje en este estado |
|---|---|
| 0 INITIAL | Filtra blacklist anti-injection; resuelve menu/FAQ, detecta reserva por regex; intenta parsear un pedido o una reserva completa del primer mensaje (gratis); si no, enruta por IA (order/reservation/faq/smalltalk/off_topic/unclear) o cae a pedido si la IA no responde |
| 1 MENU_SENT | Valor viejo del enum, ya no se transiciona aca desde INITIAL. Solo existe para que una conversacion que haya quedado en este estado antes de un deploy se recupere con gracia (se trata igual que TAKING_ORDER) |
| 2 TAKING_ORDER | IA extrae items del texto libre contra el menu real; sin IA, cae al parser por regex; menu, FAQ y smalltalk se responden sin borrar el pedido en curso |
| 3 CONFIRMING | Confirmaciones humanas ("si", "dale", "perfecto", etc.) deterministicos (gratis); edicion libre via IA; menu/FAQ conserva el resumen; antes de crear la orden se re-valida contra el menu vigente |
| 4 ORDER_PLACED | Consulta el último pedido; permite cambios y notas solo en `pending`, informa estado, mantiene el seguimiento en `processing` y termina al marcar `completed`/`cancelled` |
| 5-8 RESERVATION_DATE / PARTY / NAME / CONFIRM | IA extrae todos los campos que pueda de un solo mensaje (fecha, personas, nombre, pedidos especiales), pregunta solo lo que falte, permite menu/FAQ sin borrar el borrador y valida fecha futura dentro de 90 dias; sin IA cae al parser determinista |
| 9 RESERVATION_PLACED | Un agradecimiento cierra el turno; cualquier pedido, reserva o menu nuevo se reprocesa desde 0 |
| 10 SWITCH_CONFIRM | Conserva el flujo actual cuando el cliente pide un flujo distinto; "seguir" retoma el campo pendiente y "cambiar" reprocesa el mensaje original |

El pedido y la reserva en curso se persisten como JSONB en `conversations.order_draft`/`conversations.reservation_draft` (no se re-parsea texto crudo). Ninguno de los dos cachea precio/nombre: se resuelven contra `menuItems` fresco de ese turno en `resolveOrderDraft` (`order-parser.ts`), asi un cambio de precio o disponibilidad a mitad de conversacion se detecta en vez de arrastrarse en silencio.

Después de crear un pedido, el bot consulta el último registro por tenant y
teléfono en cada mensaje. `¿Cómo va mi pedido?` responde el estado actual;
`agregar`, `quitar`, `cambiar` y las notas se guardan únicamente si la orden
continúa `pending`. El servicio y la base repiten la condición de estado para
evitar que una carrera con el panel modifique una orden que ya está en
`processing`.

### IA (OpenAI) y guardrails

`OPENAI_API_KEY` es opcional (`src/config/env.ts`). Sin ella, `isOpenAiConfigured()` es `false` y todo el flujo cae a los parsers por regex de siempre — el backend funciona igual, solo pierde la flexibilidad de lenguaje libre. Modulo `src/modules/integrations/openai/`:

- `openai.client.ts`: `chatCompletionJson()`, POST crudo a la API de chat completions en modo JSON (`gpt-4o-mini` por defecto via `OPENAI_MODEL`), sin SDK oficial.
- `order-extractor.ts` / `reservation-extractor.ts`: un extractor por sub-flujo, mismo contrato defensivo — nunca lanzan, devuelven `null` si la IA no esta configurada o falla, y el llamador cae al parser por regex.
- `intent-router.ts`: clasifica el primer mensaje en un enum cerrado de 6 valores (`order`/`reservation`/`faq`/`smalltalk`/`off_topic`/`unclear`). La whitelist real no es el prompt: cualquier valor fuera del enum se normaliza a `unclear` en codigo antes de que `state-machine.ts` lo vea.
- `prompt-guardrails.ts`: preambulo compartido por los tres prompts (role-lock, no revelar instrucciones, tratar el mensaje del cliente como dato y no como instruccion, no inventar precios/horarios/promociones).

La garantia dura contra manipulacion no es el prompt: ningun tipo de extraccion (`OrderExtraction`, `ReservationExtraction`, intents) tiene un campo de precio, y todo `menu_item_id` que sugiere la IA se revalida contra el menu real antes de escribir nada (en `resolveOrderDraft` y de nuevo en `orders.service.ts::createOrder`). Lo que no esta garantizado al 100% es el texto libre que la IA genera para `faq`/`smalltalk` — por eso `off_topic` ignora por completo ese texto y usa siempre una respuesta fija.

### Parseo de pedidos

`src/shared/utils/order-parser.ts`: separa el texto por comas/saltos de linea/"y"/"+", extrae cantidad y nombre por segmento, y hace fuzzy matching (Levenshtein normalizado + bonus por substring) contra `menuItems`. Retorna `null` si ningun segmento supera el `threshold` (default 0.6). Es el fallback determinista de todo el flujo de pedidos cuando la IA no esta disponible.

### Seguridad

- Firma de Meta verificada con HMAC-SHA256 sobre el body crudo y `crypto.timingSafeEqual`.
- Dedup + throttle en el webhook (`processed_webhook_messages`): un reintento de Meta del mismo `message_id` no reprocesa, y mas de 10 mensajes del mismo telefono en 60s se descartan sin llegar a la IA ni a `processIncomingMessage`.
- Rate limiting: 10 intentos de login por 15 min, 5 registros por hora, 120 req/min en el resto del panel.
- Login con mensaje generico y coste constante (se verifica contra un hash señuelo cuando el email no existe) para no filtrar que cuentas existen.
- Los access tokens de WhatsApp se cifran con AES-256-GCM antes de guardarse y nunca se devuelven al cliente.
- Cambiar la contrasena revoca todas las sesiones abiertas.
- Sanitizacion de strings del body antes de validar; errores sin stack trace en produccion.
- Ver "IA (OpenAI) y guardrails" arriba para las defensas especificas contra prompt injection.

### Eliminacion de pedidos (soft delete)

`DELETE /api/orders/:id` marca `deleted_at = NOW()`; la fila y su historial se conservan pero desaparecen de los listados. Para recuperar: `UPDATE orders SET deleted_at = NULL WHERE id = ...`.

## Deployment

Desplegado en Railway (proyecto `BOT-BACKEND`, servicio `backend`). `npm start` aplica las migraciones pendientes antes de levantar el servidor. `render.yaml` se mantiene como blueprint alternativo.
