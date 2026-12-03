// Cliente HTTP del servicio de agenda en Python.

export class SchedulerError extends Error {
  constructor(status, body) {
    super(body?.message || `Error ${status} del servicio de agenda`);
    this.status = status;
    this.body = body || {};
    this.code = this.body.error;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createSchedulerClient(baseUrl) {
  async function request(method, path, { query, body } = {}) {
    const url = new URL(path, baseUrl);
    for (const [k, v] of Object.entries(query || {})) {
      if (v !== undefined && v !== null) url.searchParams.set(k, v);
    }
    // Reintenta si Python aún está arrancando (arranque en frío de Render).
    let lastErr;
    for (let attempt = 0; attempt < 15; attempt++) {
      try {
        const res = await fetch(url, {
          method,
          headers: body ? { 'Content-Type': 'application/json' } : undefined,
          body: body ? JSON.stringify(body) : undefined,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new SchedulerError(res.status, data);
        return data;
      } catch (err) {
        if (err instanceof SchedulerError) throw err;
        lastErr = err;
        await sleep(1000);
      }
    }
    throw lastErr;
  }

  let configCache = null;
  let configAt = 0;

  return {
    async getConfig() {
      if (!configCache || Date.now() - configAt > 5 * 60_000) {
        configCache = await request('GET', '/config');
        configAt = Date.now();
      }
      return configCache;
    },
    availability: (worker, date) => request('GET', '/availability', { query: { worker, date } }),
    nextAvailable: (worker, date) => request('GET', '/next-available', { query: { worker, date } }),
    book: (payload) => request('POST', '/appointments', { body: payload }),
    check: (payload) => request('POST', '/appointments/check', { body: payload }),
    clientAppointments: (phone) => request('GET', '/appointments', { query: { phone } }),
    dayAgenda: (date) => request('GET', '/appointments', { query: { date } }),
    workerPending: (worker) => request('GET', '/appointments', { query: { worker, status: 'pending' } }),
    cancel: (id, phone) => request('DELETE', `/appointments/${id}`, { query: { phone } }),
    respond: (id, worker, accept) => request('POST', `/appointments/${id}/respond`, { body: { worker, accept } }),
  };
}
