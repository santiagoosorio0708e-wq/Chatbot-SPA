// Comunicación con las encargadas (Yuri, Ivon, Maria) por WhatsApp:
// les avisa de cada cita nueva, ellas responden SI o NO, y el bot le cuenta
// a la clienta lo que decidieron. Cualquier otra cosa que escriban (saludos,
// conversación, fotos…) se ignora: el bot solo reacciona a respuestas de citas
// y al pedido explícito de su agenda ("agenda", "agenda mañana", "mis citas").
import { fmt12, fmtDate, normalize, parseDate, todayIn } from './parsers.js';
import { SchedulerError } from './schedulerClient.js';

export const digits = (phone) => String(phone || '').replace(/\D/g, '');

const YES = /^(si|1|acepto|aceptar|aceptada|aceptado|confirmo|confirmar|confirmada|ok|okay|dale|listo|claro)$/;
const NO = /^(no|2|rechazo|rechazar|rechazada|rechazado|no puedo)$/;
// Pedido explícito de agenda: el mensaje empieza por "agenda" o "mis citas" / "citas".
const AGENDA = /^(mi |ver (mi |mis )?)?(agenda|citas|mis citas)\b/;

/** "si", "SI 12", "no #12", "Sí!" -> { accept, id } ; cualquier otra cosa -> null */
export function parseWorkerAnswer(text) {
  const t = normalize(text).replace(/[.!¡¿?,👍✅❌]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (t === '1' || t === '2') return { accept: t === '1', id: null };
  const m = t.match(/^(.*?)(?:\s*(?:cita\s*)?#?\s*(\d+))?$/);
  const word = m?.[1]?.trim();
  if (!word) return null;
  const id = m[2] ? Number(m[2]) : null;
  if (YES.test(word)) return { accept: true, id };
  if (NO.test(word)) return { accept: false, id };
  return null;
}

export function createWorkerDesk({
  scheduler, whatsapp, workerPhones = {}, businessName = 'Spa Diosa',
  timezone = 'America/Bogota', now = () => new Date(), logger = console,
}) {
  const phones = Object.fromEntries(
    Object.entries(workerPhones).map(([id, p]) => [id, digits(p)]).filter(([, p]) => p),
  );
  const byPhone = Object.fromEntries(Object.entries(phones).map(([id, p]) => [p, id]));
  const noticeToAppt = new Map(); // id del mensaje de aviso -> id de la cita (para respuestas citadas)

  const when = (a) => `${fmt12(a.start)} a ${fmt12(a.end)}`;

  async function respond(workerId, id, accept) {
    let a;
    try {
      a = await scheduler.respond(id, workerId, accept);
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
        ...(a.service ? [`💅 *${a.service}*`] : []),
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
  }

  /**
   * Agenda de la encargada, solo si la pide explícitamente: "agenda", "mis citas",
   * "agenda mañana", "citas 15/12". Cualquier otra conversación se ignora.
   */
  async function agenda(workerId, text) {
    const t = normalize(text);
    if (!AGENDA.test(t)) return [];
    const today = todayIn(timezone, now());
    const date = parseDate(text, today) || today;
    const list = (await scheduler.dayAgenda(date)).filter((a) => a.worker === workerId);
    if (!list.length) return [`📅 No tienes citas el ${fmtDate(date)}.`];
    const lines = list.map((a) => `• *${when(a)}* — ${a.client_name}${a.status === 'pending' ? ' ⏳ (sin responder)' : ''} #${a.id}`);
    return [`📅 Tus citas del ${fmtDate(date)}:\n\n${lines.join('\n')}`];
  }

  return {
    hasPhone: (workerId) => Boolean(phones[workerId]),
    workerFor: (phone) => byPhone[digits(phone)] || null,
    phones: () => Object.values(phones),

    async notifyNewAppointment(a) {
      const to = phones[a.worker];
      if (!to) return;
      const r = await whatsapp.sendText(to, [
        `🔔 *Nueva cita en ${businessName}*`,
        '',
        `Hola ${a.worker_name}, te agendaron una cita:`,
        '',
        `👤 Cliente: *${a.client_name}*`,
        ...(a.service ? [`💅 Servicio: *${a.service}*`] : []),
        `📅 Día: *${fmtDate(a.date)}*`,
        `🕐 Hora: *${when(a)}*`,
        `🔖 Código: #${a.id}`,
        '',
        '¿La aceptas? Responde:',
        '✅ *SI* para aceptar',
        '❌ *NO* para rechazar',
      ].join('\n'));
      if (r?.id) {
        noticeToAppt.set(r.id, a.id);
        if (noticeToAppt.size > 500) noticeToAppt.delete(noticeToAppt.keys().next().value);
      }
      if (!r?.ok) logger.error(`[encargadas] No se pudo avisar a ${a.worker_name} de la cita #${a.id}.`);
    },

    /** Mensaje de una encargada: respuesta SI/NO a una cita, o consulta de su agenda. */
    async handleText(workerId, text, quotedId = null) {
      const answer = parseWorkerAnswer(text);
      if (!answer) return agenda(workerId, text);

      let id = answer.id || noticeToAppt.get(quotedId) || null;
      if (!id) {
        const pending = await scheduler.workerPending(workerId);
        // "si", "ok", "listo"… sin ninguna cita pendiente es charla normal: se ignora.
        if (!pending.length) return [];
        if (pending.length > 1) {
          const word = answer.accept ? 'SI' : 'NO';
          return [[
            `Tienes ${pending.length} citas sin responder. ¿Cuál quieres ${answer.accept ? 'aceptar' : 'rechazar'}?`,
            '',
            ...pending.map((a) => `• #${a.id} — ${a.client_name}, ${fmtDate(a.date)} a las ${fmt12(a.start)}`),
            '',
            `Responde por ejemplo *${word} ${pending[0].id}*`,
          ].join('\n')];
        }
        id = pending[0].id;
      }
      return respond(workerId, id, answer.accept);
    },

    async notifyCancellation(a) {
      const to = phones[a.worker];
      if (!to) return;
      await whatsapp.sendText(to, `🚫 ${a.client_name} canceló su cita del ${fmtDate(a.date)} a las ${fmt12(a.start)} (#${a.id}). Ese horario quedó libre.`);
    },
  };
}
