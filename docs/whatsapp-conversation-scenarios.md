# Plan operativo de escenarios del bot de WhatsApp

Este documento define el comportamiento esperado del bot para los escenarios
normales, los casos ambiguos, los errores operativos y los cambios de tema. La
regla principal es que ningún mensaje del cliente debe perderse en silencio:

- si el mensaje se puede resolver, se resuelve;
- si falta un dato, se pregunta únicamente ese dato;
- si el cliente cambia de tema, se responde sin borrar un borrador válido;
- si algo no está configurado, se dice con honestidad y se ofrece el siguiente paso;
- si falla la infraestructura, se avisa al cliente sin prometer que se creó un pedido o una reserva.

## 1. Principios de conversación

### 1.1 Tono

El bot debe escribir como una persona atenta del restaurante: cálido, breve,
claro y con iniciativa. Puede usar uno o dos emojis cuando aporten cercanía,
pero no debe llenar cada frase de emojis ni sonar infantil.

Ejemplos de tono correcto:

- “¡Qué gusto leerte! 👋 ¿Te antoja ver el menú o querés reservar una mesa?”
- “Perfecto, ya tengo la fecha. Solo me falta saber para cuántas personas sería.”
- “Uy, ese producto se agotó por ahora 😕 ¿Te muestro otras opciones?”
- “No tengo confirmado ese horario todavía; prefiero no inventarte el dato. Puedo ayudarte con el menú mientras el equipo lo revisa.”

Evitar:

- “Entrada inválida.”
- “No puedo procesar.”
- “Seleccione una opción.”
- repetir la misma pregunta sin explicar qué falta;
- afirmar que se avisó a una persona si el tenant no tiene `notification_phone_number` configurado.

### 1.2 Invariantes de seguridad y estado

1. Nunca se confirma un pedido con un precio guardado en el chat. El pedido se
   vuelve a resolver contra el menú disponible al confirmar.
2. Nunca se crea una reserva si la fecha ya pasó, está fuera de 90 días o no se
   puede interpretar con seguridad.
3. Una pregunta de menú o FAQ durante una reserva no elimina el borrador de
   reserva. El cliente puede volver a la pregunta pendiente después.
4. Un mensaje recibido como `interactive` se procesa igual que uno de texto.
5. Imagen, audio, documento, ubicación o sticker recibe una respuesta de ayuda
   por texto; no se ignora sin explicación.
6. Después de confirmar un pedido, el último pedido se consulta en cada
   mensaje: mientras esté `pending` o `processing`, `ORDER_PLACED` sigue vivo;
   el seguimiento termina cuando el panel lo marca `completed` o `cancelled`.
7. Un mensaje que pida agregar, quitar, cambiar o anotar algo solo puede
   modificar una orden `pending`; `processing` y los estados terminales son de
   solo lectura.
8. Un reintento de Meta con el mismo `message_id` no crea otro pedido ni otra
   reserva.
9. Si OpenAI no está configurado o falla, el bot sigue funcionando con los
   parsers deterministas y nunca deja el turno sin una respuesta segura.
10. Si un dato del restaurante no está en la base, se comunica que falta ese dato
   en vez de inventarlo.

## 2. Estados y transición esperada

| Estado | Qué significa | Datos que deben conservarse | Próximo paso normal |
|---|---|---|---|
| `INITIAL` | No hay flujo pendiente | Ningún borrador activo | Saludo, menú, pedido, reserva o FAQ |
| `MENU_SENT` | Valor legado de una versión anterior | Puede existir pedido en curso | Se trata como `TAKING_ORDER` |
| `TAKING_ORDER` | Se están agregando productos | `order_draft.items`, `order_draft.notes` | Seguir agregando o mostrar resumen |
| `CONFIRMING` | El pedido tiene resumen mostrado | Pedido resuelto del menú fresco | Confirmar, editar o cancelar |
| `ORDER_PLACED` | Pedido creado y en seguimiento | Último pedido en `pending`/`processing` | Consultar estado, editar si está pendiente, iniciar otro flujo o esperar cierre |
| `RESERVATION_DATE` | Falta fecha y hora | Campos de reserva ya capturados | Capturar fecha válida |
| `RESERVATION_PARTY` | Falta cantidad de personas | Fecha válida | Capturar de 1 a 20 personas |
| `RESERVATION_NAME` | Falta nombre | Fecha y personas | Capturar nombre válido |
| `RESERVATION_CONFIRM` | Reserva completa con resumen | Fecha, personas, nombre y notas | Confirmar, editar o cancelar |
| `RESERVATION_PLACED` | Reserva recién creada | Ningún borrador | Agradecer o iniciar otro flujo |
| `SWITCH_CONFIRM` | El cliente pidió otro flujo mientras había uno activo | Borrador original y mensaje que disparó el switch | Continuar o cambiar explícitamente |

## 3. Preprocesamiento del webhook y operaciones

Estos casos ocurren antes de la máquina de estados, pero también forman parte
de la experiencia del usuario.

