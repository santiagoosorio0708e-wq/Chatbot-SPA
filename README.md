# Spa Diosa: agendamiento de citas por WhatsApp

Bot de WhatsApp que atiende a las clientas, les pregunta con qué encargada quieren su cita
(**Yuri**, **Ivon** o **Maria**), revisa la disponibilidad real y **reserva el horario de inmediato** si hay
cupo. Si la hora está ocupada, propone la hora libre más cercana. Luego le escribe a la encargada desde
el WhatsApp de Spa Diosa para que **acepte o rechace** la cita con un botón, y le avisa la respuesta a la clienta.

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
Bot → Yuri:     🔔 Nueva cita: Ana, viernes 4 de diciembre, 2:00 pm a 4:00 pm   [✅ Aceptar] [❌ Rechazar]

Yuri toca ✅ → clienta: "✅ ¡Buenas noticias, Ana! Yuri confirmó tu cita…"
Yuri toca ❌ → clienta: "😔 Lo sentimos, Ana. Yuri no tiene disponibilidad el viernes 4 de diciembre a las
                         2:00 pm porque tiene un asunto pendiente. Escribe agendar para elegir otro horario…"
               (el horario queda libre otra vez)
```

- Mientras la encargada no responde, la cita queda **pendiente** y el horario sigue bloqueado, así que nadie más puede tomarlo.
- Solo la encargada de esa cita puede usar los botones, y solo cuenta la primera respuesta.
- Si la clienta cancela, la encargada recibe un aviso.
- Las encargadas pueden escribirle al bot **hoy**, **mañana** o una fecha (ej. *15/12*) para ver su agenda.
- Si una encargada no tiene número configurado, sus citas se confirman solas.

Los números se configuran en `WORKER_PHONE_YURI`, `WORKER_PHONE_IVON` y `WORKER_PHONE_MARIA` (con código de país, ej. `573001234567`).

### La regla de 24 horas de WhatsApp (importante)

WhatsApp solo permite que una empresa envíe mensajes libres, como los de botones, a alguien que le escribió
en las **últimas 24 horas**. Para avisar a una encargada que no ha escrito hace más de 24 horas hay que usar
una **plantilla aprobada por Meta**. El bot hace esto automáticamente:

- Si la encargada escribió en las últimas 24 h, envía el mensaje con botones (gratis).
- Si no, envía la plantilla `nueva_cita`. Si la plantilla aún no está aprobada, intenta con los botones.

Crea la plantilla en **Meta Business Suite › WhatsApp Manager › Plantillas de mensajes › Crear plantilla**:

- **Categoría:** Utilidad · **Nombre:** `nueva_cita` · **Idioma:** Español (`es`)
- **Cuerpo:**
  ```
  Hola {{1}}, tienes una nueva cita en Spa Diosa:
  👤 Cliente: {{2}}
  📅 Día: {{3}}
  🕐 Hora: {{4}}
  ¿La aceptas?
  ```
  (ejemplos para la revisión: `Yuri`, `Ana`, `viernes 4 de diciembre`, `2:00 pm a 4:00 pm`)
- **Botones › Respuesta rápida:** `Aceptar` y `Rechazar` (en ese orden).

La aprobación suele tardar entre minutos y unas horas. Las plantillas de utilidad tienen un costo pequeño por
mensaje en Colombia; dentro de la ventana de 24 h son gratis. **Consejo:** si cada encargada le escribe
"hoy" al bot cada mañana, ve su agenda del día y los avisos de ese día le llegan con botones gratis.

## Velocidad de respuesta

- **Sin inteligencia artificial en el flujo:** las respuestas salen de código propio en milisegundos. Un modelo
  como Gemini o Grok tarda 1 a 5 s por respuesta, cobra por uso y puede inventar horarios o confirmar citas
  que no existen. Para agendar, el código fijo es más rápido y más seguro.
- Al recibir un mensaje, el bot lo marca como leído y muestra **"escribiendo…"** mientras arma la respuesta.
- Responde a Meta de inmediato (antes de procesar) y atiende los mensajes de cada persona en orden.
- **Keep-alive:** en Render el bot se visita solo cada 10 minutos para que el plan gratuito no lo apague
  (se desactiva con `KEEP_ALIVE=false`).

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

En el plan gratuito, Render apaga el servicio tras 15 minutos sin tráfico y tarda ~1 minuto en despertar.
El bot trae un **keep-alive** que se visita solo cada 10 minutos, así que no se duerme. Las 750 horas gratuitas
al mes de Render alcanzan para tenerlo encendido todo el mes. Como respaldo, puedes crear un monitor gratuito en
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
| `WORKER_TEMPLATE_NAME` / `_LANG` | `nueva_cita` / `es` | Plantilla para avisos fuera de 24 h |
| `KEEP_ALIVE` | activo en Render | `false` para desactivar la auto-visita |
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
  src/whatsapp.js         envío de textos, botones y plantillas; firma de Meta
  src/workers.js          avisos a las encargadas y sus respuestas Aceptar / Rechazar
  src/schedulerClient.js  cliente del motor de agenda
scheduler/                Python
  app/config.py           encargadas, duraciones, horario
  app/engine.py           cálculo de horas libres y sugerencias
  app/service.py          agendamiento atómico, cancelación
  app/main.py             API FastAPI
Dockerfile, start.sh      contenedor único Node + Python
render.yaml               blueprint de Render (plan free)
```
