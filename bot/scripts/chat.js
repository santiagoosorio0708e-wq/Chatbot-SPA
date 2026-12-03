// Chat en la terminal para probar la conversación contra el servicio de agenda real.
// Uso: npm run chat            (simula al número 573000000000)
//      npm run chat -- 573111  (otro número, para simular a otra clienta)
import readline from 'node:readline/promises';
import { config } from '../src/config.js';
import { createHttpAgendaClient } from '../src/adapters/agenda/httpAgendaClient.js';
import { createConversation } from '../src/application/clientConversation.js';

const phone = process.argv[2] || '573000000000';
const conversation = createConversation({
  agenda: createHttpAgendaClient(config.schedulerUrl),
  timezone: config.timezone,
  businessName: config.businessName,
});

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
console.log(`Simulando a la clienta ${phone}. Ctrl+C para salir.\n`);
for (;;) {
  const text = await rl.question('👤 ');
  for (const reply of await conversation.handle(phone, text)) console.log(`\n🤖 ${reply}\n`);
}