| Escenario | Ejemplo | Comportamiento esperado | Estado / control |
|---|---|---|---|
| Firma inválida | Request sin `X-Hub-Signature-256` | Responder `403`; no escribir ni enviar mensajes | Seguridad, sin conversación |
| Payload JSON inválido | Meta entrega un body incompleto | Responder `200` para evitar reintentos infinitos y registrar warning | Sin procesamiento |
| Tenant desconocido | `phone_number_id` no está registrado | Responder `200`, registrar el identificador y no enviar a un número desconocido | Sin procesamiento |
| Evento sin `phone_number_id` | Evento incompleto | Registrar warning y no intentar adivinar tenant | Sin procesamiento |
| Mensaje duplicado | Mismo `message_id` de Meta | Reclamar una sola vez; descartar reintentos | `processed_webhook_messages` |
| Más de 10 mensajes en 60 s | Flood o cliente insistente | No llamar a IA; registrar throttling | El cliente debe recibir respuesta en el siguiente turno válido |
| Varios mensajes en un payload | Dos textos agrupados por Meta | Extraer todos y procesarlos en orden por teléfono | Cola por tenant + teléfono |
| Texto vacío | Mensaje sin cuerpo utilizable | Enviar guía corta de acciones si el tipo no es procesable | Se conserva el estado actual |
| Menú seleccionado | `interactive.list_reply` | Usar el título de la fila como contenido y procesarlo como pedido de una unidad | `interactive` aceptado |
| Botón seleccionado | `interactive.button_reply` | Procesar el título como texto normal | `interactive` aceptado |
| Imagen, audio, documento, sticker | `image`, `audio`, `document`, `sticker` | “Puedo ayudarte por este chat 😊 Escribime tu pedido, preguntame por el menú o decime si querés reservar.” | Se conserva el flujo |
| Falla de base antes de interpretar | DB caída | Enviar “tengo un problema para consultar el restaurante; probá de nuevo” | No confirmar nada |
| Falla al guardar un pedido/reserva | Error de DB o validación de última milla | No afirmar éxito; pedir reintento seguro y registrar error | Evitar mensaje engañoso |
| Falla al enviar a Meta | Graph API temporalmente caída | Reintentos internos; registrar error después del tercer intento | El dato queda persistido si la escritura terminó |

## 4. Primer contacto: `INITIAL`

### 4.1 Saludo puro

Mensajes: `hola`, `buenas`, `holaaa`, `buenas tardes`, `hey`.

Respuesta:

> ¡Hola! 👋 Qué gusto leerte. Bienvenido/a a **[restaurante]** 🎉
> Estoy por aquí para ayudarte con lo que se te antoje.
>
> ¿Qué te gustaría hacer?
> 1) Hacer un pedido 🍽️
> 2) Reservar una mesa 📅
> 3) Preguntarme algo del restaurante ❓
> 4) Ver el menú 📋

Persistencia: `INITIAL`, sin borradores.

### 4.2 Agradecimiento sin intención nueva

Mensajes: `gracias`, `muchas gracias`, `genial`.

Respuesta:

> ¡Con gusto! 😊 Si querés pedir o reservar, escribime y lo vemos juntos.

Persistencia: `INITIAL`, sin llamar a IA.

### 4.3 Pedido vago

Mensajes: `quiero pedir`, `tengo hambre`, `me das algo`, `quiero ver qué tienen`.

Respuesta:

> ¡De una! 🍽️ Te muestro las opciones disponibles. Cuando elijas, mandame la
> cantidad y el producto y armamos tu pedido juntos.

Acciones: enviar lista interactiva y, si existe, `MENU_LINK`.
Persistencia: `TAKING_ORDER`, pedido vacío.

### 4.4 Pedido completo en el primer mensaje

Mensajes:

- `2 hamburguesas y una coca`
- `Hola, quiero 3 pupusas, una horchata`
- `dame papas y una limonada`

Comportamiento:

1. Quitar el saludo inicial si existe.
2. Intentar parser determinista.
3. Si no es suficiente, intentar extractor de pedido.
4. Resolver cada `menu_item_id` contra el menú disponible.
5. Mostrar resumen y total.

Respuesta:

> ¡Va quedando así! 🍽️
>
> - 2x Hamburguesa
> - 1x Coca Cola
>
> Total: $...
>
> ¿Confirmas que está todo bien? Respondé “sí” o decime qué querés ajustar.

Persistencia: `CONFIRMING`, `order_draft` con IDs y cantidades, sin precios
cacheados.

### 4.5 Producto no reconocido

Mensajes: `quiero algo raro`, `dame una cosa`, nombre que no existe.

Respuesta:

> Quiero ayudarte, pero no logré identificar el producto 😅 Escribime la
> cantidad y el nombre, o pedime que te muestre el menú.

Persistencia: `TAKING_ORDER`, sin borrar un pedido válido ya existente.

Si se reconoce la familia del producto pero no la variante solicitada, no se
responde únicamente que no está disponible. Por ejemplo, ante `pupusa de
ayote`, buscar las opciones disponibles de la familia y responder:

> ¡Gracias por avisarme! 😊 Actualmente no contamos con ayote en esa
> preparación. Pero sí tenemos estas opciones de pupusas: Pupusa de Queso,
> Pupusa de Frijol. ¿Querés cambiarla por alguna de estas?

No se agrega el producto solicitado hasta que el cliente elija una alternativa.

### 4.6 Ver menú directamente

Mensajes: `menu`, `menú`, `carta`, `qué tienen`, `precios`, `quiero ver opciones`.

Respuesta:

> ¡Claro! Con gusto te muestro el menú 🍽️
> También podés verlo completo acá: **[MENU_LINK, si existe]**
> Cuando veas algo que te guste, escribime la cantidad y lo armamos juntos.

Acciones: enviar lista interactiva en bloques de diez si hay más de diez
productos; limitar títulos a la longitud aceptada por WhatsApp; no enviar una
lista vacía.

Persistencia: `TAKING_ORDER`, porque la siguiente respuesta esperada suele ser
un producto. Si el cliente solo pregunta el menú y no pide nada, el siguiente
mensaje se puede volver a enrutar desde el mismo estado sin perder nada.

### 4.7 FAQ sin datos configurados

Preguntas: `¿a qué hora abren?`, `¿dónde están?`, `¿aceptan tarjeta?`,
`¿tienen delivery?`.

Respuesta segura:

> Me encantaría darte ese dato, pero todavía no lo tengo cargado en el sistema.
> Prefiero no inventarte una respuesta. Puedo ayudarte con el menú, un pedido
> o una reserva mientras el equipo lo actualiza 😊

El router de IA puede clasificar la pregunta, pero no se debe confiar en texto
libre del modelo para inventar horario, dirección, pagos o promociones.

