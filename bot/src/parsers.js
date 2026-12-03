// Interpretación de fechas y horas escritas por las clientas en lenguaje natural.

const DAY_NAMES = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto',
  'septiembre', 'octubre', 'noviembre', 'diciembre'];
const MONTHS_PRETTY = MONTHS;
const DAYS_PRETTY = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

export function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Fecha de hoy (YYYY-MM-DD) en la zona horaria del negocio. */
export function todayIn(timezone, now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

function isoToUTC(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function utcToIso(date) {
  return date.toISOString().slice(0, 10);
}

export function addDays(iso, n) {
  const d = isoToUTC(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return utcToIso(d);
}

function validDate(y, m, d) {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function pad(n) {
  return String(n).padStart(2, '0');
}

/**
 * "hoy", "mañana", "pasado mañana", "viernes", "15/12", "15-12-2026",
 * "15 de diciembre" -> "YYYY-MM-DD". Devuelve null si no reconoce una fecha.
 */
export function parseDate(text, todayIso) {
  const t = normalize(text);
  if (!t) return null;

  if (/\bpasado manana\b/.test(t)) return addDays(todayIso, 2);
  if (/\bhoy\b/.test(t)) return todayIso;
  // "mañana" como día, no "en la mañana" / "de la mañana" (eso es una hora)
  if (/\bmanana\b/.test(t.replace(/\b(de|por|en) la manana\b/g, ''))) return addDays(todayIso, 1);

  const todayDate = isoToUTC(todayIso);
  const currentYear = todayDate.getUTCFullYear();

  // 15/12, 15-12, 15/12/2026, 15.12.26
  let m = t.match(/\b(\d{1,2})\s*[/\-.]\s*(\d{1,2})(?:\s*[/\-.]\s*(\d{2,4}))?\b/);
  if (m) {
    const d = Number(m[1]);
    const mo = Number(m[2]);
    let y = m[3] ? Number(m[3]) : currentYear;
    if (y < 100) y += 2000;
    if (!validDate(y, mo, d)) return null;
    let iso = `${y}-${pad(mo)}-${pad(d)}`;
    if (!m[3] && iso < todayIso) iso = `${y + 1}-${pad(mo)}-${pad(d)}`;
    return iso;
  }

  // 15 de diciembre (de 2026)
  m = t.match(/\b(\d{1,2})\s*(?:de\s*)?(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)(?:\s*(?:de|del)?\s*(\d{4}))?/);
  if (m) {
    const d = Number(m[1]);
    const mo = m[2] === 'setiembre' ? 9 : MONTHS.indexOf(m[2]) + 1;
    const y = m[3] ? Number(m[3]) : currentYear;
    if (!validDate(y, mo, d)) return null;
    let iso = `${y}-${pad(mo)}-${pad(d)}`;
    if (!m[3] && iso < todayIso) iso = `${y + 1}-${pad(mo)}-${pad(d)}`;
    return iso;
  }

  // lunes, martes... -> la próxima vez que caiga ese día (hoy incluido)
  for (let i = 0; i < DAY_NAMES.length; i++) {
    if (new RegExp(`\\b${DAY_NAMES[i]}\\b`).test(t)) {
      const diff = (i - todayDate.getUTCDay() + 7) % 7;
      return addDays(todayIso, diff);
    }
  }
  return null;
}

/**
 * "2pm", "2:30 pm", "14:30", "2 y media", "8 de la mañana", "mediodía" -> "HH:MM".
 * Sin am/pm se asume horario del spa: 7 a 11 es mañana, 12 es mediodía y 1 a 6 es tarde.
 */
export function parseTime(text) {
  let t = normalize(text)
    .replace(/a\.?\s?m\.?/g, 'am')
    .replace(/p\.?\s?m\.?/g, 'pm')
    .replace(/\bde la (manana|madrugada)\b|\bpor la manana\b/g, 'am')
    .replace(/\bde la (tarde|noche)\b|\bpor la tarde\b/g, 'pm')
    // quitar fechas ("7/12", "15-12-2026", "20 de diciembre") para no confundirlas con la hora
    .replace(/\b\d{1,2}\s*[/-]\s*\d{1,2}(\s*[/-]\s*\d{2,4})?\b/g, ' ')
    .replace(/\b\d{1,2}\s*(de\s*)?(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)\b/g, ' ');

  if (/\bmedio ?dia\b/.test(t)) return '12:00';
  // si dice "a las ...", la hora es lo que sigue
  const after = t.match(/\ba las? (.*)$/);
  if (after) t = after[1];

  const m = t.match(/\b(\d{1,2})(?:\s*[:h.]\s*(\d{2}))?\s*(y media|y cuarto|y quince|y treinta|hrs?|horas?)?\s*(am|pm)?\b/);
  if (!m) return null;

  let h = Number(m[1]);
  let min = m[2] ? Number(m[2]) : 0;
  if (m[3] === 'y media' || m[3] === 'y treinta') min = 30;
  if (m[3] === 'y cuarto' || m[3] === 'y quince') min = 15;
  const suffix = m[4];

  if (min > 59 || h > 23) return null;
  if (suffix) {
    if (h < 1 || h > 12) return null;
    if (suffix === 'am') h = h === 12 ? 0 : h;
    else h = h === 12 ? 12 : h + 12;
  } else if (h >= 1 && h <= 6) {
    h += 12;
  }
  return `${pad(h)}:${pad(min)}`;
}

/** "14:00" -> "2:00 pm" */
export function fmt12(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const suffix = h >= 12 ? 'pm' : 'am';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${pad(m)} ${suffix}`;
}

/** Con hoy = 2026-12-03: "2026-12-03" -> "hoy, jueves 3 de diciembre"; "2026-12-04" -> "mañana, viernes 4 de diciembre" */
export function fmtDateRel(iso, todayIso) {
  const rel = { 0: 'hoy', 1: 'mañana', 2: 'pasado mañana' }[
    Math.round((isoToUTC(iso) - isoToUTC(todayIso)) / 86_400_000)];
  return rel ? `${rel}, ${fmtDate(iso)}` : fmtDate(iso);
}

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

/** "2026-12-04" -> "viernes 4 de diciembre" */
export function fmtDate(iso) {
  const d = isoToUTC(iso);
  return `${DAYS_PRETTY[d.getUTCDay()]} ${d.getUTCDate()} de ${MONTHS_PRETTY[d.getUTCMonth()]}`;
}

/** 150 -> "2 h 30 min" */
export function fmtDuration(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}
