// Respuestas de las encargadas: "si", "SI 12", "no #12"… y cómo reconocer su número.
import { normalize } from './text.js';

export const digits = (phone) => String(phone || '').replace(/\D/g, '');

const YES = /^(si|1|acepto|aceptar|aceptada|aceptado|confirmo|confirmar|confirmada|ok|okay|dale|listo|claro)$/;
const NO = /^(no|2|rechazo|rechazar|rechazada|rechazado|no puedo)$/;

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

// Pedido explícito de agenda: el mensaje empieza por "agenda" o "mis citas" / "citas".
export const AGENDA_REQUEST = /^(mi |ver (mi |mis )?)?(agenda|citas|mis citas)\b/;
