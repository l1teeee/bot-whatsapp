# Configuracion de Google Calendar

## Que consigue esto

Con Google Calendar configurado, cada reserva confirmada aparece automaticamente en el calendario de Google del restaurante. Cuando cambia la fecha, la cantidad de personas o el nombre del cliente, el evento se actualiza. Si se cancela la reserva o el cliente no asiste, el evento desaparece.

Sin esta configuracion, el bot y el panel funcionan exactamente igual que siempre: la seccion de Google Calendar aparece como no configurada y no se rompe nada.

## Pasos en Google Cloud

### 1. Crear un proyecto

1. Ve a https://console.cloud.google.com
2. Click en el selector de proyecto (arriba a la izquierda)
3. Click en "Nuevo proyecto"
4. Nombre: puedes usar algo como "WhatsApp Bot Calendar"
5. Espera a que Google cree el proyecto. Click para cambiar a el cuando este listo

### 2. Habilitar Google Calendar API

1. En la barra de busqueda, escribe "Google Calendar API"
2. Click en el resultado
3. Click en "Habilitar"
4. Espera a que se active

### 3. Configurar la pantalla de consentimiento OAuth

1. En el menu de la izquierda, ve a "OAuth consent screen" (bajo "Apis and services")
2. Tipo de usuario: selecciona "Externo"
3. Click "Crear"
4. Rellena los campos obligatorios:
   - **Nombre de la app**: WhatsApp Bot
   - **Email de asistencia**: tu email
   - En "Datos de contacto del desarrollador", agrega tu email
5. Click "Guardar y continuar"
6. En "Scopes", click "Agregar o quitar scopes"
7. En el cuadro de busqueda, pega exactamente esto:
   ```
   https://www.googleapis.com/auth/calendar.events
   ```
8. Selecciona el scope que aparece
9. Click "Actualizar"
10. Click "Guardar y continuar" varias veces hasta finalizar

### 4. Crear credenciales OAuth 2.0

1. En el menu, ve a "Credentials" (Credenciales)
2. Click en "Crear credenciales", luego "ID de cliente OAuth 2.0"
3. Tipo de aplicacion: selecciona "Aplicacion web"
4. Nombre: puedes llamarlo "WhatsApp Bot Backend"
5. En "URIs de redireccionamiento autorizados", click "Agregar URI"
6. Pega EXACTAMENTE esto:
   ```
   https://backend-production-ed49.up.railway.app/api/integrations/google/callback
   ```

   **ADVERTENCIA**: Si esta URL no coincide caracter por caracter, Google devolvera el error `redirect_uri_mismatch` y no funcionara nada. Copia y pega, no escribas a mano.

7. Click "Crear"
8. Se abrira una ventana con tus credenciales. Copia estos dos valores:
   - **Client ID**
   - **Client Secret**

Guardalos en un lugar seguro. No los compartas ni los subas al repositorio.

## Variables en Railway

Las variables `GOOGLE_CLIENT_ID` y `GOOGLE_CLIENT_SECRET` son credenciales de la aplicacion y por tanto globales, igual que `META_APP_SECRET`. Lo que varia por restaurante es la autorizacion del usuario, que se guarda cifrada en la base de datos.

1. Ve al proyecto en Railway
2. En el servicio `backend`, abre la seccion "Variables"
3. Agrega dos variables nuevas:
   - `GOOGLE_CLIENT_ID`: pega el Client ID que copiaste
   - `GOOGLE_CLIENT_SECRET`: pega el Client Secret que copiaste

El servicio se redespliega solo al guardar las variables.

### Variable opcional: GOOGLE_REDIRECT_URI

Normalmente no es necesaria. Solo tocala si mas adelante cambias el dominio del backend. El valor por defecto es:
```
https://backend-production-ed49.up.railway.app/api/integrations/google/callback
```

## Como conectar un restaurante

Una vez que las variables estan en Railway:

1. Accede al panel como dueno (owner)
2. Ve a "Configuracion" (Settings)
3. Busca la tarjeta "Google Calendar"
4. Click en el boton de conectar
5. Elige la cuenta de Google del restaurante
6. Google pedira permiso. Acepta
7. Se redirige de vuelta al panel
8. La tarjeta debe mostrar "Conectado"

Eso es todo. Las reservas confirmadas ya aparecen en el calendario.

## El obstaculo real: usuarios de prueba y verificacion de Google

Mientras tu aplicacion este sin verificar por Google, solo ciertas cuentas pueden conectarse: las que agregues como "usuarios de prueba".

### Para un restaurante propio

Si solo quieres conectar tu propia cuenta de Google:

1. En Google Cloud, ve a "OAuth consent screen"
2. Baja a "Usuarios de prueba"
3. Click "Agregar usuarios"
4. Agrega la cuenta de Google del restaurante
5. Listo. Esa cuenta puede conectarse

No necesitas verificacion. El tope es 100 usuarios de prueba.

### Para clientes reales

Si quieres que cualquiera pueda conectar su calendario:

1. La app necesita ser verificada por Google
2. Esto tarda varias semanas
3. Google pide:
   - Una politica de privacidad publica (este proyecto ya sirve una en `/privacy`)
   - Un video corto demostrando el uso del scope (conectarse y crear un evento)
   - Responder preguntas sobre por que necesitas acceso al calendario

Es un proceso manual. Si solo tienes un restaurante o unos pocos, agregar usuarios de prueba es mas rapido.

## Problemas frecuentes

### Error: redirect_uri_mismatch

Significa que la URL de redireccionamiento en Google Cloud no coincide exactamente con la que el backend usa.

**Solucion**: Ve a Google Cloud, Credentials, edita el cliente OAuth, y verifica caracter por caracter que sea:
```
https://backend-production-ed49.up.railway.app/api/integrations/google/callback
```

### Error: access_denied o "Acceso denegado"

Google rechaza la autorizacion porque la cuenta de Google no esta en la lista de usuarios de prueba.

**Solucion**: Agrega la cuenta a "OAuth consent screen" > "Usuarios de prueba" (ver seccion anterior).

### El boton dice "Conectado" pero nada aparece en el calendario

Si el usuario revoca el acceso desde su cuenta de Google (https://myaccount.google.com/permissions), la autorizacion se invalida.

**Solucion**: Click en "Desconectar" en el panel, luego "Conectar" de nuevo para volver a autorizar.

### Los eventos aparecen con la hora corrida

El evento se crea con la zona horaria del restaurante, que vive en la columna
`timezone` de la tabla `tenants` y vale `America/Mexico_City` por defecto.

Todavia no hay campo para cambiarla en el panel: hoy solo se puede tocar con un
`PATCH /api/settings` mandando `{ "timezone": "America/El_Salvador" }`. Si el
restaurante no esta en esa zona, cambiala antes de conectar el calendario.

### Los eventos no se crean ni se borran

Una reserva solo genera evento cuando pasa a `confirmed`. En `pending` no se
crea nada a proposito: una reserva sin confirmar no es un compromiso.

Si aun asi no aparece, mira los logs del backend con
`railway logs --service backend`. Los fallos de Google se registran pero nunca
interrumpen la reserva, asi que el error queda ahi y no en la interfaz.

## Que pasa si no configuras nada

- El bot funciona igual
- El panel funciona igual
- La tarjeta de Google Calendar aparece como "no configurado"
- Nada se rompe

Las variables son opcionales a proposito. Puedes configurarlas cuando quieras, incluso meses despues de que el restaurante este en produccion.
