#!/bin/sh
# Arranca el motor de agenda (Python) en segundo plano, solo accesible
# dentro del contenedor, y luego el bot (Node.js) en el puerto público.
set -e

cd /app/scheduler
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --log-level warning &

cd /app/bot
exec node src/index.js
