// Lo que la clienta pide en un mensaje libre: qué servicio y cómo se llama.
import { normalize } from './text.js';

/** Tipos de servicio que se reconocen en un mensaje ("quiero acrílicas") -> nombre bonito. */
const SERVICES = [
  [/\bacrilic[oa]s?\b/, 'Uñas acrílicas'],
  [/\bpoly ?gel\b/, 'Polygel'],
  [/\bsemi ?permanentes?\b/, 'Semipermanente'],
  [/\bgel\b/, 'Uñas en gel'],
  [/\bpress ?on\b/, 'Press on'],
  [/\besculpidas?\b/, 'Uñas esculpidas'],
  [/\bkapping\b/, 'Kapping'],
  [/\brubber\b/, 'Base rubber'],
  [/\bdipping\b/, 'Dipping'],
  [/\bfrancesa\b/, 'Francesa'],
  [/\b(nail art|decoracion|decoradas?)\b/, 'Decoración'],
  [/\b(esmaltado|tradicional)\b/, 'Esmaltado tradicional'],
  [/\bmanicur[ea]\b/, 'Manicure'],
  [/\bpedicur[ea]\b/, 'Pedicure'],
  [/\bretiro\b/, 'Retiro'],
];

/** "quiero acrílicas y pedicure" -> "Uñas acrílicas + Pedicure"; null si no menciona ninguno. */
export function parseService(text) {
  const t = normalize(text);
  const found = [];
  for (const [re, label] of SERVICES) {
    if (re.test(t) && !(label === 'Uñas en gel' && found.includes('Polygel'))) found.push(label);
  }
  return found.length ? found.join(' + ') : null;
}

const NAME_STOP = new Set(['y', 'e', 'quiero', 'quisiera', 'para', 'a', 'de', 'con', 'el', 'la', 'mi', 'manana',
  'hoy', 'pasado', 'necesito', 'me', 'una', 'un', 'cita', 'unas', 'unas', 'por', 'favor', 'deseo', 'busco']);

/** "Hola, soy Laura Gómez y quiero…" -> "Laura Gómez"; null si no se presenta. */
export function parseName(text) {
  const m = String(text).match(/(?:^|[\s,.;!¡])(?:soy|me llamo|mi nombre es)\s+([^\d,.;!?¡¿]+)/i);
  if (!m) return null;
  const words = [];
  for (const w of m[1].trim().split(/\s+/)) {
    if (!/^\p{L}+$/u.test(w) || NAME_STOP.has(normalize(w)) || words.length === 3) break;
    words.push(w[0].toUpperCase() + w.slice(1).toLowerCase());
  }
  return words.length ? words.join(' ') : null;
}
