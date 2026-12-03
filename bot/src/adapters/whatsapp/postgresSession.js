// Dónde se guarda la sesión de WhatsApp (las llaves de cifrado del dispositivo vinculado).
//
// En Render el disco se borra en cada reinicio: si la sesión viviera en un archivo,
// habría que volver a escanear el QR después de cada despliegue, y vincular el número
// una y otra vez es justamente una de las señales que WhatsApp mira para bloquear.
// Por eso, con DATABASE_URL la sesión se guarda en Postgres (Supabase).
import { BufferJSON, initAuthCreds, proto, useMultiFileAuthState } from '@whiskeysockets/baileys';
import fs from 'node:fs';
import pg from 'pg';

const LOCK_KEY = 726354; // candado: una sola conexión de WhatsApp a la vez

export function createPool(databaseUrl) {
  if (!databaseUrl) return null;
  // sslmode en la URL hace que pg exija verificar el certificado (Supabase usa uno propio);
  // se quita y se pide cifrado sin verificar la cadena, igual que hace psycopg con sslmode=require.
  const parsed = new URL(databaseUrl.replace(/^postgresql\+psycopg:/, 'postgresql:'));
  for (const k of ['sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'uselibpqcompat']) parsed.searchParams.delete(k);
  const url = parsed.toString();
  const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
  return new pg.Pool({
    connectionString: url,
    ssl: local ? false : { rejectUnauthorized: false },
    max: 3,
  });
}

/**
 * Garantiza que solo UNA instancia del bot esté conectada a WhatsApp.
 * Durante un despliegue Render arranca la versión nueva antes de apagar la vieja;
 * dos conexiones simultáneas con la misma sesión se pisan y se ven sospechosas.
 * La nueva espera hasta que la vieja suelte el candado (al apagarse).
 */
export async function acquireSingleInstanceLock(pool, logger = console) {
  if (!pool) return { release: async () => {} };
  let warned = false;
  for (;;) {
    const client = await pool.connect();
    try {
      const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY]);
      if (rows[0].ok) {
        return {
          release: async () => {
            try { await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]); } catch { /* ya cerrada */ }
            client.release();
          },
        };
      }
    } catch (err) {
      client.release();
      throw err;
    }
    client.release();
    if (!warned) {
      logger.log('[whatsapp] Otra instancia sigue conectada; espero a que se apague…');
      warned = true;
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
}

async function usePostgresAuthState(pool, session) {
  await pool.query(`CREATE TABLE IF NOT EXISTS wa_session (
    session TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
    PRIMARY KEY (session, key))`);

  const read = async (key) => {
    const { rows } = await pool.query('SELECT value FROM wa_session WHERE session=$1 AND key=$2', [session, key]);
    return rows[0] ? JSON.parse(rows[0].value, BufferJSON.reviver) : null;
  };
  const write = (key, value, client = pool) => client.query(
    `INSERT INTO wa_session (session, key, value) VALUES ($1, $2, $3)
     ON CONFLICT (session, key) DO UPDATE SET value = EXCLUDED.value`,
    [session, key, JSON.stringify(value, BufferJSON.replacer)],
  );

  const creds = (await read('creds')) || initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        async get(type, ids) {
          if (!ids.length) return {};
          const keys = ids.map((id) => `${type}-${id}`);
          const { rows } = await pool.query(
            'SELECT key, value FROM wa_session WHERE session=$1 AND key = ANY($2)', [session, keys],
          );
          const found = new Map(rows.map((r) => [r.key, JSON.parse(r.value, BufferJSON.reviver)]));
          const out = {};
          for (const id of ids) {
            let value = found.get(`${type}-${id}`);
            if (value && type === 'app-state-sync-key') value = proto.Message.AppStateSyncKeyData.fromObject(value);
            if (value) out[id] = value;
          }
          return out;
        },
        async set(data) {
          const client = await pool.connect();
          try {
            await client.query('BEGIN');
            for (const type of Object.keys(data)) {
              for (const [id, value] of Object.entries(data[type])) {
                const key = `${type}-${id}`;
                if (value) await write(key, value, client);
                else await client.query('DELETE FROM wa_session WHERE session=$1 AND key=$2', [session, key]);
              }
            }
            await client.query('COMMIT');
          } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
          } finally {
            client.release();
          }
        },
      },
    },
    saveCreds: () => write('creds', creds),
    clear: () => pool.query('DELETE FROM wa_session WHERE session=$1', [session]),
  };
}

/** Sesión en Postgres si hay base de datos; si no, en una carpeta local (desarrollo). */
export async function loadAuthState({ pool, authDir = 'auth_info', session = 'spa' }) {
  if (pool) return usePostgresAuthState(pool, session);
  const { state, saveCreds } = await useMultiFileAuthState(authDir);
  return { state, saveCreds, clear: async () => fs.rmSync(authDir, { recursive: true, force: true }) };
}
