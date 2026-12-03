"""Casos de uso de la agenda: consultar horarios, agendar, confirmar y cancelar.

El punto delicado es la concurrencia: si dos clientas escriben al mismo tiempo
pidiendo a la misma encargada (una a las 2:00 pm y otra a las 2:30 pm), solo
una puede quedarse con el turno. Por eso agendar ocurre dentro de
`repo.exclusive(encargada)`: se vuelven a leer las citas del día, se verifica
que no haya cruce y se guarda, todo sin que otra solicitud se meta en medio.
Así la segunda clienta siempre ve la cita de la primera y recibe una
sugerencia (por ejemplo "a las 4:00 pm, cuando Yuri termina").
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta

from ..domain import schedule
from ..domain.errors import BookingError
from ..domain.models import ACTIVE, BOOKED, CANCELLED, PENDING, REJECTED, Appointment, BusinessRules, Worker
from .ports import AppointmentRepository, Clock


@dataclass
class DayAvailability:
    worker: Worker
    day: date
    starts: list[int]  # minutos desde medianoche


class BookingService:
    def __init__(self, repo: AppointmentRepository, clock: Clock,
                 workers: dict[str, Worker], rules: BusinessRules):
        self.repo = repo
        self.clock = clock
        self.workers = workers
        self.rules = rules

    # ---------- reglas ----------

    def today(self) -> date:
        return self.clock.now().date()

    def worker(self, worker_id: str) -> Worker:
        worker = self.workers.get(worker_id.lower().strip())
        if not worker:
            raise BookingError("worker_not_found", f"No existe la encargada '{worker_id}'.")
        return worker

    def _validate_day(self, day: date) -> None:
        today = self.today()
        if day < today:
            raise BookingError("past_date", "Esa fecha ya pasó.")
        if day > today + timedelta(days=self.rules.max_days_ahead):
            raise BookingError("too_far", f"Solo se puede agendar hasta {self.rules.max_days_ahead} días adelante.")
        if day.isoweekday() not in self.rules.work_days:
            raise BookingError("closed_day", "Ese día no se trabaja.")

    def _not_before(self, day: date) -> int:
        """Para hoy no se puede agendar en el pasado (ni con menos del aviso mínimo)."""
        now = self.clock.now()
        if day == now.date():
            return now.hour * 60 + now.minute + self.rules.min_notice_min
        return 0

    def _free_starts(self, worker: Worker, day: date) -> list[int]:
        r = self.rules
        return schedule.free_starts(worker.duration_min, self.repo.busy(worker.id, day), r.work_blocks,
                                    r.slot_step_min, r.buffer_min, self._not_before(day))

    # ---------- consultas ----------

    def availability(self, worker_id: str, day: date) -> DayAvailability:
        worker = self.worker(worker_id)
        self._validate_day(day)
        return DayAvailability(worker, day, self._free_starts(worker, day))

    def next_available(self, worker_id: str, from_day: date, days: int = 14) -> DayAvailability | None:
        """Primer día (desde from_day, inclusive) con al menos un turno libre."""
        worker = self.worker(worker_id)
        today = self.today()
        last = today + timedelta(days=self.rules.max_days_ahead)
        day = max(from_day, today)
        for _ in range(days):
            if day.isoweekday() in self.rules.work_days and day <= last:
                starts = self._free_starts(worker, day)
                if starts:
                    return DayAvailability(worker, day, starts)
            day += timedelta(days=1)
        return None

    def client_appointments(self, phone: str) -> list[Appointment]:
        return self.repo.active_for_client(phone, self.today())

    def worker_pending(self, worker_id: str) -> list[Appointment]:
        """Citas futuras de una encargada que todavía no ha aceptado ni rechazado."""
        return self.repo.pending_for_worker(self.worker(worker_id).id, self.today())

    def day_agenda(self, day: date) -> list[Appointment]:
        return self.repo.active_on_day(day)

    def get(self, appointment_id: int) -> Appointment:
        appt = self.repo.get(appointment_id)
        if not appt:
            raise BookingError("not_found", "No encontré esa cita.")
        return appt

    # ---------- agendar ----------

    def book(self, worker_id: str, day: date, start: int, phone: str, name: str,
             service: str | None = None, require_confirmation: bool = False,
             dry_run: bool = False) -> Appointment:
        """Agenda la cita. Con dry_run=True solo verifica que se pueda (para pedirle
        confirmación a la clienta) y devuelve la propuesta sin guardarla."""
        worker = self.worker(worker_id)
        self._validate_day(day)
        r = self.rules
        appt = Appointment(
            worker_id=worker.id, day=day, start_min=start, end_min=start + worker.duration_min,
            client_phone=phone.strip(), client_name=(name or "").strip()[:80] or "Cliente",
            service=(service or "").strip()[:80] or None,
        )

        with self.repo.exclusive(worker.id) as session:
            active = session.count_active_for_client(appt.client_phone, self.today())
            if active >= r.max_active_per_client:
                raise BookingError("too_many", f"Ya tienes {active} citas activas. Cancela una para agendar otra.")

            busy = session.busy(worker.id, day)
            not_before = self._not_before(day)
            if not schedule.is_free(start, worker.duration_min, busy, r.work_blocks, r.buffer_min, not_before):
                tip = schedule.suggest(start, worker.duration_min, busy, r.work_blocks,
                                       r.slot_step_min, r.buffer_min, not_before)
                if not schedule.fits_in_blocks(start, worker.duration_min, r.work_blocks):
                    reason = "outside_hours"
                else:
                    reason = "too_soon" if start < not_before else "taken"
                raise BookingError(
                    "unavailable", "Ese horario no está disponible.", reason=reason,
                    suggestion_after=_fmt_or_none(tip["after"]),
                    suggestion_before=_fmt_or_none(tip["before"]),
                )

            if dry_run:
                return appt
            appt.status = PENDING if require_confirmation else BOOKED
            return session.add(appt)

    # ---------- después de agendar ----------

    def respond(self, appointment_id: int, worker_id: str, accept: bool) -> Appointment:
        """La encargada acepta o rechaza una cita pendiente. Solo cuenta la primera
        respuesta: si ya respondió o la clienta canceló, se informa el estado actual."""
        appt = self.get(appointment_id)
        if appt.worker_id != worker_id:
            raise BookingError("wrong_worker", "Esa cita no es tuya.")
        updated = self.repo.change_status(appointment_id, BOOKED if accept else REJECTED, only_from=(PENDING,))
        if not updated:
            raise BookingError("already_responded", "Esa cita ya no está pendiente.",
                               appointment=self.get(appointment_id))
        return updated

    def cancel(self, appointment_id: int, phone: str | None) -> Appointment:
        appt = self.repo.get(appointment_id)
        if not appt or (phone is not None and appt.client_phone != phone):
            raise BookingError("not_found", "No encontré esa cita.")
        updated = self.repo.change_status(appointment_id, CANCELLED, only_from=ACTIVE)
        if not updated:
            raise BookingError("not_found", "No encontré esa cita.")
        return updated


def _fmt_or_none(minutes: int | None) -> str | None:
    return schedule.fmt(minutes) if minutes is not None else None
