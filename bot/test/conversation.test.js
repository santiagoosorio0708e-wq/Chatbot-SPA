import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createConversation } from '../src/conversation.js';
import { SchedulerError } from '../src/schedulerClient.js';

// Agenda falsa en memoria que imita las respuestas del servicio Python.
function fakeScheduler() {
  const workers = [
    { id: 'yuri', name: 'Yuri', duration_min: 120 },
    { id: 'ivon', name: 'Ivon', duration_min: 180 },
    { id: 'maria', name: 'Maria', duration_min: 150 },
  ];
  const booked = [];
  let nextId = 1;
  const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  const toHm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

  function prepare({ worker, date, time, client_phone, client_name, service }) {
    const w = workers.find((x) => x.id === worker);
    const start = toMin(time);
    const end = start + w.duration_min;
    const clash = booked.find((b) => b.worker === worker && b.date === date && start < b.e && b.s < end);
    if (clash) {
      throw new SchedulerError(409, {
        error: 'unavailable', reason: 'taken', suggestion_after: toHm(clash.e), suggestion_before: '10:00',
      });
    }
    return { worker, worker_name: w.name, date, start: time, end: toHm(end), s: start, e: end, client_phone, client_name, service };
  }

  return {
    booked,
    getConfig: async () => ({ workers, work_blocks: [[450, 720], [810, 1080]] }),
    availability: async (worker, date) => ({ worker, date, slots: ['07:30', '14:00', '16:00'] }),
    nextAvailable: async () => ({ next: null }),
    check: async (p) => ({ available: true, ...prepare(p) }),
    async book(p) {
      const a = { id: nextId++, ...prepare(p), status: 'booked' };
      booked.push(a);
      return a;
    },
    clientAppointments: async (phone) => booked.filter((b) => b.client_phone === phone),
    cancel: async (id) => {
      const i = booked.findIndex((b) => b.id === id);
      return booked.splice(i, 1)[0];
    },
  };
}

const now = () => new Date('2026-12-03T14:00:00Z'); // jueves 3 de diciembre, 9:00 am en Bogotá

function setup() {
  const scheduler = fakeScheduler();
  const bot = createConversation({ scheduler, now, logger: { error() {} } });
  const say = async (phone, text) => (await bot.handle(phone, text)).join('\n');
  return { scheduler, bot, say };
}

test('flujo completo: nombre, servicio, encargada, día, hora y confirmación', async () => {
  const { scheduler, say } = setup();
  assert.match(await say('A', 'hola'), /Agendar una cita/);
  assert.match(await say('A', '1'), /nombre/);
  assert.match(await say('A', 'ana pérez'), /Qué te vas a hacer/);
  assert.match(await say('A', 'acrílicas'), /Yuri.*2 h/s);
  assert.match(await say('A', '1'), /Para qué día/);
  assert.match(await say('A', 'mañana'), /Horarios disponibles con \*Yuri\* para \*mañana, viernes 4 de diciembre\*/);
  const confirm = await say('A', '2 pm');
  assert.match(confirm, /confirma tu cita/);
  assert.match(confirm, /Servicio: \*Uñas acrílicas\*/);
  assert.match(confirm, /Día: \*mañana, viernes 4 de diciembre\*/);
  assert.match(confirm, /Hora: \*2:00 pm\* a 4:00 pm/);
  assert.equal(scheduler.booked.length, 0); // todavía no se guarda
  const reply = await say('A', 'si');
  assert.match(reply, /Listo, Ana Pérez/);
  assert.equal(scheduler.booked.length, 1);
  assert.equal(scheduler.booked[0].service, 'Uñas acrílicas');
});

test('"hoy a las 2 pm" se entiende como jueves 3 de diciembre a las 2 pm', async () => {
  const { scheduler, say } = setup();
  // Todo viene en un mensaje: lo primero que responde es la confirmación con la fecha completa.
  const first = await say('H', 'Soy Helena, quiero semipermanente con yuri hoy a las 2 pm');
  assert.match(first, /Nombre: \*Helena\*/);
  assert.match(first, /Servicio: \*Semipermanente\*/);
  assert.match(first, /Día: \*hoy, jueves 3 de diciembre\*/);
  assert.match(first, /Hora: \*2:00 pm\*/);
  assert.match(await say('H', 'si'), /Día: \*hoy, jueves 3 de diciembre\*/);
  assert.equal(scheduler.booked[0].date, '2026-12-03');
});

