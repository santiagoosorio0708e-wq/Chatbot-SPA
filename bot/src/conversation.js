// Máquina de estados de la conversación con cada clienta.
import {
  addDays, fmt12, fmtDate, fmtDuration, normalize, parseDate, parseTime, todayIn,
} from './parsers.js';
import { SchedulerError } from './schedulerClient.js';

const STATE = {
  IDLE: 'idle',
  NAME: 'ask_name',
  WORKER: 'ask_worker',
  DATE: 'ask_date',
  TIME: 'ask_time',
  SUGGEST: 'suggest',
  CANCEL: 'cancel_pick',
};

const DATE_ERRORS = new Set(['past_date', 'closed_day', 'too_far', 'bad_date']);
const GREETING = /^(hola+|holi|ola|buenas|buenos dias|buen dia|buenas tardes|buenas noches|hi|hello|hey|saludos)\b/;
const RESET = /^(menu|inicio|salir|volver|0|reiniciar)$/;
// Palabras que muestran que la persona quiere algo de la agenda (aunque empiece saludando).
const INTENT = /agend|reserv|separ|apart|turno|cita|cancel|yuri|ivon|maria/;
// Con el chat cerrado (tras agendar o cancelar) solo estas palabras lo vuelven a abrir.
const REOPEN = /^(menu|inicio)$|\b(agendar|agenda|nueva cita|otra cita|reservar|cancelar|mis citas)\b/;
// Un mensaje que claramente no es un nombre (preguntas, números, comentarios).
const NOT_A_NAME = /[?¿\d@#]|\b(precio|cuanto|valor|donde|direccion|ubicacion|horario|gracias|ok|okay|jaja|jeje|si|no|listo|dale|info|informacion|promo)\b/;
const TIME_HINT = /\d\s*(am|pm|a\.? ?m|p\.? ?m)\b|\d[:h]\d{2}|\ba las? \d|\d\s*(y media|y cuarto|de la (manana|tarde))|medio ?dia/;

const num = (i) => (i >= 1 && i <= 9 ? `${i}️⃣` : `${i}.`);

export function createConversation({
  scheduler,
  timezone = 'America/Bogota',
  businessName = 'Spa Diosa',
  sessionTtlMin = 30,
  // Tras agendar o cancelar, el chat queda cerrado estas horas: el bot no responde
  // nada más (salvo que la clienta escriba *menu*, *agendar* o *cancelar*).
  closedHours = Number(process.env.CHAT_CLOSED_HOURS || 12),
  // El saludo con el menú se envía una sola vez en este tiempo.
  greetingCooldownHours = Number(process.env.GREETING_COOLDOWN_HOURS || 12),
  now = () => new Date(),
  logger = console,
  // ¿La encargada debe aceptar la cita? (true si tiene número de WhatsApp configurado)
  needsConfirmation = () => false,
  // Avisos a las encargadas; se ejecutan en segundo plano para no demorar a la clienta.
  onBooked = async () => {},
  onCancelled = async () => {},
}) {
  const background = (fn, a) => {
    setTimeout(() => Promise.resolve().then(() => fn(a)).catch((err) => logger.error?.('[aviso encargada]', err)), 0);
  };
  const sessions = new Map();
  const closedUntil = new Map(); // teléfono -> hasta cuándo el chat está cerrado
  const greetedAt = new Map(); // teléfono -> cuándo se le envió el menú de bienvenida

  const prune = (map, ms) => {
    if (map.size < 5000) return;
    const t = now().getTime();
    for (const [k, v] of map) if (t - v > ms) map.delete(k);
  };
  const recentlyGreeted = (phone) => now().getTime() - (greetedAt.get(phone) || 0) < greetingCooldownHours * 3_600_000;
  const markGreeted = (phone) => { greetedAt.set(phone, now().getTime()); prune(greetedAt, greetingCooldownHours * 3_600_000); };
  const closeChat = (phone) => {
    closedUntil.set(phone, now().getTime() + closedHours * 3_600_000);
    prune(closedUntil, 0);
  };
  const CLOSING = `Con esto cerramos este chat 💜. Si más adelante necesitas algo, escribe *menu*.`;

  /**
   * Respuesta a algo que no encaja con la pregunta actual: se recuerda la pregunta
   * UNA sola vez; si la persona sigue escribiendo otras cosas, el bot se queda callado
   * (no hace spam) y la conversación sigue esperando la respuesta.
   */
  function nudge(s, message) {
    const out = s.nudged === s.state ? [] : [message];
    s.nudged = s.state;
    out.nudge = true;
    return out;
  }

  function getSession(phone) {
    const t = now().getTime();
    let s = sessions.get(phone);
    if (!s || t - s.updatedAt > sessionTtlMin * 60_000) {
      s = { state: STATE.IDLE, data: {}, name: s?.name, profileName: s?.profileName };
      sessions.set(phone, s);
    }
    s.updatedAt = t;
    if (sessions.size > 5000) {
      for (const [k, v] of sessions) if (t - v.updatedAt > sessionTtlMin * 60_000) sessions.delete(k);
    }
    return s;
  }

  function reset(s) {
    s.state = STATE.IDLE;
    s.data = {};
  }

  const today = () => todayIn(timezone, now());

  async function workers() {
    return (await scheduler.getConfig()).workers;
  }

  async function workerInfo(id) {
    return (await workers()).find((w) => w.id === id);
  }

  async function hoursText() {
    const blocks = (await scheduler.getConfig()).work_blocks;
    const f = (m) => fmt12(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
    return blocks.map(([a, b]) => `${f(a)} a ${f(b)}`).join(' y de ');
  }

  function matchWorker(t, list) {
    const n = Number(t);
    if (Number.isInteger(n) && n >= 1 && n <= list.length) return list[n - 1].id;
    const found = list.find((w) => new RegExp(`\\b${normalize(w.name)}\\b`).test(t) || new RegExp(`\\b${w.id}\\b`).test(t));
    return found?.id || null;
  }

  // ---------- textos ----------

  function menuText(s) {
    const who = s.name || s.profileName;
    return [
      `¡Hola${who ? ` ${who}` : ''}! 👋 Bienvenida a *${businessName}*.`,
      '',
      '¿Qué deseas hacer?',
      `${num(1)} Agendar una cita`,
      `${num(2)} Ver mis citas`,
      `${num(3)} Cancelar una cita`,
      '',
      'En cualquier momento escribe *menu* para volver aquí.',
    ].join('\n');
  }

  async function askWorkerText() {
    const list = await workers();
    return [
      '¿Con cuál de nuestras encargadas prefieres tu cita?',
      '',
      ...list.map((w, i) => `${num(i + 1)} *${w.name}* (cada cita dura ${fmtDuration(w.duration_min)})`),
    ].join('\n');
  }

  function askDateText() {
    return '📅 ¿Para qué día? Puedes escribir *hoy*, *mañana*, un día como *viernes* o una fecha como *15/12*.';
  }

  function slotsText(slots) {
    const morning = slots.filter((x) => x < '12:00').map(fmt12);
    const afternoon = slots.filter((x) => x >= '12:00').map(fmt12);
    const lines = [];
    if (morning.length) lines.push(`🌅 *Mañana:* ${morning.join(', ')}`);
    if (afternoon.length) lines.push(`🌇 *Tarde:* ${afternoon.join(', ')}`);
    return lines.join('\n');
  }

  // ---------- pasos del agendamiento ----------

  async function advance(s, phone) {
    const d = s.data;
    if (!s.name) {
      s.state = STATE.NAME;
      return [s.profileName
        ? `¿A nombre de quién agendamos la cita? Responde *1* si es para *${s.profileName}* o escribe el nombre.`
        : '¿A nombre de quién agendamos la cita? Escribe tu nombre, por favor.'];
    }
    if (!d.worker) {
      s.state = STATE.WORKER;
      return [await askWorkerText()];
    }
    if (!d.date) {
      s.state = STATE.DATE;
      return [askDateText()];
    }
    if (d.time) {
      const time = d.time;
      d.time = null;
      return tryBook(s, phone, time);
    }
    return showSlots(s);
  }

  function dateErrorReply(s, err) {
    s.data.date = null;
    s.state = STATE.DATE;
    return [`⚠️ ${err.body.message || 'Esa fecha no está disponible.'}\n\n${askDateText()}`];
  }

  async function showSlots(s, intro = '') {
    const d = s.data;
    const w = await workerInfo(d.worker);
    let av;
    try {
      av = await scheduler.availability(d.worker, d.date);
    } catch (err) {
      if (err instanceof SchedulerError && DATE_ERRORS.has(err.code)) return dateErrorReply(s, err);
      throw err;
    }

    if (av.slots.length) {
      s.state = STATE.TIME;
      return [`${intro}Horarios disponibles con *${w.name}* el *${fmtDate(d.date)}* (la cita dura ${fmtDuration(w.duration_min)}):\n\n${slotsText(av.slots)}\n\n¿A qué hora quieres tu cita? Ej: *${fmt12(av.slots[0])}*`];
    }

    const { next } = await scheduler.nextAvailable(d.worker, addDays(d.date, 1));
    const full = `😔 El *${fmtDate(d.date)}* ${w.name} ya no tiene cupos.`;
    if (!next) {
      d.date = null;
      s.state = STATE.DATE;
      return [`${intro}${full} Tampoco encontré cupos en los próximos días; escribe otra fecha o elige otra encargada escribiendo *menu*.`];
    }
    d.date = next.date;
    s.state = STATE.TIME;
    return [`${intro}${full}\nEl siguiente día con cupo es el *${fmtDate(next.date)}*:\n\n${slotsText(next.slots)}\n\n¿A qué hora te queda bien? (o escribe otra fecha)`];
  }

  async function tryBook(s, phone, time) {
    const d = s.data;
    const w = await workerInfo(d.worker);
    try {
      const a = await scheduler.book({
        worker: d.worker, date: d.date, time, client_phone: phone, client_name: s.name,
        require_confirmation: Boolean(needsConfirmation(d.worker)),
      });
      reset(s);
      closeChat(phone);
      background(onBooked, a);
      const pending = a.status === 'pending';
      return [[
        pending
          ? `📝 ¡Listo, ${s.name}! Tu cita quedó *reservada*:`
          : `✅ ¡Listo, ${s.name}! Tu cita quedó agendada:`,
        '',
        `💆‍♀️ Encargada: *${a.worker_name}*`,
        `📅 Día: *${fmtDate(a.date)}*`,
        `🕐 Hora: *${fmt12(a.start)}* a ${fmt12(a.end)}`,
        `🔖 Código: #${a.id}`,
        '',
        pending
          ? `⏳ Ya le avisamos a ${a.worker_name}. En cuanto la confirme te escribimos por aquí.`
          : '¡Te esperamos! Si necesitas cancelarla, escribe *cancelar*.',
        '',
        CLOSING,
      ].join('\n')];
    } catch (err) {
      if (!(err instanceof SchedulerError)) throw err;
      if (DATE_ERRORS.has(err.code)) return dateErrorReply(s, err);
      if (err.code === 'too_many') {
        reset(s);
        return [`⚠️ ${err.body.message}`];
      }
      if (err.code === 'bad_time') {
        return ['No entendí la hora 🤔. Escríbela así: *2:30 pm* o *14:30*.'];
      }
      if (err.code !== 'unavailable') throw err;

      const { reason, suggestion_after: after, suggestion_before: before } = err.body;
      let why;
      if (reason === 'outside_hours') {
        why = `⏰ A las *${fmt12(time)}* no es posible: atendemos de ${await hoursText()}, y la cita con ${w.name} dura ${fmtDuration(w.duration_min)}, así que debe terminar dentro de ese horario.`;
      } else if (reason === 'too_soon') {
        why = `⏰ Las *${fmt12(time)}* ya pasaron o están muy cerca; necesitamos un poco de anticipación.`;
      } else {
        why = `⏰ Lo siento, a las *${fmt12(time)}* ${w.name} ya está ocupada (cada cita con ella dura ${fmtDuration(w.duration_min)}).`;
      }

      if (!after && !before) return showSlots(s, `${why}\n\n`);

      const menu = [];
      if (after) menu.push({ type: 'book', time: after });
      if (before) menu.push({ type: 'book', time: before });
      menu.push({ type: 'slots' });
      d.menu = menu;
      s.state = STATE.SUGGEST;

      const offer = after
        ? `Te puedo agendar a las *${fmt12(after)}*${reason === 'taken' ? `, que es cuando ${w.name} queda libre` : ''}.`
        : `El horario más cercano que tiene libre ese día es a las *${fmt12(before)}*.`;
      const options = menu.map((m, i) => (m.type === 'book'
        ? `${num(i + 1)} Agendar a las ${fmt12(m.time)}`
        : `${num(i + 1)} Ver todos los horarios de ese día`));
      return [`${why}\n\n${offer}\n\n${options.join('\n')}\n\nO escribe otra hora u otra fecha.`];
    }
  }

  async function handleTimeOrDate(s, phone, text) {
    const t = normalize(text);
    const date = parseDate(text, today());
    if (date) {
      s.data.date = date;
      const time = TIME_HINT.test(t) ? parseTime(text) : null;
      return time ? tryBook(s, phone, time) : showSlots(s);
    }
    const time = parseTime(text);
    if (time) return tryBook(s, phone, time);
    return nudge(s, 'No entendí la hora 🤔. Escríbela así: *2:30 pm* o *14:30*. Si quieres otro día, escribe la fecha.');
  }

  async function startBooking(s, phone, text) {
    s.data = {};
    const t = normalize(text);
    // Si la clienta ya dijo todo en un mensaje ("cita con Yuri mañana a las 2 pm"), lo aprovechamos.
    s.data.worker = matchWorker(t.replace(/^\d+$/, ''), await workers());
    s.data.date = parseDate(text, today());
    if (TIME_HINT.test(t)) s.data.time = parseTime(text);
    return advance(s, phone);
  }

  // ---------- consultar / cancelar ----------

  function apptLine(a) {
    const st = a.status === 'pending' ? ' ⏳ esperando confirmación' : '';
    return `*${a.worker_name}* — ${fmtDate(a.date)}, ${fmt12(a.start)} a ${fmt12(a.end)} (#${a.id})${st}`;
  }

  async function listAppointments(s, phone) {
    reset(s);
    const list = await scheduler.clientAppointments(phone);
    if (!list.length) return ['No tienes citas próximas. Escribe *agendar* para separar una. 😊'];
    return [`📋 Tus próximas citas:\n\n${list.map((a) => `• ${apptLine(a)}`).join('\n')}`];
  }

  async function startCancel(s, phone) {
    reset(s);
    const list = await scheduler.clientAppointments(phone);
    if (!list.length) return ['No tienes citas próximas para cancelar.'];
    s.state = STATE.CANCEL;
    s.data.cancelIds = list.map((a) => a.id);
    return [`¿Cuál cita quieres cancelar? Responde con el número:\n\n${list.map((a, i) => `${num(i + 1)} ${apptLine(a)}`).join('\n')}\n\nEscribe *menu* para no cancelar ninguna.`];
  }

  async function confirmCancel(s, phone, t) {
    const idx = Number(t) - 1;
    const id = s.data.cancelIds?.[idx];
    if (!Number.isInteger(idx) || id === undefined) {
      return nudge(s, `Responde con un número del 1 al ${s.data.cancelIds.length}, o *menu* para salir.`);
    }
    reset(s);
    try {
      const a = await scheduler.cancel(id, phone);
      background(onCancelled, a);
      closeChat(phone);
      return [`❌ Cita cancelada: ${apptLine(a)}.\n\nEse horario quedó libre. Si quieres agendar otra, escribe *agendar*.\n\n${CLOSING}`];
    } catch (err) {
      if (err instanceof SchedulerError && err.status === 404) return ['Esa cita ya no estaba activa.'];
      throw err;
    }
  }

  // ---------- entrada principal ----------

  async function route(s, phone, text, t) {
    switch (s.state) {
      case STATE.NAME: {
        if (t === '1' && s.profileName) {
          s.name = s.profileName;
        } else {
          const name = String(text).trim().replace(/\s+/g, ' ');
          if (name.length < 2 || name.length > 40 || !/\p{L}/u.test(name)
            || name.split(' ').length > 4 || NOT_A_NAME.test(t)) {
            return nudge(s, s.profileName
              ? `Para seguir, responde *1* si la cita es para *${s.profileName}* o escribe el nombre de la persona. 🙂`
              : 'Para seguir, escribe el nombre de la persona para la cita. 🙂');
          }
          s.name = name.replace(/\p{L}+/gu, (w) => w[0].toUpperCase() + w.slice(1));
        }
        return advance(s, phone);
      }

      case STATE.WORKER: {
        const list = await workers();
        const id = matchWorker(t, list);
        if (!id) return nudge(s, `Para seguir, elige un número del 1 al ${list.length}:\n\n${await askWorkerText()}`);
        s.data.worker = id;
        return advance(s, phone);
      }

      case STATE.DATE: {
        const date = parseDate(text, today());
        if (!date) return nudge(s, `No entendí la fecha 🤔.\n\n${askDateText()}`);
        s.data.date = date;
        if (TIME_HINT.test(t)) s.data.time = parseTime(text);
        return advance(s, phone);
      }

      case STATE.TIME:
        return handleTimeOrDate(s, phone, text);

      case STATE.SUGGEST: {
        const choice = s.data.menu?.[Number(t) - 1];
        if (/^\d$/.test(t) && choice) {
          return choice.type === 'book' ? tryBook(s, phone, choice.time) : showSlots(s);
        }
        return handleTimeOrDate(s, phone, text);
      }

      case STATE.CANCEL:
        return confirmCancel(s, phone, t);

      default: {
        if (t === '3' || /cancel/.test(t)) return startCancel(s, phone);
        if (t === '2' || /mis citas|ver (mis )?citas|consultar/.test(t)) return listAppointments(s, phone);
        if (t === '1' || INTENT.test(t)) return startBooking(s, phone, text);
        // Comentario que no tiene que ver con citas: la primera vez se muestra el menú
        // (por si es alguien nuevo); después se ignora para no hacer spam.
        if (recentlyGreeted(phone)) return [];
        markGreeted(phone);
        return [menuText(s)];
      }
    }
  }

  // ---------- entrada principal ----------

  /** Devuelve los mensajes a enviar. Una lista vacía significa "no responder nada". */
  async function handle(phone, text, profileName) {
    const t = normalize(text);
    if (!t) return [];
    const s = getSession(phone);
    if (profileName) s.profileName = profileName;
    const nowMs = now().getTime();

    // Chat cerrado tras agendar o cancelar: silencio, salvo que pida algo de la agenda.
    if (nowMs < (closedUntil.get(phone) || 0)) {
      if (!REOPEN.test(t)) return [];
      closedUntil.delete(phone);
      reset(s);
    }

    try {
      if (RESET.test(t)) {
        reset(s);
        markGreeted(phone);
        return [menuText(s)];
      }

      // Saludos: el menú se envía una sola vez; repetir "hola" no genera más mensajes
      // y, si está agendando, no interrumpe la conversación.
      if (GREETING.test(t) && t.split(' ').length <= 5 && !INTENT.test(t)) {
        if (s.state !== STATE.IDLE || recentlyGreeted(phone)) return [];
        markGreeted(phone);
        return [menuText(s)];
      }

      const out = await route(s, phone, text, t);
      if (!out.nudge) s.nudged = null;
      return out;
    } catch (err) {
      logger.error?.('[conversation] error', err);
      reset(s);
      // El aviso de error se envía como máximo una vez cada 10 minutos.
      if (nowMs - (s.lastErrorAt || 0) < 10 * 60_000) return [];
      s.lastErrorAt = nowMs;
      return ['😓 Tuvimos un problema técnico. Intenta de nuevo en un momento, por favor.'];
    }
  }

  return { handle, sessions, closedUntil, greetedAt };
}