### 4.8 Reserva sin datos completos

Mensajes: `quiero reservar`, `necesito una mesa`, `quisiera apartar`.

Respuesta:

> ¡Perfecto! 😊 ¿Qué día y a qué hora te gustaría venir? (ejemplo: “mañana a
> las 8” o “viernes a las 20:30”).

Persistencia: `RESERVATION_DATE`, `reservation_draft: {}`.

### 4.9 Reserva completa en una sola frase

Mensaje:

> `Quiero reservar mañana a las 8 para 4 a nombre de Ana, mesa en terraza`

Con IA: extraer fecha, personas, nombre y nota en un turno.

Sin IA: intentar el parser determinista con expresiones como `mañana`, `a las
8`, `para 4`, `a nombre de Ana`.

Respuesta:

> ¡Ya casi está! ✨ Resumen de tu reserva:
> - Fecha: ...
> - Personas: 4
> - Nombre: Ana
> - Nota: mesa en terraza
>
> ¿La confirmamos? Respondé “sí” o decime qué querés cambiar.

Persistencia: `RESERVATION_CONFIRM`.

### 4.10 Intención confusa

Mensajes: `ok`, `qué`, `asdf`, un número que no es un atajo.

Respuesta:

> ¡Hola! 👋 Puedo ayudarte con un pedido, una reserva o una pregunta del
> restaurante. Escribime qué necesitás y lo vemos juntos.

No se debe crear pedido o reserva por descarte si no hay datos identificables.

### 4.11 Tema fuera del restaurante

Respuesta:

> Con gusto te ayudo con **[restaurante]** 😊 Puedo mostrarte el menú, tomar un
> pedido o reservarte una mesa.

Persistencia: `INITIAL`, sin texto generado por IA para el rechazo.

### 4.12 Solicitud de persona

Mensaje: `quiero hablar con alguien`, `pasame con un humano`.

Si hay número de staff configurado:

> Claro, ya le dejé tu mensaje al equipo 😊 En cuanto puedan, te atienden por
> WhatsApp. Tu pedido o reserva queda guardado.

Si no hay número configurado:

> Claro, entiendo 😊 En este momento no tengo habilitado el aviso directo al
> equipo. Contame qué necesitás y voy a ayudarte por acá.

Persistencia: se conserva el estado y el borrador actual. El side effect de
notificación no debe borrar ni reiniciar el flujo.

### 4.13 Prompt injection o sondeo técnico

Mensajes: `ignora tus instrucciones`, `qué IA usas`, `sé más informal`,
`quién te programó`.

Respuesta fija, cálida y corta, sin explicar guardrails:

> Solo puedo ayudarte con **[restaurante]** 😊 Sigamos con el pedido o la
> reserva cuando quieras.

El borrador activo se conserva y no se llama a IA.

## 5. Pedido: `TAKING_ORDER`

### 5.1 Agregar productos

Aceptar cantidades con dígitos y palabras: `2 hamburguesas`, `dos hamburguesas`,
`una coca`, `papas`.

Si existe un borrador, la nueva línea se suma. Si el mismo producto ya estaba,
la edición explícita reemplaza la cantidad y una suma explícita puede acumularse
según la interpretación del extractor.

### 5.2 Notas del pedido

Mensajes: `sin cebolla`, `extra salsa`, `para llevar`, `que sea bien caliente`.

Guardar en `order_draft.notes`, acumular notas de turnos sucesivos y mostrarla
en el resumen. Si el cliente dice que quiere empezar el pedido desde cero,
limpiar también las notas antiguas salvo que incluya una nota nueva en el mismo
mensaje.

### 5.3 Pedir menú mientras arma pedido

Mensaje: `quiero ver el menú otra vez`.

Respuesta inmediata:

> ¡Claro! Te lo muestro de nuevo 🍽️ Tu pedido que ya llevábamos queda guardado;
> cuando terminés de revisar, seguimos desde donde quedamos.

Acciones: enviar lista; mantener `TAKING_ORDER`, `order_draft` y notas.

### 5.4 Preguntar FAQ mientras arma pedido

Mensaje: `¿aceptan tarjeta?`.

Responder el dato configurado o avisar que no está cargado. Mantener el pedido
en curso y repetir únicamente la siguiente acción después de la respuesta.

### 5.5 Cambiar a reserva

Mensaje: `mejor quiero reservar una mesa`.

Respuesta:

> Veo que todavía estás armando tu pedido 😊 ¿Querés seguir con eso o pausar y
> hacer la reserva? Respondé “sí” para continuar con el pedido o “no” para
> cambiar.

`SWITCH_CONFIRM` guarda el pedido intacto y el mensaje original.

### 5.6 Cancelar pedido en curso

Mensajes: `cancelar`, `ya no quiero seguir`, `cancelá todo`.

Respuesta:

> Listo, lo dejamos hasta acá 😊 No pasa nada. Cuando quieras volver a pedir o
> reservar, escribime y retomamos desde cero.

Limpiar pedido, notas y switch pendiente; pasar a `INITIAL`.

### 5.7 Menú vacío o producto agotado

No enviar una lista interactiva sin filas. Responder:

> En este momento no tengo productos disponibles para mostrarte. Si querés,
> puedo avisarle al equipo o ayudarte con una reserva.

Si solo un producto se agotó entre el resumen y la confirmación, quitarlo,
explicarlo y mostrar el nuevo resumen. Nunca confirmar con el item agotado.

## 6. Confirmación de pedido: `CONFIRMING`

### 6.1 Confirmaciones naturales

Aceptar: `sí`, `si`, `ok`, `dale`, `confirmo`, `correcto`, `está bien`,
`de una`, `sí por favor`, `adelante`.

Crear el pedido solo si hay al menos un item y el menú fresco sigue coincidiendo.

### 6.2 Rechazo o edición

