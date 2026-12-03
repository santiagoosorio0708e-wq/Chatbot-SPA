import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createConversation } from '../src/conversation.js';
import { SchedulerError } from '../src/schedulerClient.js';
import { createWorkerDesk } from '../src/workers.js';

const YURI = '573001112233';
const CLIENT = '573009998877';
const now = () => new Date('2026-12-03T14:00:00Z');

function fakes() {
  const appts = new Map();
  let nextId = 1;
  const scheduler = {
    getConfig: async () => ({ workers: [{ id: 'yuri', name: 'Yuri', duration_min: 120 }], work_blocks: [[450, 720], [810, 1080]] }),
    availability: async (worker, date) => ({ worker, date, slots: ['14:00'] }),
    nextAvailable: async () => ({ next: null }),
    async book(p) {
      const a = { id: nextId++, worker: p.worker, worker_name: 'Yuri', date: p.date, start: p.time, end: '16:00',
        client_phone: p.client_phone, client_name: p.client_name, status: p.require_confirmation ? 'pending' : 'booked' };
      appts.set(a.id, a);
      return { ...a };
    },
    async respond(id, worker, accept) {
      const a = appts.get(id);
      if (a.worker !== worker) throw new SchedulerError(403, { error: 'wrong_worker' });
      if (a.status !== 'pending') throw new SchedulerError(409, { error: 'already_responded', appointment: a });
      a.status = accept ? 'booked' : 'rejected';
      return { ...a };
    },
    dayAgenda: async () => [...appts.values()].filter((a) => a.status === 'pending' || a.status === 'booked'),
    clientAppointments: async () => [],
  };
  const sent = [];
  const whatsapp = {
    sendText: async (to, body) => { sent.push({ to, kind: 'text', body }); return { ok: true }; },
    sendButtons: async (to, body, buttons) => { sent.push({ to, kind: 'buttons', body, buttons }); return { ok: true }; },
    sendTemplate: async (to, name, lang, params, payloads) => { sent.push({ to, kind: 'template', name, params, payloads }); return { ok: true }; },
  };
  return { scheduler, whatsapp, sent, appts };
}

const flush = () => new Promise((r) => setTimeout(r, 10));

test('el número de la encargada se reconoce aunque se escriba con + y espacios', () => {
  const f = fakes();
  const desk = createWorkerDesk({ ...f, workerPhones: { yuri: '+57 300 111 2233' }, now });
  assert.equal(desk.workerFor(YURI), 'yuri');
  assert.equal(desk.hasPhone('yuri'), true);
  assert.equal(desk.hasPhone('ivon'), false);
});

test('flujo completo: clienta agenda, Yuri acepta, la clienta recibe confirmación', async () => {
  const f = fakes();
  const desk = createWorkerDesk({ ...f, workerPhones: { yuri: YURI }, now });
  const bot = createConversation({
    scheduler: f.scheduler, now, logger: { error() {} },
    needsConfirmation: desk.hasPhone, onBooked: desk.notifyNewAppointment,
  });
  await bot.handle(CLIENT, 'cita con yuri el viernes a las 2 pm');
  const reply = (await bot.handle(CLIENT, 'Ana')).join('\n');
  assert.match(reply, /quedó \*reservada\*/);
  assert.match(reply, /Ya le avisamos a Yuri/);
  await flush();

  const msg = f.sent.find((m) => m.to === YURI);
  assert.equal(msg.kind, 'buttons');
  assert.match(msg.body, /Cliente: \*Ana\*/);
  assert.match(msg.body, /2:00 pm a 4:00 pm/);
  assert.deepEqual(msg.buttons.map((b) => b.id), ['accept:1', 'reject:1']);

  const yuriReply = await desk.handleResponse(YURI, 'accept:1');
  assert.match(yuriReply[0], /aceptada/);
  const toClient = f.sent.find((m) => m.to === CLIENT);
  assert.match(toClient.body, /Yuri\* confirmó tu cita/);

  // Tocar otra vez el botón no cambia nada
  assert.match((await desk.handleResponse(YURI, 'reject:1'))[0], /Ya habías respondido/);
});

test('si Yuri rechaza, la clienta recibe que no hay disponibilidad por un asunto pendiente', async () => {
  const f = fakes();
  const desk = createWorkerDesk({ ...f, workerPhones: { yuri: YURI }, now });
  await f.scheduler.book({ worker: 'yuri', date: '2026-12-04', time: '14:00', client_phone: CLIENT, client_name: 'Ana', require_confirmation: true });
  const reply = await desk.handleResponse(YURI, 'reject:1');
  assert.match(reply[0], /rechazada/);
  const toClient = f.sent.find((m) => m.to === CLIENT);
  assert.match(toClient.body, /Yuri\* no tiene disponibilidad .* porque tiene un asunto pendiente/);
  assert.equal(f.appts.get(1).status, 'rejected');
});

test('solo la encargada de la cita puede responder', async () => {
  const f = fakes();
  const desk = createWorkerDesk({ ...f, workerPhones: { yuri: YURI }, now });
  await f.scheduler.book({ worker: 'yuri', date: '2026-12-04', time: '14:00', client_phone: CLIENT, client_name: 'Ana', require_confirmation: true });
  assert.match((await desk.handleResponse(CLIENT, 'accept:1'))[0], /solo lo puede usar la encargada/);
  assert.equal(f.appts.get(1).status, 'pending');
});

test('fuera de la ventana de 24 h se usa la plantilla aprobada', async () => {
  const f = fakes();
  const desk = createWorkerDesk({ ...f, workerPhones: { yuri: YURI }, template: { name: 'nueva_cita', lang: 'es' }, now });
  const a = await f.scheduler.book({ worker: 'yuri', date: '2026-12-04', time: '14:00', client_phone: CLIENT, client_name: 'Ana', require_confirmation: true });
  await desk.notifyNewAppointment(a);
  assert.equal(f.sent[0].kind, 'template');
  assert.deepEqual(f.sent[0].params, ['Yuri', 'Ana', 'viernes 4 de diciembre', '2:00 pm a 4:00 pm']);
  assert.deepEqual(f.sent[0].payloads, ['accept:1', 'reject:1']);

  // Si Yuri escribió hace poco, se usan botones normales (sin costo)
  desk.noteInbound(YURI);
  await desk.notifyNewAppointment(a);
  assert.equal(f.sent[1].kind, 'buttons');
});

test('sin número configurado la cita se confirma sola', async () => {
  const f = fakes();
  const desk = createWorkerDesk({ ...f, workerPhones: {}, now });
  const bot = createConversation({ scheduler: f.scheduler, now, logger: { error() {} }, needsConfirmation: desk.hasPhone });
  await bot.handle(CLIENT, 'cita con yuri el viernes a las 2 pm');
  assert.match((await bot.handle(CLIENT, 'Ana')).join('\n'), /quedó agendada/);
});

test('la encargada puede consultar su agenda escribiendo "hoy"', async () => {
  const f = fakes();
  const desk = createWorkerDesk({ ...f, workerPhones: { yuri: YURI }, now });
  await f.scheduler.book({ worker: 'yuri', date: '2026-12-03', time: '14:00', client_phone: CLIENT, client_name: 'Ana', require_confirmation: true });
  assert.equal(desk.workerFor(YURI), 'yuri');
  const r = await desk.handleText('yuri', 'hoy');
  assert.match(r[0], /Ana ⏳ \(sin responder\)/);
});