test('se puede cambiar el día desde la confirmación', async () => {
  const { scheduler, say } = setup();
  await say('M', 'Soy Mila, quiero pedicure con maria mañana a las 8 am');
  assert.match(await say('M', '2'), /Para qué día/);
  assert.match(await say('M', 'el viernes a las 3 pm'), /Día: \*mañana, viernes 4 de diciembre\*.*Hora: \*3:00 pm\*/s);
  assert.match(await say('M', '1'), /Listo, Mila/);
  assert.equal(scheduler.booked[0].start, '15:00');
});

test('caso Yuri: X a las 2 pm, Y pide 2:30 pm y se le ofrece 4:00 pm', async () => {
  const { scheduler, say } = setup();
  await say('X', 'hola');
  await say('X', '1');
  await say('X', 'Xiomara');
  await say('X', 'gel');
  await say('X', 'yuri');
  await say('X', 'viernes');
  await say('X', '2pm');
  await say('X', '1');

  await say('Y', '1');
  await say('Y', 'Yolanda');
  await say('Y', 'manicure');
  await say('Y', '1');
  await say('Y', 'viernes');
  const reply = await say('Y', '2:30 pm');
  assert.match(reply, /a las \*2:30 pm\* Yuri ya está ocupada/);
  assert.match(reply, /\*4:00 pm\*, que es cuando Yuri queda libre/);

  assert.match(await say('Y', '1'), /Hora: \*4:00 pm\*/);
  assert.match(await say('Y', '1'), /Listo, Yolanda/);
  assert.deepEqual(scheduler.booked.map((b) => b.start), ['14:00', '16:00']);
});

test('si otra clienta toma el horario mientras confirma, se ofrecen alternativas', async () => {
  const { scheduler, say } = setup();
  await say('P1', 'Soy Pía, quiero acrílicas con yuri mañana a las 2 pm');
  await say('P2', 'Soy Lina, quiero gel con yuri mañana a las 2 pm');
  assert.match(await say('P1', 'si'), /Listo, Pía/);
  assert.match(await say('P2', 'si'), /ya está ocupada/);
  assert.equal(scheduler.booked.length, 1);
});

test('ver y cancelar citas', async () => {
  const { scheduler, say } = setup();
  await say('D', 'Soy Dana, quiero acrílicas con ivon el viernes a las 8 am');
  await say('D', '1');
  assert.match(await say('D', 'mis citas'), /Uñas acrílicas con \*Ivon\*/);
  assert.match(await say('D', 'cancelar'), /Cuál cita/);
  assert.match(await say('D', '1'), /Cita cancelada/);
  assert.equal(scheduler.booked.length, 0);
});

test('menu reinicia la conversación', async () => {
  const { say } = setup();
  await say('E', '1');
  assert.match(await say('E', 'menu'), /Qué deseas hacer/);
});

// ---------- comportamiento con mucho flujo: sin spam ----------

test('si saludan varias veces, el menú se envía una sola vez', async () => {
  const { say } = setup();
  assert.match(await say('G', 'hola'), /Agendar una cita/);
  assert.equal(await say('G', 'hola'), '');
  assert.equal(await say('G', 'buenas tardes'), '');
  assert.equal(await say('G', 'Holaaa'), '');
  assert.match(await say('G', 'menu'), /Agendar una cita/);
});

test('comentarios que no tienen que ver con citas se ignoran', async () => {
  const { say } = setup();
  assert.match(await say('C', 'hola'), /Agendar una cita/);
  assert.equal(await say('C', 'que lindo día hoy'), '');
  assert.equal(await say('C', 'jajaja'), '');
  assert.match(await say('N', 'buenas info del spa'), /Agendar una cita/);
  assert.equal(await say('N', 'info del spa'), '');
});