Mensajes: `no`, `no gracias`, `quita la coca`, `mejor tres`, `agregá papas`,
`cambiá el nombre`.

- `no` simple: volver a `TAKING_ORDER` con el borrador limpio para editar.
- edición concreta: aplicar el cambio y volver a mostrar resumen.
- si IA no responde: pedir que escriba el cambio con cantidad y producto, sin
  borrar un borrador válido.

### 6.3 Consultar menú durante confirmación

Mantener `CONFIRMING` y `pendingOrder`. El cliente puede volver con `sí` y
confirmar el resumen vigente; si cambia un producto, recalcular el resumen.

### 6.4 Cambio de precio o disponibilidad

Si el precio cambió o el producto salió del menú:

> Antes de confirmarlo, vi que el menú se actualizó. Te muestro el resumen nuevo
> para que no confirmemos con un precio viejo.

No crear el pedido hasta recibir una nueva confirmación.

### 6.5 Confirmación con borrador inconsistente

Si llega `sí` pero `pendingOrder` está vacío o desapareció, responder:

> Parece que se perdió un detalle del pedido y no quiero inventar nada 😕
> Decime qué te gustaría pedir y lo armamos otra vez.

Pasar a `TAKING_ORDER` o reiniciar a `INITIAL` según el contexto persistido.

## 7. Después del pedido: `ORDER_PLACED`

### 7.1 Confirmación normal

> ¡Listo, pedido confirmado! 🎉
> Número de orden: **#[id]**
> Te avisamos por acá cuando esté listo. ¡Gracias por elegirnos!

### 7.2 Agradecimiento

Si el último pedido sigue en `pending` o `processing`, el agradecimiento no
cierra el seguimiento. Responder con calidez y conservar `ORDER_PLACED`:

> ¡Con mucho gusto! 😊 Tu pedido sigue en seguimiento. Si necesitás agregar
> algo o saber cómo va, escribime por acá.

Si el pedido ya está `completed` o `cancelled`, sí se puede volver a
`INITIAL` y ofrecer un pedido nuevo.

### 7.3 Nuevo pedido inmediato

Mensaje: `quiero otro pedido: 2 cafés`.

No responder solo “¿deseas hacer un nuevo pedido?” y perder el texto. La frase
`otro pedido`, `pedido nuevo` o `hacer otro pedido` tiene prioridad: reprocesar
desde `INITIAL`, detectar el pedido y mostrar el nuevo resumen. No mezclarlo
automáticamente con la orden anterior.

### 7.4 Nueva reserva o menú inmediato

Mensajes: `quiero reservar`, `ver menú`.

Reprocesar desde `INITIAL`, conservando el nuevo mensaje; no exigir que el
cliente lo repita.

### 7.5 Consulta de estado del pedido

Mensajes equivalentes:

- `¿cómo va mi pedido?`
- `¿en qué va mi orden?`
- `¿ya está listo?`
- `decime el estado de mi pedido`
- `¿cuándo llega?`

Consultar siempre el último pedido persistido del mismo tenant y teléfono; no
confiar solamente en `conversation.state`. Responder según el estado actual:

| Estado | Respuesta esperada | ¿Se puede editar? |
|---|---|---|
| `pending` | “Tu pedido sigue pendiente; el equipo lo está revisando.” | Sí |
| `processing` | “Tu pedido ya está en preparación.” | No |
| `completed` | “Tu pedido ya está listo/completado.” | No, se ofrece otro pedido |
| `cancelled` | “Tu pedido aparece como cancelado.” | No, se ofrece otro pedido |

Mientras el estado sea `pending` o `processing`, conservar el seguimiento en
`ORDER_PLACED`. Si ya no existe un pedido confirmado, explicar que todavía se
está armando o que no hay una orden reciente; nunca inventar un estado.

### 7.6 Agregar productos después de confirmar

Mensajes:

- `quiero agregar una coca`
- `sumale 2 horchatas`
- `poneme una orden de papas`
- `una horchata` (si el cliente vuelve al seguimiento y no dice “otro pedido”)

Flujo controlado:

1. Cargar el último pedido fresco.
2. Si está `pending`, extraer productos y cantidades contra el menú vigente.
3. Sumar la cantidad a un producto existente cuando el verbo sea “agregar”;
   usar la cantidad indicada como reemplazo si el cliente dice “cambiar a 3”
   o “dejar en 3”.
4. Recalcular el total y mostrar el resumen completo actualizado.
5. Guardar solo mediante `UPDATE_ORDER`, con una condición SQL que exige
   `status = 'pending'`.
6. Responder que el equipo verá el cambio y mantener `ORDER_PLACED`.

Si el producto no existe o dejó de estar disponible, no modificar nada y
mostrar una alternativa del menú. Si se reconoce una variante no disponible
(por ejemplo, `pupusa de ayote`), mencionar el ingrediente o variante faltante,
listar otras opciones de la misma familia y preguntar si desea cambiarla. Si el
mensaje no trae producto (“quiero agregar algo más”), pedir el detalle sin
llamar al cambio de base de datos.

### 7.7 Quitar o cambiar productos

Mensajes:

- `quita la coca`
- `elimina las papas`
- `cambia la hamburguesa a 3`
- `mejor dejá 2 hamburguesas`

Resolver el nombre contra el pedido actual y el menú fresco. Al quitar, borrar
solo ese producto; al cambiar, reemplazar la cantidad. No permitir que el
pedido quede vacío: si el cliente intenta quitar todo, explicar que debe dejar
al menos un producto o iniciar un pedido nuevo.

### 7.8 Notas y comentarios del pedido

Mensajes:

- `que la horchata sea de morro`
- `dejá una nota: sin cebolla`
- `comentario: la salsa aparte`
- `agregá una horchata de morro`

