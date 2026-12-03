"""Reglas de negocio: disponibilidad, agendamiento atómico y cancelación.

El punto delicado es la concurrencia: si dos clientas escriben al mismo tiempo
pidiendo a la misma encargada (una a las 2:00 pm y otra a las 2:30 pm), solo
una puede quedarse con el turno. Para eso cada agendamiento:

1. Toma un candado (lock) exclusivo de esa encargada dentro del proceso.
2. En Postgres, además toma un advisory lock de transacción (protege incluso
   si algún día hay más de una instancia del servicio).
3. Vuelve a leer las citas de ese día y verifica que no haya cruce.
4. Inserta la cita y libera el candado.

Así la segunda clienta siempre ve la cita de la primera y recibe una
sugerencia (por ejemplo "a las 4:00 pm, cuando Yuri termina").
"""
from __future__ import annotations

import os
import threading
import zlib
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import and_, select, text, update
from sqlalchemy.engine import Connection, Engine

from . import config, engine as eng
from .db import appointments

MIN_NOTICE_MIN = int(os.getenv("MIN_NOTICE_MINUTES", "30"))

# Estados de una cita:
#   pending   -> agendada, esperando que la encargada la acepte (el horario ya queda bloqueado)
#   booked    -> confirmada
#   rejected  -> la encargada la rechazó (el horario se libera)
#   cancelled -> la clienta la canceló (el horario se libera)
ACTIVE = ("pending", "booked")

_locks: dict[str, threading.Lock] = {w: threading.Lock() for w in config.WORKERS}


class BookingError(Exception):
    def __init__(self, code: str, message: str, status: int = 400, **extra):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status
        self.extra = extra


def now_local() -> datetime:
    """Hora actual del negocio. Las pruebas la reemplazan."""
    return datetime.now(ZoneInfo(config.TIMEZONE))


def get_worker(worker_id: str) -> config.Worker:
    worker = config.WORKERS.get(worker_id.lower().strip())
    if not worker:
        raise BookingError("worker_not_found", f"No existe la encargada '{worker_id}'.", 404)
    return worker


def _not_before(day: date) -> int:
    """Para hoy no se puede agendar en el pasado (ni con menos de 30 min de aviso)."""
    now = now_local()
    if day == now.date():
        return now.hour * 60 + now.minute + MIN_NOTICE_MIN
    return 0


def validate_day(day: date) -> None:
    today = now_local().date()
    if day < today:
        raise BookingError("past_date", "Esa fecha ya pasó.")
    if day > today + timedelta(days=config.MAX_DAYS_AHEAD):
        raise BookingError("too_far", f"Solo se puede agendar hasta {config.MAX_DAYS_AHEAD} días adelante.")
    if day.isoweekday() not in config.WORK_DAYS:
        raise BookingError("closed_day", "Ese día no se trabaja.")


def _busy(conn: Connection, worker_id: str, day: date) -> list[eng.Interval]:
    rows = conn.execute(
        select(appointments.c.start_min, appointments.c.end_min).where(
            and_(
                appointments.c.worker == worker_id,
                appointments.c.day == day.isoformat(),
                appointments.c.status.in_(ACTIVE),
            )
        )
    ).all()
    return [(r.start_min, r.end_min) for r in rows]


def _free_for_day(conn: Connection, worker: config.Worker, day: date) -> list[int]:
    return eng.free_starts(
        worker.duration_min, _busy(conn, worker.id, day), config.WORK_BLOCKS,
        config.SLOT_STEP_MIN, config.BUFFER_MIN, _not_before(day),
    )


def availability(db: Engine, worker_id: str, day: date) -> dict:
    worker = get_worker(worker_id)
    validate_day(day)
    with db.connect() as conn:
        slots = _free_for_day(conn, worker, day)
    return {
        "worker": worker.id,
        "date": day.isoformat(),
        "duration_min": worker.duration_min,
        "slots": [eng.fmt(s) for s in slots],
    }


def next_available(db: Engine, worker_id: str, from_day: date, days: int = 14) -> dict | None:
    """Primer día (desde from_day, inclusive) con al menos un turno libre."""
    worker = get_worker(worker_id)
    today = now_local().date()
    day = max(from_day, today)
    with db.connect() as conn:
        for _ in range(days):
            if day.isoweekday() in config.WORK_DAYS and day <= today + timedelta(days=config.MAX_DAYS_AHEAD):
                slots = _free_for_day(conn, worker, day)
                if slots:
                    return {"date": day.isoformat(), "slots": [eng.fmt(s) for s in slots]}
            day += timedelta(days=1)
    return None


def _lock_key(worker_id: str) -> int:
    return zlib.crc32(f"citas:{worker_id}".encode())


def _row_to_dict(row) -> dict:
    worker = config.WORKERS.get(row.worker)
    return {
        "id": row.id,
        "worker": row.worker,
        "worker_name": worker.name if worker else row.worker,
        "date": row.day,
        "start": eng.fmt(row.start_min),
        "end": eng.fmt(row.end_min),
        "client_phone": row.client_phone,
        "client_name": row.client_name,
        "service": row.service,
        "status": row.status,
    }


