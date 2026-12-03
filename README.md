# Spa Diosa: agendamiento de citas por WhatsApp

Bot de WhatsApp que atiende a las clientas, les pregunta con qué encargada quieren su cita
(**Yuri**, **Ivon** o **Maria**), revisa la disponibilidad real y **reserva el horario de inmediato** si hay
cupo. Si la hora está ocupada, propone la hora libre más cercana. Luego le escribe a la encargada desde
el WhatsApp de Spa Diosa para que **acepte o rechace** la cita (responde *SI* o *NO*), y le avisa la respuesta a la clienta.

**No usa la API de Meta:** el bot se conecta al WhatsApp del spa como *dispositivo vinculado*, igual que
WhatsApp Web, escaneando un QR desde el panel. No hay que crear cuentas en Meta, ni plantillas, ni pagar
por mensaje. Ver [Cuidado del número](#cuidado-del-número-anti-bloqueo).

| Encargada | Duración de cada cita |
|-----------|-----------------------|
| Yuri      | 2 h                   |
| Ivon      | 3 h                   |
| Maria     | 2 h 30 min            |

**Horario:** 7:30 am – 12:00 pm y 1:30 pm – 6:00 pm, de lunes a sábado (configurable).
Una cita debe empezar y terminar dentro del mismo bloque: no puede atravesar el almuerzo ni pasarse de las 6 pm.

## Ejemplo: dos clientas escriben al mismo tiempo

1. La clienta **X** pide a Yuri a las **2:00 pm**: queda agendada de 2:00 a 4:00 pm.
2. La clienta **Y** pide a Yuri a las **2:30 pm** en el mismo instante. El bot responde:

   > ⏰ Lo siento, a las 2:30 pm Yuri ya está ocupada (cada cita con ella dura 2 h).
   > Te puedo agendar a las **4:00 pm**, que es cuando Yuri queda libre.
   > 1️⃣ Agendar a las 4:00 pm · 2️⃣ Agendar a las 10:00 am · 3️⃣ Ver todos los horarios

Aunque los dos mensajes lleguen en el mismo milisegundo, **nunca se crean dos citas cruzadas**: cada
agendamiento toma un candado exclusivo por encargada (y un *advisory lock* en Postgres), vuelve a leer
la agenda y solo entonces guarda. Hay una prueba automática que lanza 20 solicitudes simultáneas y
verifica que solo una gane.

> Si quieres dejar unos minutos de descanso entre citas (por ejemplo 10 min de limpieza), cambia
> `BUFFER_MINUTES=10`. Con eso, en el ejemplo anterior la sugerencia sería las 4:10 pm.

## Confirmación de las encargadas

```
Clienta: "cita con Yuri el viernes a las 2 pm"
Bot → clienta:  📝 Tu cita quedó reservada (#12). Ya le avisamos a Yuri…      (horario bloqueado)
Bot → Yuri:     🔔 Nueva cita: Ana, viernes 4 de diciembre, 2:00 pm a 4:00 pm
                ¿La aceptas? Responde ✅ SI para aceptar · ❌ NO para rechazar

Yuri: "si" → clienta: "✅ ¡Buenas noticias, Ana! Yuri confirmó tu cita…"
Yuri: "no" → clienta: "😔 Lo sentimos, Ana. Yuri no tiene disponibilidad el viernes 4 de diciembre a las
                       2:00 pm porque tiene un asunto pendiente. Escribe agendar para elegir otro horario…"
             (el horario queda libre otra vez)
```

- Mientras la encargada no responde, la cita queda **pendiente** y el horario sigue bloqueado, así que nadie más puede tomarlo.
- La encargada responde **SI** / **NO** (también entiende *1*/*2*, *acepto*, *ok*, *no puedo*…).
  Si tiene varias citas sin responder, puede **citar** (responder) el aviso de esa cita, o escribir el código: **SI 12**.
- Solo la encargada de esa cita puede responderla, y solo cuenta la primera respuesta.
- Si la clienta cancela, la encargada recibe un aviso.
- Las encargadas pueden escribir **agenda**, **agenda mañana** o **citas 15/12** para ver su agenda.
- **Todo lo demás que escriba una encargada se ignora** (saludos, conversación, fotos, un "ok" o "si"
  cuando no tiene citas pendientes): el bot solo reacciona a respuestas de citas y al pedido de agenda.
- Si una encargada no tiene número configurado, sus citas se confirman solas.

Los números se configuran en `WORKER_PHONE_YURI`, `WORKER_PHONE_IVON` y `WORKER_PHONE_MARIA` (con código de país, ej. `573001234567`).
Cada encargada debe **guardar el número del spa** en sus contactos y escribirle una vez.

## Cómo agenda el bot

Pasos: **nombre → qué se va a hacer (tipo de uñas) → encargada → día → hora → confirmación**.

- Entiende fechas como lo haría una persona, según el calendario del spa (hora de Colombia):
  si hoy es jueves 3 de diciembre, *"hoy a las 2 pm"* es **jueves 3 de diciembre a las 2:00 pm** y
  *"mañana"* es **viernes 4 de diciembre**. También *pasado mañana*, *el viernes*, *15/12*, *20 de diciembre*.
- **Antes de guardar, pide confirmación** mostrando la cita completa
  (*"📅 Día: hoy, jueves 3 de diciembre · 🕐 2:00 pm a 4:00 pm"*). La clienta responde *1/si* o *2* para cambiar.
- Si la clienta escribe todo junto (*"Soy Laura, quiero uñas acrílicas con Yuri mañana a las 2 pm"*),
  el bot lo aprovecha y solo pregunta lo que falte.
- Reconoce tipos de uñas comunes (acrílicas, semipermanente, gel, polygel, press on, esculpidas, kapping,
  base rubber, dipping, francesa, decoración, manicure, pedicure, retiro); si escribe otro, lo guarda tal cual.
  El tipo aparece en el aviso a la encargada y en el panel.

## Conversación sin spam (pensado para un número con mucho flujo)

| Situación | Qué hace el bot |
|---|---|
| La saludan varias veces ("hola", "buenas"…) | Envía el menú **una sola vez** (cada 5 h). Los demás saludos se ignoran. |
| Comentarios que no tienen que ver con citas | Se **ignoran**. Solo el primer mensaje de alguien nuevo recibe el menú. |
| Saludo o comentario a mitad del agendamiento | No reinicia nada: recuerda la pregunta **una vez** y luego espera en silencio la respuesta. |
| Termina de agendar (o cancela) | Avisa *"Con esto cerramos este chat"* y **no responde nada más** por 5 h; pasado ese tiempo, si vuelve a escribir, el bot la atiende de nuevo, salvo que escriba *menu*, *agendar*, *cancelar* o *mis citas*. La confirmación de la encargada sí le llega. |
| Stickers, fotos, videos, documentos | Se **ignoran por completo** (aunque la foto traiga texto). |
| Audios o notas de voz | Responde que no puede escuchar audios y pide escribir **día y hora, tipo de uñas y nombre** (máximo una vez cada 30 min). |
| Un error técnico | Avisa como máximo una vez cada 10 minutos. |
| Tope por chat | Nunca más de 12 mensajes del bot a una misma clienta en 10 minutos. |

Con mucho flujo, cada chat se atiende en paralelo (el *escribiendo…* de una clienta no hace esperar a otra) y
solo la salida a la red va de a un mensaje. Un vigilante reconecta WhatsApp solo si la conexión se queda colgada,
y un error en un mensaje nunca tumba el bot.

## Cuidado del número (anti-bloqueo)

Conectarse como dispositivo vinculado no es la API oficial de Meta, así que el bot está hecho para
comportarse como una persona atendiendo su WhatsApp. Es la misma base (Baileys 6.7.24 con su parche de
entrega) de otro bot que lleva meses funcionando sin bloqueos, con protecciones adicionales:

| Protección | Qué hace |
|---|---|
| Navegador normal, sin "en línea" | Se presenta como Chrome en Ubuntu y no se marca en línea al conectar; el celular del spa sigue recibiendo notificaciones. |
| Ritmo humano | Marca como leído, muestra *escribiendo…* 1–3,5 s según el largo del texto, y deja 0,7–1,5 s entre mensajes. Envía uno a la vez. |
| Nunca escribe primero a desconocidos | Solo responde a quien escribió, y avisa a las encargadas (que tienen guardado el número). |
| Freno anti-bucle | Si un chat manda más de 8 mensajes en un minuto o 40 en 10 minutos (por ejemplo otro bot), se le deja de responder 30 min. |
| Límite por hora | Máximo `WA_MAX_PER_HOUR` mensajes (400) por hora para todo el número, y `WA_MAX_PER_CHAT` (12) por chat cada 10 min. |
| Atención manual | Si la dueña responde un chat a mano desde el celular, el bot se calla ahí 5 h. Escribir **/bot** en ese chat lo reactiva. |
| Solo chats individuales | Ignora grupos, estados, canales y difusiones. |
| Sin mensajes viejos | Al **vincular** el número solo atiende los mensajes que llegan desde ese instante: nunca responde chats anteriores ni pendientes. Tras un reinicio solo atiende lo de los últimos 2 minutos. |
| Sesión persistente | La sesión se guarda en Supabase: reiniciar o desplegar **no** obliga a escanear el QR otra vez (vincular una y otra vez es mala señal). |
| Una sola conexión | Un candado en Postgres impide que durante un despliegue haya dos conexiones a la vez con la misma sesión. |
| Reconexión con calma | Si se cae, reintenta con esperas crecientes (hasta 5 min), nunca en ráfaga. |

**Buenas prácticas para el spa:** usar un número que ya tenga uso normal (no uno recién creado),
no enviar mensajes masivos ni publicidad desde ese número, y no cerrar la sesión desde el celular.

## Velocidad de respuesta

- **Sin inteligencia artificial en el flujo:** las respuestas salen de código propio en milisegundos. Un modelo
  como Gemini o Grok tarda 1 a 5 s por respuesta, cobra por uso y puede inventar horarios o confirmar citas
  que no existen. Para agendar, el código fijo es más rápido y más seguro.
- La pausa de *escribiendo…* (1–3,5 s) es a propósito, para parecer una persona.
- **Keep-alive:** en Render el bot se visita solo cada 10 minutos para que el plan gratuito no lo apague
  y siga conectado a WhatsApp (se desactiva con `KEEP_ALIVE=false`).

## Arquitectura

```
WhatsApp del spa ◄─ dispositivo  ┌──────────── contenedor Docker (Render) ────────────┐
 (vinculado por QR)   vinculado ─►│  bot/        Node.js + Baileys + Express           │
                                  │              conversación, encargadas, /admin      │
                                  │                      │ HTTP interno (127.0.0.1)     │
                                  │  scheduler/  Python + FastAPI                      │
                                  │              horarios, duraciones, anti-choques     │
                                  └──────────────────────┬──────────────────────────────┘
                                                         ▼
                                       Postgres gratuito (Supabase): citas + sesión de WhatsApp
```

- **`bot/`** (Node.js): recibe los mensajes, maneja la conversación y responde por WhatsApp.
  Entiende frases como *"quiero cita con maria mañana a las 3 pm"*, *"el viernes"*, *"15/12"*, *"2 y media"*.
- **`scheduler/`** (Python): es la única fuente de verdad de la agenda. Calcula horas libres,
  valida y guarda las citas sin choques.
- Ambos corren en **un solo servicio gratuito de Render** (Docker).

### Lo que puede hacer la clienta

- **Agendar**: nombre, encargada, día y hora. Si hay cupo, la cita queda agendada de inmediato.
- **Ver mis citas** y **cancelar** una cita (el horario queda libre al instante).
- Escribir **menu** en cualquier momento para volver al inicio.

### Panel para las encargadas

`https://TU-APP.onrender.com/admin?token=TU_ADMIN_TOKEN` muestra la agenda del día por encargada,
con flechas para moverse entre días y enlace directo al WhatsApp de cada clienta.

`https://TU-APP.onrender.com/admin/whatsapp?token=TU_ADMIN_TOKEN` muestra el estado de la conexión y
permite **vincular el número** (QR o código de 8 letras) o desvincularlo.

## Probar en tu computador

Requisitos: Node.js 20+ y Python 3.11+.

```bash
# 1. Motor de agenda (Python)
cd scheduler
python -m venv .venv
.venv\Scripts\activate            # Windows  (Mac/Linux: source .venv/bin/activate)
pip install -r requirements-dev.txt
pytest                            # pruebas
uvicorn app.main:app --port 8000

# 2. En otra terminal: el bot (Node.js)
cd bot
npm install
npm test                          # pruebas
npm run chat                      # chatea con el bot en la terminal
npm run chat -- 573111111111      # en otra terminal, simula a una segunda clienta
```

## Desplegar en Render (plan gratuito)

### 1. Base de datos gratuita (obligatoria)

El disco de Render en el plan gratuito **se borra cada vez que el servicio se reinicia o se duerme**,
así que las citas deben guardarse en un Postgres externo. Opciones gratuitas:

- **[Neon](https://neon.tech)** (recomendado): crea un proyecto y copia la *connection string*.
- **[Supabase](https://supabase.com)**: Project Settings › Database › Connection string (usa el *Session pooler*).

Debe verse así: `postgresql://usuario:clave@host/db?sslmode=require`. Las tablas se crean solas.

> La base Postgres gratuita de la propia Render se elimina a los 30 días; por eso se recomienda Neon o Supabase.

### 2. Crear el servicio en Render

1. Entra a [dashboard.render.com](https://dashboard.render.com) › **New** › **Blueprint**.
2. Conecta el repositorio `Chatbot-SPA`. Render lee `render.yaml` y crea el servicio **chatbot-spa** (free, Docker).
3. Completa `DATABASE_URL` y los números de las encargadas. `ADMIN_TOKEN` se genera solo (lo ves en *Environment*).
4. Cuando termine el deploy, abre `https://TU-APP.onrender.com/health`: debe responder `{"ok":true,…}`.

### 3. Vincular el WhatsApp del spa

1. Abre `https://TU-APP.onrender.com/admin/whatsapp?token=TU_ADMIN_TOKEN` en un computador.
2. En el celular del spa: WhatsApp Business › **Dispositivos vinculados** › **Vincular un dispositivo** y escanea el QR.
   (Si solo tienes el celular, usa la opción **código de 8 letras** › *Vincular con el número de teléfono*.)
3. La página pasa a **Conectado**. Listo: la sesión queda guardada en la base de datos.

### 4. Evitar que el bot se duerma

En el plan gratuito, Render apaga el servicio tras 15 minutos sin tráfico. El bot trae un **keep-alive** que se
visita solo cada 10 minutos, así que no se duerme y sigue conectado a WhatsApp. Las 750 horas gratuitas al mes
de Render alcanzan para tenerlo encendido todo el mes. Como respaldo, puedes crear un monitor gratuito en
[UptimeRobot](https://uptimerobot.com) que visite `https://TU-APP.onrender.com/health` cada 5 minutos.

## Configuración (variables de entorno)

| Variable | Por defecto | Descripción |
|---|---|---|
| `WORK_BLOCKS` | `07:30-12:00,13:30-18:00` | Bloques de atención |
| `WORK_DAYS` | `1,2,3,4,5,6` | Días laborales (1 = lunes … 7 = domingo) |
| `DURATION_YURI` / `_IVON` / `_MARIA` | `120` / `180` / `150` | Minutos por cita |
| `BUFFER_MINUTES` | `0` | Descanso entre citas |
| `MIN_NOTICE_MINUTES` | `30` | Anticipación mínima para citas del mismo día |
| `MAX_ACTIVE_PER_CLIENT` | `3` | Citas futuras máximas por número |
| `MAX_DAYS_AHEAD` | `60` | Hasta cuántos días adelante se puede agendar |
| `TZ_NEGOCIO` | `America/Bogota` | Zona horaria del spa |
| `BUSINESS_NAME` | `Spa Diosa` | Nombre que usa el bot al saludar |
| `WORKER_PHONE_YURI` / `_IVON` / `_MARIA` | vacío | WhatsApp de cada encargada; vacío = se confirma sola |
| `DATABASE_URL` | vacío | Postgres para citas y sesión de WhatsApp (sin ella: SQLite y carpeta local) |
| `ADMIN_TOKEN` | vacío | Clave del panel `/admin` y de la vinculación de WhatsApp |
| `WA_MAX_PER_HOUR` | `400` | Máximo de mensajes enviados por hora |
| `WA_MAX_PER_CHAT` | `12` | Máximo de mensajes del bot a una clienta cada 10 min (las encargadas no tienen tope) |
| `CHAT_CLOSED_HOURS` | `5` | Horas que el chat queda cerrado tras agendar o cancelar |
| `GREETING_COOLDOWN_HOURS` | `5` | El menú de bienvenida se envía una vez en este tiempo |
| `MANUAL_MUTE_HOURS` | `5` | Horas que el bot se calla en un chat tras una respuesta manual |
| `WHATSAPP` | activo | `off` para arrancar sin conectarse (pruebas con el simulador) |
| `KEEP_ALIVE` | activo en Render | `false` para desactivar la auto-visita |
| `SESSION_TTL_MINUTES` | `30` | Tras este tiempo sin escribir, la conversación reinicia |
| `ENABLE_SIMULATOR` | `false` | Activa `POST /simulate` (requiere cabecera `x-admin-token`) |

Ver también [.env.example](.env.example).

## Estructura (arquitectura hexagonal)

El código está organizado en capas, de adentro hacia afuera. Cada capa solo
conoce a las de adentro, así que para entender el negocio basta leer
`domain/` y `application/`, sin pensar en WhatsApp, HTTP ni bases de datos.

| Capa | Qué contiene | Ejemplo |
|---|---|---|
| **domain** | Reglas puras: sin red, sin base de datos | "mañana a las 2 pm" → 2026-12-04 14:00 |
| **application** | Casos de uso y **puertos** (lo que necesitan del exterior) | agendar, confirmar con la encargada |
| **adapters** | Implementaciones concretas de los puertos | Baileys, Express, FastAPI, Postgres |
| **index.js / main.py** | Arranque: conecta adaptadores con casos de uso | |

```
bot/                                   Node.js — el bot de WhatsApp
  src/domain/
    calendar.js                        fechas y horas en español ("hoy", "viernes", "2 y media")
    clientRequest.js                   servicio pedido ("acrílicas") y nombre ("soy Laura")
    workerAnswer.js                    respuestas de las encargadas ("SI 12", "no")
    text.js                            normalizar texto (tildes, mayúsculas)
  src/application/
    ports.js                           puertos AgendaPort y MessagingPort, AgendaError
    clientConversation.js              conversación con la clienta (nombre → servicio → … → confirmar)
    workerDesk.js                      avisos a las encargadas y sus respuestas SI / NO
    messageRouter.js                   decide quién atiende cada mensaje, en orden por persona
  src/adapters/
    agenda/httpAgendaClient.js         AgendaPort → API del motor de agenda (Python)
    whatsapp/baileysClient.js          MessagingPort → WhatsApp (Baileys) + protecciones anti-bloqueo
    whatsapp/postgresSession.js        sesión de WhatsApp en Postgres y candado de una sola conexión
    http/server.js, http/adminPage.js  panel /admin, vinculación, /health, simulador
  src/config.js                        variables de entorno
  src/index.js                         arranque (conecta todo)
  scripts/fix-baileys.js               parche de entrega de mensajes de Baileys

scheduler/                             Python — el motor de agenda
  app/domain/
    models.py                          Worker, Appointment, BusinessRules, estados
    schedule.py                        cálculo de horas libres y sugerencias
    errors.py                          BookingError (códigos como "unavailable")
  app/application/
    ports.py                           puertos AppointmentRepository y Clock
    booking.py                         BookingService: disponibilidad, agendar sin cruces, responder, cancelar
  app/adapters/
    persistence/sqlalchemy_repository.py  Postgres/SQLite + candados por encargada
    http/api.py                        API FastAPI (solo traduce HTTP ↔ casos de uso)
    clock.py                           hora real del negocio
  app/config.py                        encargadas, duraciones, horario (variables de entorno)
  app/main.py                          arranque (conecta todo)

Dockerfile, start.sh                   contenedor único Node + Python
render.yaml                            blueprint de Render (plan free)
```

**Ejemplo:** para cambiar WhatsApp por otro canal solo se escribe un adaptador
nuevo que cumpla `MessagingPort`; la conversación no cambia. Para pasar a otra
base de datos basta otro `AppointmentRepository`.