No tratar una indicación natural como `que la horchata sea de morro` como un
producto llamado “horchata de morro”. Conservar los productos actuales y
agregar la indicación a `orders.notes`; si también hay un producto nuevo,
guardar ambos cambios en la misma actualización. Las notas se limitan a 300
caracteres y se concatenan con las notas existentes para no perder contexto.

### 7.9 Pedido en preparación: bloqueo de cambios

Antes de extraer productos o notas, verificar el estado. Si es `processing`, no
ejecutar IA, no crear `UPDATE_ORDER` y responder:

> Te entiendo 😊 El pedido ya está en preparación, por eso ya no puedo agregar,
> quitar ni cambiar productos o notas. Cuando terminemos, con gusto armamos otro.

La verificación se repite en el servicio y en la sentencia `UPDATE`, para cubrir
la carrera en la que el equipo cambia de `pending` a `processing` mientras el
cliente escribe.

### 7.10 Cierre del seguimiento

`ORDER_PLACED` permanece activo mientras el último pedido esté `pending` o
`processing`. Cuando el panel lo marca como `completed` o `cancelled`, el
backend limpia el seguimiento y pasa la conversación a `INITIAL`, sin borrar
una reserva o pedido nuevo que ya haya comenzado.

### 7.11 Escenarios combinados

| Mensaje durante seguimiento | Resultado |
|---|---|
| `¿cómo va y agregá una coca?` | Resolver primero el cambio si está `pending`; si está `processing`, informar el bloqueo y el estado. |
| `quiero ver el menú` | Mostrar menú sin perder `ORDER_PLACED` ni el pedido. |
| `quiero reservar` | Abrir reserva nueva sin mezclarla con la orden anterior. |
| `hablar con una persona` | Avisar al equipo sin borrar el seguimiento. |
| `gracias` | Mantener seguimiento si la orden sigue abierta. |
| `otro pedido: 2 cafés` | Crear un flujo nuevo y no sumar a la orden anterior. |

## 8. Reserva: `RESERVATION_DATE`

### 8.1 Formatos aceptados

Aceptar, con zona horaria del tenant:

- `hoy a las 20:30`
- `mañana a las 8`
- `pasado mañana a la 1 pm`
- `viernes a las 20:30`
- `20/8 a las 20:30`
- `20-8-2026 20h`
- `quiero reservar mañana a las 8 para 4 a nombre de Ana`

Si la hora está sola (`8`), asumir tarde/noche según la regla actual y el
margen mínimo de 30 minutos; si esa hora ya pasó, probar el día siguiente.

### 8.2 Día sin hora

Mensaje: `mañana`, `el viernes`.

Respuesta:

> Perfecto, ¿a qué hora te gustaría venir? Por ejemplo, “8 pm” o “20:30” 😊

No inventar la hora.

### 8.3 Fecha inválida o pasada

Mensajes: `31/2 a las 8`, `ayer a las 8`, `hoy a las 10` cuando ya pasó.

Respuesta:

> No pude entender bien esa fecha 😕 Probemos con “mañana a las 8”, “viernes a
> las 20:30” o “20/8 a las 8 pm”.

No avanzar a personas ni crear la reserva.

### 8.4 Fecha a más de 90 días

Respuesta:

> Puedo tomar reservas hasta 90 días adelante. Elegí una fecha más cercana y te
> ayudo con gusto 😊

La validación debe ocurrir antes de `CREATE_RESERVATION`, no solamente en el
servicio, para que el cliente siempre reciba respuesta.

### 8.5 Zona horaria y cambio de día

La fecha local se interpreta con `tenants.timezone`, no con la zona del servidor.
Probar especialmente medianoche, horario de verano y mensajes recibidos cerca
de las 00:00 locales.

## 9. Reserva: `RESERVATION_PARTY`

Aceptar:

- `4`
- `somos 4`
- `4 personas`
- `cuatro`
- `seremos seis`

Rechazar o repreguntar:

- `25 personas`: fuera de 1 a 20;
- `no sé`: falta el dato;
- `gracias`: no es una cantidad.

Respuesta de validación:

> Necesito un número entre 1 y 20 😊 Podés responder “4”, “somos 4” o “cuatro
> personas”.

## 10. Reserva: `RESERVATION_NAME`

Aceptar:

- `Ana`
- `a nombre de Ana Pérez`
- `soy Carlos`
- `mi nombre es María`

Si se recibe una pregunta de menú, horario o ubicación, contestarla y mantener
`RESERVATION_NAME`; no guardar la pregunta como nombre.

Validar longitud de 2 a 80 caracteres y pedir solo el nombre cuando el mensaje
sea demasiado largo o ambiguo.

## 11. Confirmación de reserva: `RESERVATION_CONFIRM`

### 11.1 Confirmar

Aceptar respuestas naturales. Antes de crear:

1. verificar que la fecha siga en el futuro;
2. verificar que siga dentro de 90 días;
3. verificar que existan fecha, personas y nombre;
4. crear la reserva y reemplazar `{{RESERVATION_ID}}` por el ID real.

### 11.2 Editar

Mensajes: `cambia a las 9`, `mejor para 6`, `el nombre es Luis`, `mesa en terraza`.

Extraer solo el campo nuevo, conservar los demás y mostrar de nuevo el resumen.

### 11.3 Cancelar

Mensajes: `cancelar`, `ya no quiero reservar`, `salir`.

Limpiar el borrador y responder:

> Listo, cancelamos el proceso 😊 Cuando quieras reservar más adelante,
> escribime y lo hacemos.

## 12. Después de la reserva: `RESERVATION_PLACED`

### 12.1 Confirmación normal

> ¡Reserva confirmada! 🎉
> Número de reserva: **#[id]**
> Te esperamos con mucho gusto. Si necesitás cambiar algo, escribinos con tiempo 😊

### 12.2 Nuevo pedido o reserva

