"""Configuración del negocio: encargadas, duraciones y horario de atención.

Todo lo que puede cambiar con el tiempo se puede sobrescribir con variables
de entorno, sin tocar el código.
"""
from __future__ import annotations

import os

from .domain.models import BusinessRules, Worker


def _env_int(name: str, default: int) -> int:
    value = os.getenv(name)
    return int(value) if value not in (None, "") else default


# Encargadas y cuánto se demora cada una (en minutos).
WORKERS: dict[str, Worker] = {
    "yuri": Worker("yuri", "Yuri", _env_int("DURATION_YURI", 120)),    # 2 horas
    "ivon": Worker("ivon", "Ivon", _env_int("DURATION_IVON", 180)),    # 3 horas
    "maria": Worker("maria", "Maria", _env_int("DURATION_MARIA", 150)),  # 2 h 30 min
}


def _parse_hhmm(value: str) -> int:
    hours, minutes = value.strip().split(":")
    return int(hours) * 60 + int(minutes)


def _parse_blocks(raw: str) -> list[tuple[int, int]]:
    """"07:30-12:00,13:30-18:00" -> [(450, 720), (810, 1080)]"""
    blocks = []
    for part in raw.split(","):
        start, end = part.split("-")
        blocks.append((_parse_hhmm(start), _parse_hhmm(end)))
    return sorted(blocks)


# Jornada: 7:30 am a 12:00 pm y 1:30 pm a 6:00 pm.
WORK_BLOCKS: list[tuple[int, int]] = _parse_blocks(
    os.getenv("WORK_BLOCKS", "07:30-12:00,13:30-18:00")
)

# Días que se trabaja (ISO: 1 = lunes ... 7 = domingo). Por defecto lunes a sábado.
WORK_DAYS: set[int] = {int(d) for d in os.getenv("WORK_DAYS", "1,2,3,4,5,6").split(",") if d}

# Zona horaria del negocio (Render corre en UTC, por eso es obligatoria).
TIMEZONE: str = os.getenv("TZ_NEGOCIO", "America/Bogota")

# Minutos de descanso/limpieza entre una cita y la siguiente (0 = pegadas).
BUFFER_MIN: int = _env_int("BUFFER_MINUTES", 0)

# Cada cuántos minutos se ofrecen horas disponibles en la lista (7:30, 8:00, ...).
SLOT_STEP_MIN: int = _env_int("SLOT_STEP_MINUTES", 30)

# Hasta cuántos días hacia adelante se puede agendar.
MAX_DAYS_AHEAD: int = _env_int("MAX_DAYS_AHEAD", 60)

# Máximo de citas futuras activas por número de WhatsApp (evita abusos).
MAX_ACTIVE_PER_CLIENT: int = _env_int("MAX_ACTIVE_PER_CLIENT", 3)

# Aviso mínimo (minutos) para agendar el mismo día.
MIN_NOTICE_MIN: int = _env_int("MIN_NOTICE_MINUTES", 30)

RULES = BusinessRules(
    work_blocks=WORK_BLOCKS, work_days=WORK_DAYS, buffer_min=BUFFER_MIN,
    slot_step_min=SLOT_STEP_MIN, max_days_ahead=MAX_DAYS_AHEAD,
    max_active_per_client=MAX_ACTIVE_PER_CLIENT, min_notice_min=MIN_NOTICE_MIN,
)

# Base de datos: Postgres en producción (DATABASE_URL), SQLite en local.
DATABASE_URL: str = os.getenv("DATABASE_URL", "sqlite:///./citas.db")
