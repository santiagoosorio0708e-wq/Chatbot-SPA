# Chatbot Spa: agendamiento de citas por WhatsApp

Bot de WhatsApp que atiende a las clientas, les pregunta con qué encargada quieren su cita
(**Yuri**, **Ivon** o **Maria**), revisa la disponibilidad real y **agenda automáticamente** si hay
cupo. Si la hora está ocupada, propone la hora libre más cercana.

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

## Arquitectura

```
WhatsApp ──► Meta Cloud API ──► /webhook  ┌──────────── contenedor Docker (Render) ────────────┐
                                          │  bot/        Node.js + Express                     │
                                          │              conversación, webhook, panel /admin   │
                                          │                      │ HTTP interno (127.0.0.1)     │
                                          │  scheduler/  Python + FastAPI                      │
                                          │              horarios, duraciones, anti-choques     │
                                          └──────────────────────┬──────────────────────────────┘
                                                                 ▼
                                                     Postgres gratuito (Neon / Supabase)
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
3. Completa las variables que pide: `DATABASE_URL`, `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`,
   `WHATSAPP_APP_SECRET`. `WHATSAPP_VERIFY_TOKEN` y `ADMIN_TOKEN` se generan solos (los ves en *Environment*).
4. Cuando termine el deploy, abre `https://TU-APP.onrender.com/health`: debe responder `{"ok":true}`.

### 3. Conectar WhatsApp (Meta WhatsApp Cloud API)

1. En [developers.facebook.com](https://developers.facebook.com) crea una app de tipo **Business** y agrega el producto **WhatsApp**.
2. En **WhatsApp › API Setup** copia el **Phone number ID** (`WHATSAPP_PHONE_NUMBER_ID`) y genera un token.
   El token temporal dura 24 h; para producción crea un **System User** en Meta Business Suite con
   permiso `whatsapp_business_messaging` y genera un **token permanente** (`WHATSAPP_TOKEN`).
3. En **App settings › Basic** copia el **App secret** (`WHATSAPP_APP_SECRET`).
4. En **WhatsApp › Configuration › Webhook**:
   - Callback URL: `https://TU-APP.onrender.com/webhook`
   - Verify token: el valor de `WHATSAPP_VERIFY_TOKEN` en Render
   - Suscríbete al campo **messages**.
5. Mientras la app esté en modo desarrollo, agrega tu número como destinatario de prueba. Para atender
   a cualquier clienta, agrega el número real del spa y verifica el negocio en Meta.

### 4. Evitar que el bot se duerma

En el plan gratuito, Render apaga el servicio tras 15 minutos sin tráfico y tarda ~1 minuto en despertar
(el primer mensaje llega con retraso; Meta lo reintenta, no se pierde). Para que responda siempre rápido,
crea un monitor gratuito en [UptimeRobot](https://uptimerobot.com) o [cron-job.org](https://cron-job.org)
que visite `https://TU-APP.onrender.com/health` cada 10 minutos. Las 750 horas gratuitas al mes de Render
alcanzan para un servicio encendido todo el mes.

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
| `BUSINESS_NAME` | `el Spa` | Nombre que usa el bot al saludar |
| `SESSION_TTL_MINUTES` | `30` | Tras este tiempo sin escribir, la conversación reinicia |
| `ENABLE_SIMULATOR` | `false` | Activa `POST /simulate` (requiere cabecera `x-admin-token`) |

Ver también [.env.example](.env.example).

## Estructura

```
bot/                      Node.js
  src/index.js            arranque
  src/server.js           webhook, panel /admin, simulador
  src/conversation.js     flujo de la conversación
  src/parsers.js          fechas y horas en español
  src/whatsapp.js         envío de mensajes y validación de firma de Meta
  src/schedulerClient.js  cliente del motor de agenda
scheduler/                Python
  app/config.py           encargadas, duraciones, horario
  app/engine.py           cálculo de horas libres y sugerencias
  app/service.py          agendamiento atómico, cancelación
  app/main.py             API FastAPI
Dockerfile, start.sh      contenedor único Node + Python
render.yaml               blueprint de Render (plan free)
```