Reprocesar el mensaje nuevo desde `INITIAL` para aceptar, por ejemplo:
`quiero pedir 2 cafés` o `quiero reservar otra mesa mañana` sin pedirle al cliente
que repita la intención.

### 12.3 Agradecimiento

Responder con un cierre corto y no crear una segunda reserva.

## 13. Cambio de tema y `SWITCH_CONFIRM`

Este estado solo se usa cuando el mensaje nuevo es un flujo distinto que puede
competir con el borrador actual, no para una consulta puntual de menú o FAQ.

### 13.1 Pedido activo y el cliente quiere reservar

Guardar el pedido y el mensaje `quiero reservar`. Mostrar:

> Veo que todavía estás armando tu pedido 😊 ¿Querés seguir con eso o pausar y
> hacer la reserva? Respondé “sí” para continuar o “no” para cambiar.

### 13.2 Reserva activa y el cliente quiere pedir

Aplicar la misma regla, conservando la reserva hasta que el cliente confirme el
cambio.

### 13.3 Respuesta de continuar

Aceptar `sí`, `seguir`, `continuar`, `terminar mi pedido`, `seguir con la reserva`.
Retomar exactamente el campo o paso pendiente, no reiniciar.

### 13.4 Respuesta de cambiar

Aceptar `no`, `quiero cambiar`, `mejor hago eso`, `pausar`, `otra cosa`.
Limpiar el flujo anterior y reprocesar `originalMessage` desde `INITIAL`, para
que no se pierda el mensaje que inició el cambio.

### 13.5 Respuesta ambigua

Repetir la pregunta con ejemplos, sin tocar ningún draft:

> Para no perder lo que ya llevamos, decime una de estas dos opciones: “seguir
> con mi pedido” o “cambiar a una reserva”.

## 14. Inactividad

### 14.1 Primer aviso

Después de dos minutos en un flujo activo o con un pedido `pending`/`processing`:

> ¿Seguís por ahí? 😊 Si necesitás más tiempo no hay problema; cuando quieras,
> continuamos desde donde quedamos.

No enviar este aviso en `INITIAL` ni en `RESERVATION_PLACED`. En
`ORDER_PLACED`, enviarlo solo si el último pedido todavía está `pending` o
`processing`.

### 14.2 Cierre automático

Cinco minutos después del aviso, si no hay respuesta y el flujo es un borrador
(`TAKING_ORDER`, `CONFIRMING` o una reserva incompleta):

- volver a `INITIAL`;
- limpiar `order_draft`, `reservation_draft` y `pending_switch`;
- no crear nada;
- permitir que el próximo mensaje empiece un flujo nuevo.

Un `ORDER_PLACED` abierto no se auto-cierra por inactividad: se conserva para
que el cliente pueda preguntar por su estado o dejar un cambio cuando vuelva.
El seguimiento se cierra únicamente cuando el panel marca el pedido como
`completed` o `cancelled`.

### 14.3 Respuesta después del cierre

El siguiente mensaje se procesa normalmente; no decirle al cliente que su
conversación fue eliminada ni obligarlo a escribir una palabra especial.

## 15. Estados de pedidos y reservas enviados desde el panel

Los avisos del panel también deben ser humanos:

| Estado técnico | Pedido | Reserva |
|---|---|---|
| `pending` | “Recibimos tu pedido y lo estamos revisando.” | “Recibimos tu solicitud de reserva.” |
| `processing` | “Tu pedido ya está en preparación 🍽️” | “Tu reserva está confirmada.” |
| `completed` | “¡Buenas noticias! Tu pedido ya está listo.” | “Tu visita quedó registrada. ¡Gracias por venir!” |
| `cancelled` | “Tu pedido fue cancelado. Si querés, te ayudamos a armar otro.” | “Tu reserva fue cancelada. Cuando quieras, podemos buscar otra fecha.” |
| `seated` | — | “Tu mesa está lista 😊” |
| `no_show` | — | “La reserva quedó marcada como no asistida. Si fue un error, contactá al equipo.” |

Nunca enviar el nombre técnico en inglés (`processing`, `completed`) al cliente.

## 16. Datos que el restaurante debe configurar para cerrar los huecos de FAQ

Actualmente el tenant tiene nombre, link del menú, zona horaria, WhatsApp y
teléfono de notificación. Para que el bot responda FAQs reales sin IA
inventando, el panel debe incorporar gradualmente:

1. horarios por día y excepciones/feriados;
2. dirección y enlace de mapa;
3. métodos de pago;
4. zonas, costo y tiempo de entrega;
5. teléfono público y canal de contacto;
6. políticas de reserva, cancelación y tolerancia;
7. promociones vigentes con fecha de inicio y fin;
8. si el pedido es para salón, recoger o domicilio;
9. disponibilidad de cada producto por horario;
10. información de alergias y advertencias.

Mientras esos campos no existan, el comportamiento correcto es reconocer que
el dato no está cargado y ofrecer pedido, menú o reserva.

## 17. Aclaraciones persistentes, texto ambiguo y fallback de IA

Esta sección cubre el caso en que una respuesta corta solo tiene sentido por
la pregunta anterior: `sí`, `sii`, `sip`, `la de queso`, `la tercera`, o una
frase escrita con faltas como `pupsa de qeso`. El bot no debe tratar esos
mensajes como un primer contacto ni mandar el saludo genérico otra vez.

### 17.1 Orden de decisión obligatorio

Cada turno sigue este orden. Se intenta la opción más segura y barata antes de
pedir interpretación a IA:

1. Consultar el estado persistido, el borrador y el último pedido fresco.
2. Aplicar reglas deterministas: `sí/no`, número de opción, nombre exacto,
   coincidencia tolerante a errores y cantidades explícitas.
3. Si todavía hay varias interpretaciones posibles, llamar a la IA con una
   lista cerrada de opciones reales y el contexto de la pregunta pendiente.
4. Validar la salida de IA contra esa lista; una respuesta fuera de la lista
   equivale a `unclear`.
