"""API interna de agenda (FastAPI). Solo la usa el bot de Node.js dentro del
mismo contenedor; escucha en 127.0.0.1, no queda expuesta a internet."""
from __future__ import annotations

from contextlib import asynccontextmanager
from datetime import date

from fastapi import FastAPI, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from . import config, service
from .db import make_engine


@asynccontextmanager
async def lifespan(app: FastAPI):
    if getattr(app.state, "db", None) is None:
        app.state.db = make_engine(config.DATABASE_URL)
    yield


app = FastAPI(title="Agenda Spa", lifespan=lifespan)


@app.exception_handler(service.BookingError)
async def booking_error_handler(_: Request, exc: service.BookingError):
    return JSONResponse(status_code=exc.status, content={"error": exc.code, "message": exc.message, **exc.extra})


def _parse_date(value: str) -> date:
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise service.BookingError("bad_date", "Fecha inválida, usa AAAA-MM-DD.")


def _parse_time(value: str) -> int:
    try:
        hours, minutes = value.split(":")
        h, m = int(hours), int(minutes)
        if not (0 <= h < 24 and 0 <= m < 60):
            raise ValueError
        return h * 60 + m
    except ValueError:
        raise service.BookingError("bad_time", "Hora inválida, usa HH:MM (24 h).")


@app.get("/health")
def health():
    return {"ok": True}


@app.get("/config")
def get_config():
    return {
        "workers": [w.__dict__ for w in config.WORKERS.values()],
        "work_blocks": [[b[0], b[1]] for b in config.WORK_BLOCKS],
        "work_days": sorted(config.WORK_DAYS),
        "timezone": config.TIMEZONE,
        "max_days_ahead": config.MAX_DAYS_AHEAD,
        "today": service.now_local().date().isoformat(),
    }


@app.get("/availability")
def availability(request: Request, worker: str, date: str):
    return service.availability(request.app.state.db, worker, _parse_date(date))


@app.get("/next-available")
def next_available(request: Request, worker: str, date: str):
    result = service.next_available(request.app.state.db, worker, _parse_date(date))
    return {"worker": worker, "next": result}


class BookingIn(BaseModel):
    worker: str
    date: str
    time: str = Field(description="HH:MM en formato 24 h")
    client_phone: str
    client_name: str = ""
    require_confirmation: bool = False  # True: queda "pending" hasta que la encargada acepte
    service: str = ""  # qué se va a hacer (ej. uñas acrílicas)


@app.post("/appointments", status_code=201)
def create_appointment(request: Request, body: BookingIn):
    return service.book(
        request.app.state.db, body.worker, _parse_date(body.date), _parse_time(body.time),
        body.client_phone, body.client_name, body.require_confirmation, body.service,
    )


@app.post("/appointments/check")
def check_appointment(request: Request, body: BookingIn):
    """Verifica si la cita se puede agendar, sin guardarla (para pedir confirmación)."""
    return service.book(
        request.app.state.db, body.worker, _parse_date(body.date), _parse_time(body.time),
        body.client_phone, body.client_name, service=body.service, dry_run=True,
    )


class ResponseIn(BaseModel):
    worker: str
    accept: bool


@app.get("/appointments/{appointment_id}")
def get_appointment(request: Request, appointment_id: int):
    return service.get_appointment(request.app.state.db, appointment_id)


@app.post("/appointments/{appointment_id}/respond")
def respond_appointment(request: Request, appointment_id: int, body: ResponseIn):
    return service.respond(request.app.state.db, appointment_id, body.worker, body.accept)


@app.get("/appointments")
def list_appointments(request: Request, phone: str | None = None, date: str | None = None,
                      worker: str | None = None, status: str | None = None):
    if worker and status == "pending":
        return service.worker_pending(request.app.state.db, worker)
    if phone:
        return service.client_appointments(request.app.state.db, phone)
    if date:
        return service.day_agenda(request.app.state.db, _parse_date(date))
    raise service.BookingError("missing_filter", "Indica phone, date o worker+status=pending.")


@app.delete("/appointments/{appointment_id}")
def cancel_appointment(request: Request, appointment_id: int, phone: str | None = Query(default=None)):
    return service.cancel(request.app.state.db, appointment_id, phone)
