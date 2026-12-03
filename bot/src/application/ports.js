// Puertos: lo que la lógica del bot necesita del exterior, sin decir cómo se hace.
//
// La conversación con clientas y el escritorio de encargadas (application/) solo
// conocen estas formas. Los adaptadores (adapters/) las cumplen: la agenda con el
// servicio Python por HTTP, la mensajería con WhatsApp (Baileys). En las pruebas se
// usan versiones falsas en memoria.

/**
 * Error de negocio que devuelve la agenda (horario ocupado, día cerrado, etc.).
 * `code` es estable ("unavailable", "too_many", "already_responded", …) y
 * `body` trae los detalles (por ejemplo la hora sugerida).
 */
export class AgendaError extends Error {
  constructor(status, body) {
    super(body?.message || `Error ${status} del servicio de agenda`);
    this.status = status;
    this.body = body || {};
    this.code = this.body.error;
  }
}

/**
 * @typedef {object} Appointment
 * @property {number} id
 * @property {string} worker        id de la encargada ("yuri")
 * @property {string} worker_name   "Yuri"
 * @property {string} date          "2026-12-04"
 * @property {string} start         "14:00"
 * @property {string} end           "16:00"
 * @property {string} client_phone
 * @property {string} client_name
 * @property {string|null} service
 * @property {'pending'|'booked'|'rejected'|'cancelled'} status
 */

/**
 * Puerto de agenda. Los errores de negocio se lanzan como AgendaError.
 * @typedef {object} AgendaPort
 * @property {() => Promise<{workers: {id: string, name: string, duration_min: number}[], work_blocks: number[][]}>} getConfig
 * @property {(worker: string, date: string) => Promise<{slots: string[]}>} availability
 * @property {(worker: string, date: string) => Promise<{next: {date: string, slots: string[]}|null}>} nextAvailable
 * @property {(req: object) => Promise<object>} check            verifica sin guardar
 * @property {(req: object) => Promise<Appointment>} book
 * @property {(phone: string) => Promise<Appointment[]>} clientAppointments
 * @property {(date: string) => Promise<Appointment[]>} dayAgenda
 * @property {(worker: string) => Promise<Appointment[]>} workerPending
 * @property {(id: number, phone?: string) => Promise<Appointment>} cancel
 * @property {(id: number, worker: string, accept: boolean) => Promise<Appointment>} respond
 */

/**
 * Puerto de mensajería (WhatsApp).
 * @typedef {object} MessagingPort
 * @property {(to: string, text: string) => Promise<{ok: boolean, id?: string}>} sendText
 * @property {() => {status: string}} status
 */

/**
 * Mensaje entrante ya traducido por el adaptador de mensajería.
 * @typedef {object} IncomingMessage
 * @property {string} from            número (solo dígitos) o identificador interno
 * @property {string|null} text       null si no es texto
 * @property {'audio'|'media'|null} [media]
 * @property {string|null} [quotedId] id del mensaje al que responde
 * @property {string} [profileName]
 * @property {() => boolean} [stillAutomatic] false si la dueña tomó el chat
 */