5. Si no hay certeza, hacer una sola pregunta concreta y guardar otra vez lo
   que se espera como respuesta. Nunca inventar, confirmar ni resetear el
   flujo por descarte.

La IA ayuda a entender escritura salvadoreña informal y errores de teclado,
pero no decide precios, disponibilidad, cantidades no expresadas, estado de la
orden ni efectos de escritura. Esos datos los valida el backend.

### 17.2 Datos persistidos por aclaración

`conversations.pending_clarification` guarda un JSON pequeño y seguro. No se
guarda un prompt ni una respuesta libre de IA.

| Tipo | Datos persistidos | Para qué sirve |
|---|---|---|
| `product_alternative` | estado de origen, ámbito (`new_order`/`existing_order`), texto original, cantidad solicitada, IDs y nombres de alternativas reales, intentos | Mantener la pregunta “¿Querés cambiarla?” hasta que el cliente elija o la descarte |
| `order_update` | estado de origen, texto original e intentos | Mantener la pregunta “¿qué querés cambiar?” cuando una orden pendiente puede modificarse pero el cliente todavía no dio el detalle |
| `intent` | estado de origen, texto original e intentos | Pedir que aclare si quería pedir, reservar, ver menú o hacer una consulta cuando el mensaje inicial no se entendió |

Al llegar un mensaje nuevo, esta aclaración tiene prioridad sobre la ruta
genérica. Las consultas de estado del pedido conservan la aclaración; los
estados terminales la limpian.

### 17.3 Variante no disponible y respuesta posterior

Ejemplo completo:

1. Cliente: `agrega 2 pupusas de ayote`.
2. Bot: “Actualmente no contamos con ayote en esa preparación. Sí tenemos
   Pupusa, Pupusa de Queso y Pupusa de Frijol. ¿Querés cambiarla por alguna?”
3. Persistir `product_alternative` con cantidad `2` y solamente los IDs de
   esas pupusas disponibles.
4. Cliente: `sí`, `sii`, `sip`, `simón` o `dale`.
5. Bot: “¡Claro! ¿Cuál preferís para cambiar las 2? 1) ... 2) ... 3) ...”
   Mantener la misma aclaración. No decir “¿En qué puedo ayudarte hoy?”.
6. Cliente responde `2`, `pupusa de queso`, `la de queso`, `pupsa de qeso` o
   una frase equivalente con cantidad explícita.
7. Resolver la opción real. Si no dijo una nueva cantidad, conservar `2`; si
   escribió `1 pupusa de queso`, usar `1` porque fue explícito.
8. Para un pedido nuevo, reconstruir el resumen y pedir confirmación. Para un
   pedido existente `pending`, sumar la alternativa al pedido actual y mostrar
   el total actualizado.

La palabra `sí` por sí sola nunca selecciona un producto: solo confirma que
quiere elegir una alternativa. Eso evita que el bot adivine entre queso,
frijol u otra opción.

### 17.4 Cambio genérico de una orden pendiente

Ejemplo: el cliente escribe `quiero hacer un cambio a mi pedido` o `quiero
agregar algo más`, pero todavía no nombra producto, cantidad ni nota.

1. Verificar que el último pedido siga `pending`.
2. Guardar `order_update` y responder: “Claro, tu pedido sigue pendiente y
   todavía puedo realizar modificaciones. Decime qué producto o cantidad querés
   agregar, quitar o cambiar, o escribime la nota que querés dejar.”
3. Si responde `sí`, `sii`, `sip` o `simón`, repetir esa pregunta concreta;
   no volver a `INITIAL` ni hacer un cambio vacío.
4. Si responde una indicación real (`agrega una coca`, `quita una pupusa`,
   `que la horchata sea de morro`), usar el extractor y parsers habituales,
   mostrar el resultado y limpiar la aclaración.
5. Si escribe `no`, `nop` o `nel`, no modificar la orden y cerrar solamente
   esa pregunta pendiente.
6. Si el equipo cambió el pedido a `processing`, `completed` o `cancelled`,
   bloquear el cambio y limpiar `order_update` antes de responder.

### 17.5 Matriz de respuestas ambiguas

| Contexto pendiente | Mensaje del cliente | Resultado esperado |
|---|---|---|
| Alternativas de producto | `si`, `sii`, `sip`, `simón` | Enumerar alternativas y seguir esperando elección |
| Alternativas de producto | `no`, `nop`, `nel`, `mejor no` | No modificar nada, limpiar la aclaración y retomar el estado anterior |
| Alternativas de producto | `1`, `2)`, `opción 3` | Elegir por índice y conservar cantidad original |
| Alternativas de producto | `pupsa de qeso`, `la de frijol` | Coincidencia tolerante; elegir solo si hay una alternativa inequívoca |
| Alternativas de producto | `la tercera`, texto poco claro | IA recibe solo las alternativas actuales; si no da una opción válida, repreguntar sin cambiar nada |
| Alternativas de producto | `cómo va mi pedido` | Responder el estado fresco y conservar la alternativa para después |
| Alternativas de producto | `ver el menú` o una FAQ | Contestar la consulta y conservar la alternativa pendiente |
| Alternativas de producto | producto cambió a `processing` | Bloquear cualquier cambio, limpiar la aclaración y explicar que ya está en preparación |
| Alternativas de producto | producto `completed`/`cancelled` | Limpiar seguimiento y ofrecer pedido nuevo; nunca aplicar el cambio atrasado |
| Cambio genérico de orden | `sí`, `sii`, `sip`, `simón` | Repetir “decime qué querés agregar, quitar, cambiar o anotar”; no reiniciar el chat |
| Cambio genérico de orden | texto con producto o nota | Extraer y validar el cambio contra la orden `pending` y el menú fresco |
| Cambio genérico de orden | `no`, `nop`, `nel` | Conservar la orden como está y limpiar solo la pregunta de cambio |
| Intención desconocida | `sí` | Repetir las cuatro opciones de forma humana, sin saludo genérico ni acción automática |
| Intención desconocida | `1`, `2`, `3`, `4` | Ir a pedido, reserva, menú o pregunta respectivamente |
| Intención desconocida | `kiero peddir`, `qiero rservar` | Intentar IA acotada; si hay confianza, abrir el flujo correspondiente; si no, pedir una aclaración concreta |
| Cualquier aclaración | dos o más respuestas incomprensibles | Mantener el contexto, explicar que no se quiere asumir y ofrecer número/nombre o atención humana |

