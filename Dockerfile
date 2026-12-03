# Un solo contenedor con Node.js (bot de WhatsApp) + Python (motor de agenda),
# para que todo quepa en un único servicio gratuito de Render.
FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY scheduler/requirements.txt scheduler/requirements.txt
RUN python3 -m venv /opt/venv \
 && /opt/venv/bin/pip install --no-cache-dir -r scheduler/requirements.txt

COPY bot/package.json bot/package-lock.json bot/
RUN cd bot && npm ci --omit=dev

COPY . .

ENV PATH="/opt/venv/bin:$PATH" \
    NODE_ENV=production \
    PYTHONUNBUFFERED=1

EXPOSE 3000
CMD ["sh", "start.sh"]