def book(db: Engine, worker_id: str, day: date, start: int, phone: str, name: str,
         require_confirmation: bool = False, service: str | None = None,
         dry_run: bool = False) -> dict:
    """Agenda la cita. Con dry_run=True solo verifica que se pueda (para pedirle
    confirmación a la clienta) y no guarda nada."""
    worker = get_worker(worker_id)
    validate_day(day)
    name = (name or "").strip()[:80] or "Cliente"
    service = (service or "").strip()[:80] or None
    phone = phone.strip()

    with _locks[worker.id]:
        with db.begin() as conn:
            if conn.dialect.name == "postgresql":
                conn.execute(text("SELECT pg_advisory_xact_lock(:k)"), {"k": _lock_key(worker.id)})

            active = conn.execute(
                select(appointments.c.id).where(
                    and_(
                        appointments.c.client_phone == phone,
                        appointments.c.status.in_(ACTIVE),
                        appointments.c.day >= now_local().date().isoformat(),
                    )
                )
            ).all()
            if len(active) >= config.MAX_ACTIVE_PER_CLIENT:
                raise BookingError(
                    "too_many", f"Ya tienes {len(active)} citas activas. Cancela una para agendar otra.", 409,
                )

            busy = _busy(conn, worker.id, day)
            not_before = _not_before(day)
            if not eng.is_free(start, worker.duration_min, busy, config.WORK_BLOCKS,
                               config.BUFFER_MIN, not_before):
                tip = eng.suggest(start, worker.duration_min, busy, config.WORK_BLOCKS,
                                  config.SLOT_STEP_MIN, config.BUFFER_MIN, not_before)
                reason = "outside_hours" if not eng.fits_in_blocks(start, worker.duration_min, config.WORK_BLOCKS) \
                    else ("too_soon" if start < not_before else "taken")
                raise BookingError(
                    "unavailable", "Ese horario no está disponible.", 409,
                    reason=reason,
                    suggestion_after=eng.fmt(tip["after"]) if tip["after"] is not None else None,
                    suggestion_before=eng.fmt(tip["before"]) if tip["before"] is not None else None,
                )

            if dry_run:
                return {
                    "available": True, "worker": worker.id, "worker_name": worker.name,
                    "date": day.isoformat(), "start": eng.fmt(start),
                    "end": eng.fmt(start + worker.duration_min),
                    "client_name": name, "service": service,
                }

            new_id = conn.execute(
                appointments.insert().values(
                    worker=worker.id, day=day.isoformat(), start_min=start,
                    end_min=start + worker.duration_min, client_phone=phone,
                    client_name=name, service=service,
                    status="pending" if require_confirmation else "booked",
                )
            ).inserted_primary_key[0]
            row = conn.execute(select(appointments).where(appointments.c.id == new_id)).one()
            return _row_to_dict(row)


def client_appointments(db: Engine, phone: str) -> list[dict]:
    with db.connect() as conn:
        rows = conn.execute(
            select(appointments).where(
                and_(
                    appointments.c.client_phone == phone,
                    appointments.c.status.in_(ACTIVE),
                    appointments.c.day >= now_local().date().isoformat(),
                )
            ).order_by(appointments.c.day, appointments.c.start_min)
        ).all()
    return [_row_to_dict(r) for r in rows]


def worker_pending(db: Engine, worker_id: str) -> list[dict]:
    """Citas futuras de una encargada que todavía no ha aceptado ni rechazado."""
    worker = get_worker(worker_id)
    with db.connect() as conn:
        rows = conn.execute(
            select(appointments).where(
                and_(
                    appointments.c.worker == worker.id,
                    appointments.c.status == "pending",
                    appointments.c.day >= now_local().date().isoformat(),
                )
            ).order_by(appointments.c.day, appointments.c.start_min)
        ).all()
    return [_row_to_dict(r) for r in rows]


def cancel(db: Engine, appointment_id: int, phone: str | None) -> dict:
    with db.begin() as conn:
        row = conn.execute(select(appointments).where(appointments.c.id == appointment_id)).one_or_none()
        if not row or row.status not in ACTIVE or (phone is not None and row.client_phone != phone):
            raise BookingError("not_found", "No encontré esa cita.", 404)
        conn.execute(update(appointments).where(appointments.c.id == appointment_id).values(status="cancelled"))
        row = conn.execute(select(appointments).where(appointments.c.id == appointment_id)).one()
    return _row_to_dict(row)


def respond(db: Engine, appointment_id: int, worker_id: str, accept: bool) -> dict:
    """La encargada acepta o rechaza una cita pendiente. Solo cuenta la primera
    respuesta: si ya respondió o la clienta canceló, devuelve el estado actual."""
    with db.begin() as conn:
        row = conn.execute(select(appointments).where(appointments.c.id == appointment_id)).one_or_none()
        if not row:
            raise BookingError("not_found", "No encontré esa cita.", 404)
        if row.worker != worker_id:
            raise BookingError("wrong_worker", "Esa cita no es tuya.", 403)
        if row.status != "pending":
            raise BookingError("already_responded", "Esa cita ya no está pendiente.", 409,
                               appointment=_row_to_dict(row))
        conn.execute(
            update(appointments)
            .where(and_(appointments.c.id == appointment_id, appointments.c.status == "pending"))
            .values(status="booked" if accept else "rejected")
        )
        row = conn.execute(select(appointments).where(appointments.c.id == appointment_id)).one()
    return _row_to_dict(row)


def get_appointment(db: Engine, appointment_id: int) -> dict:
    with db.connect() as conn:
        row = conn.execute(select(appointments).where(appointments.c.id == appointment_id)).one_or_none()
    if not row:
        raise BookingError("not_found", "No encontré esa cita.", 404)
    return _row_to_dict(row)


def day_agenda(db: Engine, day: date) -> list[dict]:
    with db.connect() as conn:
        rows = conn.execute(
            select(appointments).where(
                and_(appointments.c.day == day.isoformat(), appointments.c.status.in_(ACTIVE))
            ).order_by(appointments.c.worker, appointments.c.start_min)
        ).all()
    return [_row_to_dict(r) for r in rows]