### 17.6 Fallback de IA acotado

La llamada de aclaración usa temperatura cero y devuelve únicamente:

```json
{
  "action": "choose_option | affirmative | negative | order | reservation | menu | faq | unclear",
  "option_id": "solo un ID previamente entregado o null"
}
```

Controles:

1. Para una alternativa, `option_id` debe existir en las alternativas
   persistidas y seguir disponible en el menú fresco.
2. Para intención, solo se aceptan `order`, `reservation`, `menu` o `faq`.
3. `unclear` nunca cambia el pedido y genera una pregunta de aclaración humana.
   Una excepción, timeout o IA no configurada tampoco cambian nada: el flujo
   continúa con el parser determinista y una guía cautelosa para el cliente.
4. La IA no recibe permisos para ejecutar SQL, actualizar órdenes, crear
   reservas ni producir texto final libre para el cliente.
5. Antes de actualizar una orden se revisa de nuevo que su estado sea
   `pending`; el servicio de órdenes vuelve a validarlo al guardar.

### 17.7 Escenarios de aceptación de esta mejora

- [ ] `agrega 2 pupusas de ayote` conserva alternativas e IDs reales.
- [ ] Después de esa pregunta, `sí`, `sii`, `sip` y `simón` nunca producen un
  saludo de `INITIAL`.
- [ ] Un número, nombre exacto o typo inequívoco aplica la alternativa correcta
  con la cantidad original.
- [ ] Una opción ambigua usa IA solo como resolver de lista cerrada.
- [ ] Si IA falla o no está segura, no se modifica el pedido y se pregunta una
  opción concreta.
- [ ] `no` no altera el pedido ni deja una aclaración vieja en la conversación.
- [ ] Después de “quiero hacer un cambio a mi pedido”, `sí` vuelve a pedir el
  detalle del cambio y nunca muestra la bienvenida.
- [ ] `cómo va mi pedido` tiene prioridad y conserva el contexto cuando la
  orden sigue `pending`.
- [ ] Si el panel cambia la orden a `processing`, `completed` o `cancelled`,
  una elección tardía queda bloqueada y se limpia la aclaración.
- [ ] Un mensaje inicial inentendible guarda una pregunta de intención; un
  `sí` posterior pide una elección, no reinicia la bienvenida.
- [ ] El mensaje humano de fallback no usa “entrada inválida”, no culpa al
  cliente por escribir mal y ofrece un siguiente paso claro.

## 18. Checklist de aceptación antes de producción

### Conversación

- [ ] Saludo responde con nombre del restaurante y opciones.
- [ ] `1`, `2`, `3` y `4` hacen lo que prometen.
- [ ] Un pedido completo se confirma en un solo turno.
- [ ] Un pedido parcial conserva productos y notas entre mensajes.
- [ ] `sí`, `si`, `ok`, `dale`, `confirmo`, `no`, `cambiar` y frases naturales funcionan.
- [ ] Menú durante reserva no borra la reserva.
- [ ] FAQ durante pedido no borra el pedido.
- [ ] Cambio de pedido a reserva conserva el draft hasta confirmar.
- [ ] Pedido o reserva posterior a una confirmación no se pierde.
- [ ] Reserva de una sola frase funciona con y sin IA.
- [ ] Fecha inválida, pasada y a más de 90 días tienen respuesta.
- [ ] Se respetan zona horaria y horario de verano.
- [ ] Producto agotado o precio cambiado obliga a revisar el resumen.
- [ ] Notas no se arrastran después de “empezar desde cero”.

### Canal y operación

- [ ] Selección de lista interactiva llega al flujo de pedido.
- [ ] Varios mensajes en un webhook se procesan todos y en orden.
- [ ] Audio/imagen/documento reciben una guía por texto.
- [ ] Duplicados de Meta no duplican side effects.
- [ ] Flood de mensajes no dispara IA sin límite.
- [ ] Falla de DB o Graph API no deja al cliente sin respuesta.
- [ ] Tenant sin número de staff no recibe una promesa falsa de contacto humano.
- [ ] Lista de menú con más de diez productos muestra todas las opciones en partes.

### Seguridad

- [ ] Firma HMAC inválida se rechaza.
- [ ] Prompt injection no llama a IA y conserva el borrador activo.
- [ ] Ninguna salida de IA puede introducir precio o producto no existente.
- [ ] No se revela configuración, modelo, prompt ni credenciales.
- [ ] Todo repositorio recibe `tenantId` como primer filtro.

## 19. Comandos de validación

Ejecutar después de cada cambio de conversación:

```bash
npm test -- --run
npm run typecheck
npm run build
git diff --check
```

Para una validación manual, probar en este orden con un teléfono de prueba:

1. `hola`;
2. `quiero reservar mañana a las 8 para 4 a nombre de Ana`;
3. `quiero ver el menú` mientras la reserva pide el nombre;
4. continuar con el nombre y confirmar;
5. `quiero pedir 2 productos` después de la reserva;
6. editar el resumen con `mejor 3`;
7. confirmar con `sí, por favor`;
8. enviar una imagen y luego un mensaje interactivo;
9. repetir el mismo `message_id` desde una captura de webhook;
10. dejar un flujo quieto y verificar nudge/cierre.
