import fs from 'fs';
import path from 'path';

// 1. Parchear messages-send.js:
// Corregir bug crítico de Baileys v6.7.x donde authState.creds?.me?.lid sin ':device' genera '@lid@lid'
// o codifica el número telefónico como '@lid', dejando los mensajes en "Esperando el mensaje / puede demorar en enviarse".
const sendFile = path.resolve('node_modules/@whiskeysockets/baileys/lib/Socket/messages-send.js');
try {
    if (fs.existsSync(sendFile)) {
        let content = fs.readFileSync(sendFile, 'utf8');
        let patched = false;

        const targetLoopOld1 = `                for (const { user, device } of devices) {
                    const isMe = user === meUser;
                    const jid = jidEncode(isMe && isLid ? authState.creds?.me?.lid.split(':')[0] || user : user, isLid ? 'lid' : 's.whatsapp.net', device);`;

        const targetLoopOld2 = `                for (const { user, device } of devices) {
                    const isMe = user === meUser;
                    const jid = jidEncode(isMe && isLid ? authState.creds?.me?.lid?.split(':')[0] || user : user, isLid ? 'lid' : 's.whatsapp.net', device);`;

        const replacementLoop = `                const meLidUser = jidDecode(authState.creds?.me?.lid || '')?.user;
                for (const { user, device } of devices) {
                    const isMe = user === meUser || (Boolean(meLidUser) && user === meLidUser);
                    const targetUser = isMe ? (isLid && meLidUser ? meLidUser : meUser) : user;
                    const targetServer = (isLid && (!isMe || Boolean(meLidUser))) ? 'lid' : 's.whatsapp.net';
                    const jid = jidEncode(targetUser, targetServer, device);`;

        if (content.includes(targetLoopOld1)) {
            content = content.replace(targetLoopOld1, replacementLoop);
            patched = true;
        } else if (content.includes(targetLoopOld2)) {
            content = content.replace(targetLoopOld2, replacementLoop);
            patched = true;
        } else if (content.includes('authState.creds?.me?.lid.split')) {
            content = content.replace('authState.creds?.me?.lid.split', 'authState.creds?.me?.lid?.split');
            patched = true;
        }

        if (patched) {
            fs.writeFileSync(sendFile, content, 'utf8');
            console.log('✅ [fix-baileys] Parche aplicado a messages-send.js (entrega @lid y sesiones Signal corregidas).');
        } else {
            console.log('ℹ️ [fix-baileys] messages-send.js ya se encuentra actualizado.');
        }
    }
} catch (err) {
    console.warn('⚠️ [fix-baileys] Error al parchear messages-send.js:', err.message);
}

// 2. Parchear chats.js:
// Evitar enviar 'from: undefined' en actualizaciones de estado 'composing'/'paused' hacia chats @lid.
const chatsFile = path.resolve('node_modules/@whiskeysockets/baileys/lib/Socket/chats.js');
try {
    if (fs.existsSync(chatsFile)) {
        let content = fs.readFileSync(chatsFile, 'utf8');
        if (content.includes('from: isLid ? me.lid : me.id,')) {
            content = content.replace(
                'from: isLid ? me.lid : me.id,',
                'from: (isLid && me?.lid) ? me.lid : me?.id,'
            );
            fs.writeFileSync(chatsFile, content, 'utf8');
            console.log('✅ [fix-baileys] Parche aplicado a chats.js (chatstate seguro para @lid).');
        } else {
            console.log('ℹ️ [fix-baileys] chats.js ya se encuentra actualizado.');
        }
    }
} catch (err) {
    console.warn('⚠️ [fix-baileys] Error al parchear chats.js:', err.message);
}
