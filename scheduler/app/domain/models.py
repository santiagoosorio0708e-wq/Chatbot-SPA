"""Conceptos del negocio: encargadas, citas y reglas de la agenda.

Nada de aquí sabe de bases de datos, HTTP ni variables de entorno.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date

# Estados de una cita:
#   pending   -> agendada, esperando que la encargada la acepte (el horario ya queda bloqueado)
#   booked    -> confirmada
#   rejected  -> la encargada la rechazó (el horario se libera)
#   cancelled -> la clienta la canceló (el horario se libera)
PENDING, BOOKED, REJECTED, CANCELLED = "pending", "booked", "rejected", "cancelled"
ACTIVE = (PENDING, BOOKED)


@dataclass(frozen=True)
class Worker:
    id: str
    name: str
    duration_min: int  # cuánto tarda en atender a una clienta


@dataclass(frozen=True)
class BusinessRules:
    """Horario y límites del spa. Los minutos se cuentan desde la medianoche
    (7:30 am = 450, 2:00 pm = 840)."""
    work_blocks: list[tuple[int, int]]   # [(450, 720), (810, 1080)]
    work_days: set[int]                  # ISO: 1 = lunes ... 7 = domingo
    buffer_min: int = 0                  # descanso entre una cita y la siguiente
    slot_step_min: int = 30              # cada cuánto se ofrecen horas (7:30, 8:00, ...)
    max_days_ahead: int = 60             # hasta cuántos días adelante se agenda
    max_active_per_client: int = 3       # citas futuras activas por número
    min_notice_min: int = 30             # aviso mínimo para agendar hoy


@dataclass
class Appointment:
    worker_id: str
    day: date
    start_min: int
    end_min: int
    client_phone: str
    client_name: str
    service: str | None = None
    status: str | None = None   # None mientras es solo una propuesta (sin guardar)
    id: int | None = None
