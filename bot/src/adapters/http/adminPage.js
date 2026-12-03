// Panel de agenda (/admin): página HTML generada en el servidor, sin dependencias.
import { addDays, fmt12, fmtDate } from '../../domain/calendar.js';

const PX_PER_MIN = 1.5;

export const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const toMin = (v) => {
  if (typeof v === 'number') return v;
  const [h, m] = String(v).split(':').map(Number);
  return h * 60 + m;
};

const isoWeekday = (iso) => {
  const d = new Date(`${iso}T12:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
};

function fmtHours(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

const WA_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2c-1.5 0-3-.4-4.3-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1-.7-.3-1.4-.7-2-1.3-.5-.5-1-1.1-1.3-1.7-.1-.2 0-.4.1-.5l.4-.5.2-.4v-.4l-.8-1.9c-.2-.5-.4-.4-.6-.4h-.5c-.2 0-.4.1-.6.3-.6.6-.9 1.4-.9 2.2.1 1 .5 2 1.1 2.8 1.2 1.7 2.7 3 4.6 3.8.5.2 1 .4 1.5.5.6.2 1.2.1 1.7-.1.5-.2 1-.6 1.2-1.1.1-.3.1-.6.1-.9l-.6-.3Z"/></svg>';

/**
 * @param {object} p
 * @param {string} p.fecha   día mostrado (YYYY-MM-DD)
 * @param {string} p.today   hoy en la zona del negocio
 * @param {number|null} p.nowMin minutos desde medianoche (hora local del negocio)
 * @param {object} p.cfg     respuesta de /config del agendador
 * @param {Array}  p.list    citas activas del día
 * @param {string} p.token   token del panel (ya validado)
 * @param {string} p.businessName
 */
export function renderAdminPage({ fecha, today, nowMin, cfg, list, token, businessName, waStatus = null }) {
  const tk = encodeURIComponent(token);
  const link = (d) => `?token=${tk}&fecha=${d}`;
  const blocks = (cfg.work_blocks || []).map(([a, b]) => [toMin(a), toMin(b)]);
  const dayStart = Math.min(...blocks.map((b) => b[0]));
  const dayEnd = Math.max(...blocks.map((b) => b[1]));
  const height = (dayEnd - dayStart) * PX_PER_MIN;
  const y = (min) => (min - dayStart) * PX_PER_MIN;
  const open = (cfg.work_days || [1, 2, 3, 4, 5, 6]).includes(isoWeekday(fecha));
  const isToday = fecha === today;

  // --- Resumen del día ---
  const confirmed = list.filter((a) => a.status === 'booked').length;
  const pending = list.filter((a) => a.status === 'pending').length;
  const capacity = blocks.reduce((s, [a, b]) => s + (b - a), 0) * cfg.workers.length;
  const busy = list.reduce((s, a) => s + (toMin(a.end) - toMin(a.start)), 0);
  const occupancy = capacity ? Math.round((busy / capacity) * 100) : 0;

  // --- Eje de horas y franjas de descanso ---
  const ticks = [];
  for (let m = Math.ceil(dayStart / 30) * 30; m <= dayEnd; m += 30) {
    ticks.push(`<div class="tick${m % 60 ? ' half' : ''}" style="top:${y(m)}px"><span>${m % 60 ? '' : fmt12(`${String(Math.floor(m / 60)).padStart(2, '0')}:00`).replace(':00', '')}</span></div>`);
  }
  const sorted = [...blocks].sort((a, b) => a[0] - b[0]);
  const breaks = [];
  for (let i = 1; i < sorted.length; i++) {
    const [s, e] = [sorted[i - 1][1], sorted[i][0]];
    if (e > s) breaks.push(`<div class="break" style="top:${y(s)}px;height:${(e - s) * PX_PER_MIN}px"><span>Almuerzo</span></div>`);
  }
  const nowLine = isToday && nowMin != null && nowMin >= dayStart && nowMin <= dayEnd
    ? `<div class="now" style="top:${y(nowMin)}px"></div>` : '';

  // --- Columna por encargada ---
  const cols = cfg.workers.map((w, idx) => {
    const mine = list.filter((a) => a.worker === w.id);
    const mineBusy = mine.reduce((s, a) => s + (toMin(a.end) - toMin(a.start)), 0);
    const cards = mine.map((a) => {
      const s = toMin(a.start);
      const e = toMin(a.end);
      const isPending = a.status === 'pending';
      const phone = escapeHtml(a.client_phone);
      return `<article class="appt ${isPending ? 'pending' : 'booked'}" style="top:${y(s) + 2}px;height:${(e - s) * PX_PER_MIN - 4}px">
        <div class="appt-top"><span class="time">${fmt12(a.start)} – ${fmt12(a.end)}</span>
        <span class="badge">${isPending ? 'Por confirmar' : 'Confirmada'}</span></div>
        <div class="client">${escapeHtml(a.client_name)}</div>
        ${a.service ? `<div class="svc">💅 ${escapeHtml(a.service)}</div>` : ''}
        <div class="meta"><a class="wa" href="https://wa.me/${phone}" target="_blank" rel="noopener">${WA_ICON}+${phone}</a><span class="id">#${a.id}</span></div>
      </article>`;
    }).join('');
    return `<section class="col c${idx % 3}">
      <header><div class="avatar">${escapeHtml(w.name.charAt(0))}</div>
        <div><h2>${escapeHtml(w.name)}</h2><p>${mine.length} ${mine.length === 1 ? 'cita' : 'citas'} · ${fmtHours(mineBusy)} ocupada</p></div>
        <span class="dur" title="Duración de cada cita">${fmtHours(w.duration_min)}</span></header>
      <div class="lane" style="height:${height}px">${breaks.join('')}${nowLine}${cards}</div>
    </section>`;
  }).join('');

  const body = open
    ? `<div class="board"><div class="axis" style="height:${height}px;margin-top:var(--head)">${ticks.join('')}</div>
       <div class="cols">${cols}</div></div>`
    : `<div class="closed"><div class="closed-icon">🌙</div><h2>Día de descanso</h2><p>El spa no atiende el ${escapeHtml(fmtDate(fecha))}.</p></div>`;

  const title = isToday ? 'Hoy' : fmtDate(fecha).replace(/^./, (c) => c.toUpperCase());

  return `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
${isToday ? '<meta http-equiv="refresh" content="60">' : ''}
<title>Agenda · ${escapeHtml(businessName)}</title>
<style>
:root{--bg:#f7f2ee;--card:#fff;--ink:#2b2129;--muted:#8a7d86;--line:#ece4df;--plum:#6d3b5e;--rose:#c9809b;
--gold:#c9a15b;--ok:#2f8f6b;--warn:#c7851c;--head:72px;
--c0:#8e4e7a;--c0s:#f6e9f1;--c1:#4f6fa8;--c1s:#e9eef8;--c2:#3e8c7c;--c2s:#e5f3ef}
*{box-sizing:border-box}
body{margin:0;font-family:"Segoe UI",system-ui,-apple-system,Roboto,sans-serif;background:var(--bg);color:var(--ink)}
a{color:inherit}
.top{background:linear-gradient(120deg,#4a2342,#7a4068 55%,#b8708f);color:#fff;padding:1.4rem clamp(1rem,4vw,2.5rem) 4.5rem}
.brand{display:flex;align-items:center;justify-content:space-between;gap:1rem;flex-wrap:wrap}
.logo{font-family:Georgia,"Times New Roman",serif;font-size:1.6rem;letter-spacing:.04em}
.logo small{display:block;font-family:"Segoe UI",system-ui,sans-serif;font-size:.72rem;letter-spacing:.25em;text-transform:uppercase;opacity:.75}
.nav{display:flex;align-items:center;gap:.5rem;flex-wrap:wrap}
.nav a,.nav button,.nav input{border:1px solid #ffffff55;background:#ffffff1f;color:#fff;border-radius:999px;padding:.45rem .9rem;font:inherit;font-size:.9rem;text-decoration:none;cursor:pointer;backdrop-filter:blur(4px)}
.nav a:hover,.nav button:hover{background:#ffffff38}
.nav input{color-scheme:dark;padding:.38rem .8rem}
.nav .today{background:#fff;color:var(--plum);font-weight:600}
.nav .wa-chip.on{background:#1f9d5533;border-color:#7be0a9}
.nav .wa-chip.off{background:#fff;color:#b4231f;font-weight:600;animation:pulse 2s infinite}
@keyframes pulse{50%{box-shadow:0 0 0 6px #ffffff33}}
h1{font-family:Georgia,serif;font-weight:400;font-size:clamp(1.5rem,3.5vw,2.2rem);margin:1.2rem 0 .2rem}
.sub{opacity:.8;margin:0}
.wrap{padding:0 clamp(1rem,4vw,2.5rem) 2.5rem;margin-top:-3.2rem}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:.9rem;margin-bottom:1.4rem}
.stat{background:var(--card);border-radius:16px;padding:1rem 1.2rem;box-shadow:0 6px 24px #4a234214}
.stat .n{font-size:1.9rem;font-weight:600;line-height:1.1}
.stat .l{color:var(--muted);font-size:.85rem;margin-top:.2rem}
.stat.ok .n{color:var(--ok)}.stat.warn .n{color:var(--warn)}
.bar{height:6px;background:var(--line);border-radius:9px;margin-top:.6rem;overflow:hidden}
.bar i{display:block;height:100%;background:linear-gradient(90deg,var(--rose),var(--plum));border-radius:9px}
.board{display:flex;background:var(--card);border-radius:20px;padding:1rem 1rem 1.2rem .4rem;box-shadow:0 6px 24px #4a234214;overflow-x:auto}
.axis{position:relative;flex:0 0 52px}
.tick{position:absolute;left:0;right:0;height:0}
.tick span{position:absolute;right:8px;top:-.55em;font-size:.75rem;color:var(--muted);white-space:nowrap}
.cols{flex:1;display:grid;grid-template-columns:repeat(${cfg.workers.length},minmax(210px,1fr));gap:.8rem}
.col header{height:var(--head);display:flex;align-items:center;gap:.7rem;padding:0 .3rem}
.col h2{margin:0;font-size:1.05rem}
.col header p{margin:.1rem 0 0;color:var(--muted);font-size:.8rem}
.avatar{width:40px;height:40px;border-radius:50%;display:grid;place-items:center;color:#fff;font-weight:600;font-family:Georgia,serif;font-size:1.15rem;flex:none}
.dur{margin-left:auto;font-size:.75rem;padding:.2rem .55rem;border-radius:999px;white-space:nowrap}
.lane{position:relative;border-radius:14px;background:
  repeating-linear-gradient(to bottom,var(--line) 0 1px,transparent 1px ${30 * PX_PER_MIN}px);background-color:#fcfaf8;
  background-position:0 ${y(Math.ceil(dayStart / 30) * 30)}px}
.break{position:absolute;left:0;right:0;background:repeating-linear-gradient(-45deg,#f1ebe7 0 8px,#f7f2ee 8px 16px);display:grid;place-items:center;border-block:1px dashed #e0d5cf}
.break span{font-size:.72rem;letter-spacing:.15em;text-transform:uppercase;color:var(--muted)}
.now{position:absolute;left:-4px;right:0;height:2px;background:#e0475b;z-index:3}
.now::before{content:"";position:absolute;left:-3px;top:-4px;width:10px;height:10px;border-radius:50%;background:#e0475b}
.appt{position:absolute;left:6px;right:6px;border-radius:12px;padding:.55rem .7rem;overflow:hidden;z-index:2;
  border-left:4px solid var(--accent);background:var(--soft);transition:transform .15s,box-shadow .15s}
.appt:hover{transform:translateY(-1px);box-shadow:0 8px 20px #4a234222}
.appt.pending{background:repeating-linear-gradient(-45deg,var(--soft) 0 10px,#fff 10px 20px);border-left-style:dashed}
.appt-top{display:flex;justify-content:space-between;align-items:center;gap:.4rem}
.time{font-weight:600;font-size:.85rem;color:var(--accent)}
.badge{font-size:.68rem;font-weight:600;padding:.15rem .5rem;border-radius:999px;background:#dff3ea;color:var(--ok);white-space:nowrap}
.pending .badge{background:#fdf0da;color:var(--warn)}
.client{font-weight:600;margin:.35rem 0 .25rem;font-size:1rem}
.svc{font-size:.8rem;color:var(--accent);margin:-.1rem 0 .25rem}
.meta{display:flex;justify-content:space-between;align-items:center;font-size:.78rem;color:var(--muted)}
.wa{display:inline-flex;align-items:center;gap:.3rem;text-decoration:none;color:#1f9d55}
.wa svg{width:14px;height:14px}
.wa:hover{text-decoration:underline}
.c0{--accent:var(--c0);--soft:var(--c0s)}.c1{--accent:var(--c1);--soft:var(--c1s)}.c2{--accent:var(--c2);--soft:var(--c2s)}
.c0 .avatar{background:var(--c0)}.c1 .avatar{background:var(--c1)}.c2 .avatar{background:var(--c2)}
.dur{background:var(--soft);color:var(--accent)}
.closed{background:var(--card);border-radius:20px;padding:3rem 1rem;text-align:center;box-shadow:0 6px 24px #4a234214}
.closed-icon{font-size:2.5rem}.closed h2{font-family:Georgia,serif;font-weight:400;margin:.4rem 0}.closed p{color:var(--muted)}
.legend{display:flex;gap:1.2rem;flex-wrap:wrap;color:var(--muted);font-size:.8rem;margin-top:1rem}
.legend span{display:inline-flex;align-items:center;gap:.4rem}
.sw{width:14px;height:14px;border-radius:4px;background:#f6e9f1;border-left:3px solid var(--c0)}
.sw.p{background:repeating-linear-gradient(-45deg,#f6e9f1 0 4px,#fff 4px 8px);border-left-style:dashed}
.sw.n{background:#e0475b;height:3px;border:0}
@media (max-width:640px){.top{padding-bottom:4rem}.logo{font-size:1.3rem}.board{padding-left:0}}
@media print{.top{background:none;color:var(--ink)}.nav{display:none}.wrap{margin-top:0}.stat,.board{box-shadow:none;border:1px solid var(--line)}}
</style></head>
<body>
<div class="top">
  <div class="brand">
    <div class="logo">${escapeHtml(businessName)}<small>Agenda de citas</small></div>
    <form class="nav" method="get">
      <input type="hidden" name="token" value="${escapeHtml(token)}">
      <a href="${link(addDays(fecha, -1))}" aria-label="Día anterior">◀</a>
      <input type="date" name="fecha" value="${fecha}" onchange="this.form.submit()" aria-label="Elegir fecha">
      <a href="${link(addDays(fecha, 1))}" aria-label="Día siguiente">▶</a>
      ${isToday ? '' : `<a class="today" href="${link(today)}">Hoy</a>`}
      ${waStatus ? `<a class="wa-chip ${waStatus === 'open' ? 'on' : 'off'}" href="/admin/whatsapp?token=${tk}">${waStatus === 'open' ? '● WhatsApp conectado' : '⚠ WhatsApp sin vincular'}</a>` : ''}
    </form>
  </div>
  <h1>${escapeHtml(title)}</h1>
  <p class="sub">${escapeHtml(fmtDate(fecha))}${isToday ? ' · se actualiza cada minuto' : ''}</p>
</div>
<div class="wrap">
  <div class="stats">
    <div class="stat"><div class="n">${list.length}</div><div class="l">Citas del día</div></div>
    <div class="stat ok"><div class="n">${confirmed}</div><div class="l">Confirmadas</div></div>
    <div class="stat warn"><div class="n">${pending}</div><div class="l">Por confirmar</div></div>
    <div class="stat"><div class="n">${open ? `${occupancy}%` : '—'}</div><div class="l">Ocupación de la agenda</div><div class="bar"><i style="width:${open ? occupancy : 0}%"></i></div></div>
  </div>
  ${body}
  <div class="legend"><span><i class="sw"></i>Confirmada</span><span><i class="sw p"></i>Esperando que la encargada acepte</span>${isToday ? '<span><i class="sw n"></i>Hora actual</span>' : ''}</div>
</div>
</body></html>`;
}

const STATUS_TEXT = {
  open: ['Conectado', 'El bot está atendiendo el WhatsApp del spa.'],
  qr: ['Esperando vinculación', 'Escanea el código QR o pide un código de vinculación.'],
  pairing: ['Esperando el código', 'Escribe el código en el celular del spa.'],
  starting: ['Conectando…', 'Un momento, se está estableciendo la conexión.'],
  closed: ['Reconectando…', 'Se perdió la conexión; el bot reintenta solo.'],
  logged_out: ['Desvinculado', 'La sesión se cerró. Genera un código nuevo para vincular otra vez.'],
};

/** Página para vincular el WhatsApp del spa (QR o código) y ver el estado de la conexión. */
export function renderWhatsAppPage({ status, qrSvg, pairingCode, phone, token, businessName, error }) {
  const tk = escapeHtml(token);
  const [label, help] = STATUS_TEXT[status] || [status, ''];
  const waiting = status !== 'open';
  const linkBox = status === 'open'
    ? `<div class="ok-box"><div class="big">✅</div><p>Vinculado al número <b>+${escapeHtml(phone)}</b>.</p>
       <form method="post" action="/admin/whatsapp/logout" onsubmit="return confirm('¿Seguro? El bot dejará de responder hasta que vuelvas a vincular el número.')">
       <input type="hidden" name="token" value="${tk}"><button class="danger">Desvincular número</button></form></div>`
    : `<div class="grid">
        <div class="box"><h2>Opción 1 · Escanear QR</h2>
          ${pairingCode ? '<p class="muted">Estás usando el código de vinculación.</p>' : (qrSvg ? `<div class="qr">${qrSvg}</div>` : '<p class="muted">Generando código QR…</p>')}
          <ol><li>Abre WhatsApp Business en el celular del spa.</li><li>Toca <b>⋮</b> o <b>Configuración</b> → <b>Dispositivos vinculados</b>.</li><li>Toca <b>Vincular un dispositivo</b> y escanea este código.</li></ol></div>
        <div class="box"><h2>Opción 2 · Código de 8 letras</h2>
          <p class="muted">Útil si abres esta página desde el mismo celular y no puedes escanear.</p>
          ${pairingCode ? `<div class="code">${escapeHtml(pairingCode.match(/.{1,4}/g).join('-'))}</div>
            <ol><li>En el celular: <b>Dispositivos vinculados</b> → <b>Vincular un dispositivo</b>.</li><li>Toca <b>Vincular con el número de teléfono</b>.</li><li>Escribe este código.</li></ol>`
          : `<form method="post" action="/admin/whatsapp/pair"><input type="hidden" name="token" value="${tk}">
            <label>Número del spa con código de país<input name="phone" inputmode="numeric" placeholder="573001234567" required></label>
            <button>Pedir código</button></form>`}
        </div></div>`;

  return `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
${waiting ? '<meta http-equiv="refresh" content="8">' : ''}
<title>WhatsApp · ${escapeHtml(businessName)}</title>
<style>
*{box-sizing:border-box}body{margin:0;font-family:"Segoe UI",system-ui,sans-serif;background:#f7f2ee;color:#2b2129}
.top{background:linear-gradient(120deg,#4a2342,#7a4068 55%,#b8708f);color:#fff;padding:1.4rem clamp(1rem,4vw,2.5rem) 4.5rem}
.top a{color:#fff;opacity:.85;text-decoration:none;font-size:.9rem}
.logo{font-family:Georgia,serif;font-size:1.6rem}h1{font-family:Georgia,serif;font-weight:400;margin:1rem 0 .2rem}
.wrap{max-width:900px;margin:-3.2rem auto 2rem;padding:0 1rem}
.card{background:#fff;border-radius:20px;padding:1.4rem;box-shadow:0 6px 24px #4a234214}
.state{display:flex;align-items:center;gap:.8rem;margin-bottom:1.2rem}
.dot{width:14px;height:14px;border-radius:50%;background:${status === 'open' ? '#2f8f6b' : '#c7851c'};box-shadow:0 0 0 5px ${status === 'open' ? '#2f8f6b22' : '#c7851c22'}}
.state b{font-size:1.15rem}.muted{color:#8a7d86}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:1rem}
.box{border:1px solid #ece4df;border-radius:16px;padding:1rem 1.2rem}.box h2{font-size:1rem;margin:.2rem 0 .8rem;color:#6d3b5e}
.qr{display:grid;place-items:center;background:#fff;padding:.5rem}.qr svg{width:100%;max-width:260px;height:auto}
.code{font:600 2rem ui-monospace,Consolas,monospace;letter-spacing:.15em;text-align:center;background:#f6e9f1;color:#6d3b5e;border-radius:12px;padding:.8rem;margin:.5rem 0}
ol{padding-left:1.2rem;line-height:1.6;font-size:.92rem}
label{display:block;font-size:.9rem;color:#8a7d86}
input{display:block;width:100%;margin:.4rem 0 .8rem;padding:.65rem .8rem;border:1px solid #e0d5cf;border-radius:10px;font:inherit}
button{background:#6d3b5e;color:#fff;border:0;border-radius:999px;padding:.65rem 1.3rem;font:inherit;font-weight:600;cursor:pointer}
button.danger{background:#fff;color:#b4231f;border:1px solid #e9b4b2}
.ok-box{text-align:center;padding:1rem}.ok-box .big{font-size:3rem}
.err{background:#fdecea;color:#b4231f;border-radius:12px;padding:.7rem 1rem;margin-bottom:1rem}
.tips{margin-top:1.2rem;font-size:.88rem;color:#5c4f58;background:#fcfaf8;border-radius:14px;padding:1rem 1.2rem}
.tips h3{margin:.1rem 0 .5rem;font-size:.95rem;color:#6d3b5e}.tips ul{margin:0;padding-left:1.1rem;line-height:1.6}
</style></head><body>
<div class="top"><div class="logo">${escapeHtml(businessName)}</div><a href="/admin?token=${encodeURIComponent(token)}">← Volver a la agenda</a><h1>Conexión de WhatsApp</h1></div>
<div class="wrap"><div class="card">
  ${error ? `<div class="err">${escapeHtml(error)}</div>` : ''}
  <div class="state"><span class="dot"></span><div><b>${escapeHtml(label)}</b><div class="muted">${escapeHtml(help)}</div></div></div>
  ${linkBox}
  <div class="tips"><h3>Para cuidar el número</h3><ul>
    <li>Al vincular, el bot <b>no responde mensajes anteriores</b>: solo atiende los que lleguen desde ese momento.</li>
    <li>Las encargadas deben <b>guardar el número del spa</b> en sus contactos y escribirle una vez.</li>
    <li>Si respondes un chat a mano desde el celular, el bot se calla en ese chat por 5 horas. Escribe <b>/bot</b> en ese chat para reactivarlo.</li>
    <li>No uses este número para mensajes masivos ni para escribir a quien no lo ha contactado.</li>
    <li>No cierres la sesión desde el celular salvo que quieras desconectar el bot.</li>
  </ul></div>
</div></div></body></html>`;
}
