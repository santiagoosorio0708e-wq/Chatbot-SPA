// Comunicación con las encargadas (Yuri, Ivon, Maria) por WhatsApp:
// les avisa de cada cita nueva con botones Aceptar / Rechazar y le cuenta
// a la clienta lo que decidieron.
import { fmt12, fmtDate, normalize, parseDate, todayIn } from './parsers.js';
import { SchedulerError } from './schedulerClient.js';

export const digits = (phone) => String(phone || '').replace(/\D/g, '');

// WhatsApp solo deja enviar mensajes libres (como los botones) si la persona
// nos escribió en las últimas 24 h. Fuera de esa ventana hay que usar una plantilla.
const WINDOW_MS = 23.5 * 60 * 60 * 1000;
const RESPONSE = /^(accept|reject):(\d+)$/;

export function createWorkerDesk({
  scheduler, whatsapp, workerPhones = {}, template = {}, businessName = 'Spa Diosa',
  timezone = 'America/Bogota', now = () => new Date(), logger = console,
}) {
  const phones = Object.fromEntries(
    Object.entries(workerPhones).map(([id, p]) => [id, digits(p)]).filter(([, p]) => p),
  );
  const byPhone = Object.fromEntries(Object.entries(phones).map(([id, p]) => [p, id]));
  const lastInbound = new Map();

  const when = (a) => `${fmt12(a.start)} a ${fmt12(a.end)}`;

  return {
    hasPhone: (workerId) => Boolean(phones[workerId]),
    workerFor: (phone) => byPhone[digits(phone)] || null,
    isResponse: (buttonId) => RESPONSE.test(buttonId || ''),
    noteInbound: (phone) => lastInbound.set(digits(phone), now().getTime()),

    async notifyNewAppointment(a) {
      const to = phones[a.worker];
      if (!to) return;
      const buttons = [{ id: `accept:${a.id}`, title: '✅ Aceptar' }, { id: `reject:${a.id}`, title: '❌ Rechazar' }];
      const inWindow = now().getTime() - (lastInbound.get(to) || 0) < WINDOW_MS;

      if (template.name && !inWindow) {
        const r = await whatsapp.sendTemplate(
          to, template.name, template.lang || 'es',
          [a.worker_name, a.client_name, fmtDate(a.date), when(a)],
          buttons.map((b) => b.id),
        );
        if (r.ok) return;
        logger.warn(`[encargadas] Falló la plantilla para ${a.worker_name}; intento con botones.`);
      }
      await whatsapp.sendButtons(to, [
        `🔔 *Nueva cita en ${businessName}*`,
        '',
        `Hola ${a.worker_name}, te agendaron una cita:`,
        '',
        `👤 Cliente: *${a.client_name}*`,
        `📅 Día: *${fmtDate(a.date)}*`,
        `🕐 Hora: *${when(a)}*`,
        `🔖 Código: #${a.id}`,
        '',
        '¿La aceptas?',
      ].join('\n'), buttons);
    },

    /** La encargada tocó Aceptar o Rechazar. Devuelve la respuesta para ella. */
    async handleResponse(from, buttonId) {
      const [, action, id] = buttonId.match(RESPONSE);
      const workerId = byPhone[digits(from)];
      if (!workerId) return ['Este botón solo lo puede usar la encargada de la cita.'];

      let a;
      try {
        a = await scheduler.respond(Number(id), workerId, action === 'accept');
      } catch (err) {
        if (!(err instanceof SchedulerError)) throw err;
        if (err.code === 'already_responded') {
          const st = err.body.appointment?.status;
          if (st === 'cancelled') return [`ℹ️ La cita #${id} ya la había cancelado la clienta.`];
          return [`ℹ️ Ya habías respondido la cita #${id} (${st === 'booked' ? 'aceptada' : 'rechazada'}).`];
        }
        if (err.code === 'wrong_worker') return [`La cita #${id} no está a tu nombre.`];
        if (err.code === 'not_found') return [`No encontré la cita #${id}.`];
        throw err;
      }

      if (a.status === 'booked') {
        await whatsapp.sendText(a.client_phone, [
          `✅ ¡Buenas noticias, ${a.client_name}! *${a.worker_name}* confirmó tu cita:`,
          '',
          `📅 *${fmtDate(a.date)}*`,
          `🕐 *${when(a)}*`,
          '',
          `¡Te esperamos en *${businessName}*! 💆‍♀️`,
        ].join('\n'));
        return [`✅ Cita #${a.id} aceptada. Ya le confirmamos a ${a.client_name}.`];
      }

      await whatsapp.sendText(a.client_phone, [
        `😔 Lo sentimos, ${a.client_name}. *${a.worker_name}* no tiene disponibilidad el ${fmtDate(a.date)} a las ${fmt12(a.start)} porque tiene un asunto pendiente.`,
        '',
        'Escribe *agendar* para elegir otro horario o a otra de nuestras encargadas.',
      ].join('\n'));
      return [`❌ Cita #${a.id} rechazada. Le avisamos a ${a.client_name} y ese horario quedó libre.`];
    },

    /** Mensajes de texto que escribe una encargada: ver su agenda. */
    async handleText(workerId, text) {
      const t = normalize(text);
      const today = todayIn(timezone, now());
      const date = /agenda|citas/.test(t) && !parseDate(text, today) ? today : parseDate(text, today);
      if (!date) {
        return ['Hola 👋 Este número está registrado como encargada.\n\nEscribe *hoy*, *mañana* o una fecha (ej. *15/12*) para ver tus citas.\n\nTip: si escribes cualquier cosa aquí cada mañana, los avisos de citas te llegan con botones y sin costo.'];
      }
      const list = (await scheduler.dayAgenda(date)).filter((a) => a.worker === workerId);
      if (!list.length) return [`📅 No tienes citas el ${fmtDate(date)}.`];
      return [`📅 Tus citas del ${fmtDate(date)}:\n\n${list.map((a) => `• *${when(a)}* — ${a.client_name}${a.status === 'pending' ? ' ⏳ (sin responder)' : ''} #${a.id}`).join('\n')}`];
    },

    async notifyCancellation(a) {
      const to = phones[a.worker];
      if (!to) return;
      await whatsapp.sendText(to, `🚫 ${a.client_name} canceló su cita del ${fmtDate(a.date)} a las ${fmt12(a.start)} (#${a.id}). Ese horario quedó libre.`);
    },
  };
}
