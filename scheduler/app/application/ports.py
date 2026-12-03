"""Puertos: lo que la agenda necesita del mundo exterior, sin decir cómo se hace.

Los adaptadores (carpeta adapters/) los implementan: hoy con SQLAlchemy y
Postgres; en las pruebas, con SQLite y un reloj fijo.
"""
from __future__ import annotations

from contextlib import AbstractContextManager
from datetime import date, datetime
from typing import Protocol

from ..domain.models import Appointment

Interval = tuple[int, int]


class Clock(Protocol):
    def now(self) -> datetime:
        """Hora actual en la zona horaria del negocio."""


class BookingSession(Protocol):
    """Lecturas y escritura dentro de una reserva exclusiva de la encargada."""

    def busy(self, worker_id: str, day: date) -> list[Interval]: ...

    def count_active_for_client(self, phone: str, from_day: date) -> int: ...

    def add(self, appointment: Appointment) -> Appointment: ...


class AppointmentRepository(Protocol):
    def exclusive(self, worker_id: str) -> AbstractContextManager[BookingSession]:
        """Abre una sesión en la que nadie más puede agendar con esa encargada.
        Si dentro ocurre un error, no se guarda nada."""

    def busy(self, worker_id: str, day: date) -> list[Interval]: ...

    def get(self, appointment_id: int) -> Appointment | None: ...

    def change_status(self, appointment_id: int, new_status: str,
                      only_from: tuple[str, ...]) -> Appointment | None:
        """Cambia el estado solo si el actual está en only_from (atómico).
        Devuelve la cita actualizada, o None si no se pudo."""

    def active_for_client(self, phone: str, from_day: date) -> list[Appointment]: ...

    def pending_for_worker(self, worker_id: str, from_day: date) -> list[Appointment]: ...

    def active_on_day(self, day: date) -> list[Appointment]: ...
