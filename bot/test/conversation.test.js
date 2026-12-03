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
  return {
    booked,
    getConfig: async () => ({ workers, work_blocks: [[450, 720], [810, 1080]] }),
    availability: async (worker, date) => ({ worker, date, slots: ['07:30', '14:00', '16:00'] }),
    nextAvailable: async () => ({ next: null }),
    async book({ worker, date, time, client_phone, client_name }) {
      const w = workers.find((x) => x.id === worker);
      const start = toMin(time);
      const end = start + w.duration_min;
      const clash = booked.find((b) => b.worker === worker && b.date === date && start < b.e && b.s < end);
      if (clash) {
        throw new SchedulerError(409, {
          error: 'unavailable', reason: 'taken', suggestion_after: toHm(clash.e), suggestion_before: '10:00',
        });
      }
      const a = { id: nextId++, worker, worker_name: w.name, date, start: time, end: toHm(end), s: start, e: end, client_phone, client_name };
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

const now = () => new Date('2026-12-03T14:00:00Z'); // 9:00 am en Bogotá

function setup() {
  const scheduler = fakeScheduler();
  const bot = createConversation({ scheduler, now, logger: { error() {} } });
  const say = async (phone, text) => (await bot.handle(phone, text)).join('\n');
  return { scheduler, say };
}

test('flujo completo: agenda automáticamente si hay cupo', async () => {
  const { scheduler, say } = setup();
  assert.match(await say('A', 'hola'), /Agendar una cita/);
  assert.match(await say('A', '1'), /nombre/);
  assert.match(await say('A', 'ana pérez'), /Yuri.*2 h/s);
  assert.match(await say('A', '1'), /Para qué día/);
  assert.match(await say('A', 'mañana'), /Horarios disponibles con \*Yuri\*/);
  const reply = await say('A', '2 pm');
  assert.match(reply, /Listo, Ana Pérez/);
  assert.match(reply, /2:00 pm\* a 4:00 pm/);
  assert.equal(scheduler.booked.length, 1);
});

test('caso Yuri: X a las 2 pm, Y pide 2:30 pm y se le ofrece 4:00 pm', async () => {
  const { scheduler, say } = setup();
  await say('X', 'hola');
  await say('X', '1');
  await say('X', 'Xiomara');
  await say('X', 'yuri');
  await say('X', 'viernes');
  await say('X', '2pm');

  await say('Y', '1');
  await say('Y', 'Yolanda');
  await say('Y', '1');
  await say('Y', 'viernes');
  const reply = await say('Y', '2:30 pm');
  assert.match(reply, /2:30 pm\* Yuri ya está ocupada/);
  assert.match(reply, /\*4:00 pm\*, que es cuando Yuri queda libre/);

  assert.match(await say('Y', '1'), /Listo, Yolanda/);
  assert.deepEqual(scheduler.booked.map((b) => b.start), ['14:00', '16:00']);
});

test('todo en un mensaje: "cita con maria mañana a las 3 pm"', async () => {
  const { scheduler, say } = setup();
  assert.match(await say('C', 'quiero una cita con maria mañana a las 3 pm'), /nombre/);
  assert.match(await say('C', 'Carla'), /Listo, Carla/);
  assert.equal(scheduler.booked[0].worker, 'maria');
  assert.equal(scheduler.booked[0].start, '15:00');
});

test('ver y cancelar citas', async () => {
  const { scheduler, say } = setup();
  await say('D', 'agendar');
  await say('D', 'Dana');
  await say('D', '2');
  await say('D', 'viernes');
  await say('D', '8 am');
  assert.match(await say('D', 'mis citas'), /Ivon/);
  assert.match(await say('D', 'cancelar'), /Cuál cita/);
  assert.match(await say('D', '1'), /Cita cancelada/);
  assert.equal(scheduler.booked.length, 0);
});

test('menu reinicia la conversación', async () => {
  const { say } = setup();
  await say('E', '1');
  assert.match(await say('E', 'menu'), /Qué deseas hacer/);
});
