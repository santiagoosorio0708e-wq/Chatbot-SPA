"""Adaptador HTTP: API interna de agenda (FastAPI).

Solo la usa el bot de Node.js dentro del mismo contenedor; escucha en
127.0.0.1, no queda expuesta a internet. Aquí solo se traduce HTTP <-> casos
de uso: validar la entrada, llamar a BookingService y dar formato a la salida.
"""
from __future__ import annotations

from contextlib import asynccontextmanager
from dataclasses import asdict
from datetime import date
from typing import Callable

from fastapi import FastAPI, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from ...application.booking import BookingService, DayAvailability
from ...domain.errors import BookingError
from ...domain.models import Appointment
from ...domain.schedule import fmt

# Código de error del negocio -> código HTTP (el resto es 400).
HTTP_STATUS = {
    "worker_not_found": 404, "not_found": 404, "wrong_worker": 403,
    "already_responded": 409, "too_many": 409, "unavailable": 409,
}


# ---------- formato de salida ----------

def appointment_json(a: Appointment, svc: BookingService) -> dict:
    worker = svc.workers.get(a.worker_id)
    return {
        "id": a.id,
        "worker": a.worker_id,
        "worker_name": worker.name if worker else a.worker_id,
        "date": a.day.isoformat(),
        "start": fmt(a.start_min),
        "end": fmt(a.end_min),
        "client_phone": a.client_phone,
        "client_name": a.client_name,
        "service": a.service,
        "status": a.status,
    }


def slots_json(av: DayAvailability) -> list[str]:
    return [fmt(s) for s in av.starts]


# ---------- formato de entrada ----------

def parse_date(value: str) -> date:
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise BookingError("bad_date", "Fecha inválida, usa AAAA-MM-DD.")


def parse_time(value: str) -> int:
    try:
        hours, minutes = value.split(":")
        h, m = int(hours), int(minutes)
        if not (0 <= h < 24 and 0 <= m < 60):
            raise ValueError
        return h * 60 + m
    except ValueError:
        raise BookingError("bad_time", "Hora inválida, usa HH:MM (24 h).")


class BookingIn(BaseModel):
    worker: str
    date: str
    time: str = Field(description="HH:MM en formato 24 h")
    client_phone: str
    client_name: str = ""
    require_confirmation: bool = False  # True: queda "pending" hasta que la encargada acepte
    service: str = ""  # qué se va a hacer (ej. uñas acrílicas)


class ResponseIn(BaseModel):
    worker: str
    accept: bool


def create_api(build_service: Callable[[], BookingService], timezone: str) -> FastAPI:
    """build_service se llama al arrancar (así importar este módulo no abre la base de datos)."""

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        if getattr(app.state, "booking", None) is None:
            app.state.booking = build_service()
        yield

    app = FastAPI(title="Agenda Spa", lifespan=lifespan)

    def svc(request: Request) -> BookingService:
        return request.app.state.booking

    @app.exception_handler(BookingError)
    async def booking_error_handler(request: Request, exc: BookingError):
        extra = {k: appointment_json(v, svc(request)) if isinstance(v, Appointment) else v
                 for k, v in exc.extra.items()}
        return JSONResponse(status_code=HTTP_STATUS.get(exc.code, 400),
                            content={"error": exc.code, "message": exc.message, **extra})

    @app.get("/health")
    def health():
        return {"ok": True}

    @app.get("/config")
    def get_config(request: Request):
        s = svc(request)
        return {
            "workers": [asdict(w) for w in s.workers.values()],
            "work_blocks": [[b[0], b[1]] for b in s.rules.work_blocks],
            "work_days": sorted(s.rules.work_days),
            "timezone": timezone,
            "max_days_ahead": s.rules.max_days_ahead,
            "today": s.today().isoformat(),
        }

    @app.get("/availability")
    def availability(request: Request, worker: str, date: str):
        av = svc(request).availability(worker, parse_date(date))
        return {"worker": av.worker.id, "date": av.day.isoformat(),
                "duration_min": av.worker.duration_min, "slots": slots_json(av)}

    @app.get("/next-available")
    def next_available(request: Request, worker: str, date: str):
        av = svc(request).next_available(worker, parse_date(date))
        nxt = {"date": av.day.isoformat(), "slots": slots_json(av)} if av else None
        return {"worker": worker, "next": nxt}

    def _book(request: Request, body: BookingIn, dry_run: bool) -> Appointment:
        return svc(request).book(
            body.worker, parse_date(body.date), parse_time(body.time), body.client_phone, body.client_name,
            service=body.service, require_confirmation=body.require_confirmation and not dry_run, dry_run=dry_run,
        )

    @app.post("/appointments", status_code=201)
    def create_appointment(request: Request, body: BookingIn):
        return appointment_json(_book(request, body, dry_run=False), svc(request))

    @app.post("/appointments/check")
    def check_appointment(request: Request, body: BookingIn):
        """Verifica si la cita se puede agendar, sin guardarla (para pedir confirmación)."""
        data = appointment_json(_book(request, body, dry_run=True), svc(request))
        return {"available": True, **{k: v for k, v in data.items() if k not in ("id", "status", "client_phone")}}

    @app.get("/appointments/{appointment_id}")
    def get_appointment(request: Request, appointment_id: int):
        return appointment_json(svc(request).get(appointment_id), svc(request))

    @app.post("/appointments/{appointment_id}/respond")
    def respond_appointment(request: Request, appointment_id: int, body: ResponseIn):
        s = svc(request)
        return appointment_json(s.respond(appointment_id, body.worker, body.accept), s)

    @app.get("/appointments")
    def list_appointments(request: Request, phone: str | None = None, date: str | None = None,
                          worker: str | None = None, status: str | None = None):
        s = svc(request)
        if worker and status == "pending":
            items = s.worker_pending(worker)
        elif phone:
            items = s.client_appointments(phone)
        elif date:
            items = s.day_agenda(parse_date(date))
        else:
            raise BookingError("missing_filter", "Indica phone, date o worker+status=pending.")
        return [appointment_json(a, s) for a in items]

    @app.delete("/appointments/{appointment_id}")
    def cancel_appointment(request: Request, appointment_id: int, phone: str | None = Query(default=None)):
        s = svc(request)
        return appointment_json(s.cancel(appointment_id, phone), s)

    return app