test('en medio del agendamiento: saludo o comentario no rompe el flujo y solo se recuerda una vez', async () => {
  const { scheduler, say } = setup();
  await say('F', 'hola');
  await say('F', '1');
  await say('F', 'Fernanda');
  await say('F', 'pedicure');
  assert.match(await say('F', '1'), /Para qué día/);
  assert.equal(await say('F', 'hola'), '');
  assert.match(await say('F', 'ay qué pena la demora'), /No entendí la fecha/);
  assert.equal(await say('F', 'es que estaba ocupada'), '');
  assert.equal(await say('F', 'jaja'), '');
  assert.match(await say('F', 'mañana a las 2 pm'), /confirma tu cita/);
  assert.match(await say('F', 'ok'), /Listo, Fernanda/);
  assert.equal(scheduler.booked.length, 1);
});

test('una pregunta no se toma como nombre ni como servicio', async () => {
  const { say } = setup();
  await say('P', '1');
  assert.match(await say('P', 'cuánto vale el masaje?'), /escribe el nombre/);
  assert.equal(await say('P', 'gracias'), '');
  assert.match(await say('P', 'Paola'), /Qué te vas a hacer/);
  assert.match(await say('P', 'cuánto vale?'), /cuéntame qué te vas a hacer/);
  assert.match(await say('P', 'uñas con diseño de flores'), /Con cuál de nuestras encargadas/);
});

test('después de agendar el bot cierra el chat y no responde más', async () => {
  const { say } = setup();
  await say('Z', 'cita con ivon mañana a las 8 am para manicure');
  await say('Z', 'Zulma');
  const done = await say('Z', '1');
  assert.match(done, /Listo, Zulma/);
  assert.match(done, /cerramos este chat/);
  assert.equal(await say('Z', 'gracias!!'), '');
  assert.equal(await say('Z', 'hola'), '');
  assert.equal(await say('Z', '👍'), '');
  assert.match(await say('Z', 'quiero ver mis citas'), /Tus próximas citas/);
});

test('cancelar también cierra el chat', async () => {
  const { say } = setup();
  await say('K', 'Soy Karen, quiero gel con maria mañana a las 8 am');
  await say('K', 'si');
  assert.match(await say('K', 'cancelar'), /Cuál cita quieres cancelar/);
  assert.match(await say('K', '1'), /cerramos este chat/);
  assert.equal(await say('K', 'ok gracias'), '');
});

test('pasadas 5 horas el chat se reabre y el bot vuelve a atender', async () => {
  let t = new Date('2026-12-03T14:00:00Z').getTime();
  const scheduler = fakeScheduler();
  const bot = createConversation({ scheduler, now: () => new Date(t), logger: { error() {} } });
  const say = async (text) => (await bot.handle('R', text)).join('\n');
  await say('Soy Rosa, quiero acrílicas con yuri mañana a las 2 pm');
  assert.match(await say('si'), /cerramos este chat/);
  t += 4 * 3_600_000;
  assert.equal(await say('hola'), '');
  t += 1.1 * 3_600_000;
  assert.match(await say('hola'), /Agendar una cita/);
});

test('a un audio se le pide escribir, una sola vez cada 30 minutos', async () => {
  const { bot } = setup();
  const r = bot.handleAudio('AU').join('\n');
  assert.match(r, /no puedo escuchar audios/);
  assert.match(r, /día y la hora/);
  assert.match(r, /tipo de uñas/);
  assert.match(r, /Tu nombre/);
  assert.deepEqual(bot.handleAudio('AU'), []);
});

test('el mensaje que pide el audio se entiende completo', async () => {
  const { say } = setup();
  // Siguiendo el ejemplo del aviso de audio, solo falta elegir encargada.
  assert.match(await say('L', 'Soy Laura, quiero uñas acrílicas mañana a las 2 pm'), /Con cuál de nuestras encargadas/);
  const confirm = await say('L', 'yuri');
  assert.match(confirm, /Nombre: \*Laura\*/);
  assert.match(confirm, /Día: \*mañana, viernes 4 de diciembre\*/);
});
