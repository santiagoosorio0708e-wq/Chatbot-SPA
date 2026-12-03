"""Adaptador de base de datos: guarda las citas con SQLAlchemy
(Postgres en producción, SQLite en local y en las pruebas)."""
from __future__ import annotations

import threading
import zlib
from collections import defaultdict
from contextlib import contextmanager
from datetime import date
from typing import Iterator

from sqlalchemy import (Column, DateTime, Integer, MetaData, String, Table, and_,
                        create_engine, func, inspect, select, text, update)
from sqlalchemy.engine import Connection, Engine

from ...application.ports import Interval
from ...domain.models import ACTIVE, PENDING, Appointment

metadata = MetaData()

appointments = Table(
    "appointments",
    metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("worker", String(20), nullable=False, index=True),
    Column("day", String(10), nullable=False, index=True),  # YYYY-MM-DD
    Column("start_min", Integer, nullable=False),  # minutos desde medianoche
    Column("end_min", Integer, nullable=False),
    Column("client_phone", String(32), nullable=False, index=True),
    Column("client_name", String(80), nullable=False),
    Column("service", String(80), nullable=True),  # qué se va a hacer (ej. uñas acrílicas)
    Column("status", String(12), nullable=False, default="booked"),  # pending | booked | rejected | cancelled
    Column("created_at", DateTime(timezone=True), server_default=func.now()),
)


# ---------- conexión ----------

def normalize_url(url: str) -> str:
    """Neon/Supabase/Render entregan postgres:// o postgresql://; SQLAlchemy
    necesita saber que usamos el driver psycopg 3."""
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://"):]
    if url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://"):]
    return url


def make_engine(url: str) -> Engine:
    url = normalize_url(url)
    if url.startswith("sqlite"):
        engine = create_engine(url, connect_args={"check_same_thread": False})
    else:
        # pool_pre_ping: las bases gratuitas cierran conexiones inactivas.
        engine = create_engine(url, pool_pre_ping=True, pool_size=5, max_overflow=5)
    metadata.create_all(engine)
    _migrate(engine)
    return engine


def _migrate(engine: Engine) -> None:
    """Agrega columnas nuevas a tablas que ya existían (create_all no lo hace)."""
    cols = {c["name"] for c in inspect(engine).get_columns("appointments")}
    if "service" not in cols:
        with engine.begin() as conn:
            conn.execute(text("ALTER TABLE appointments ADD COLUMN service VARCHAR(80)"))


# ---------- consultas compartidas ----------

def _to_model(row) -> Appointment:
    return Appointment(
        id=row.id, worker_id=row.worker, day=date.fromisoformat(row.day),
        start_min=row.start_min, end_min=row.end_min, client_phone=row.client_phone,
        client_name=row.client_name, service=row.service, status=row.status,
    )


def _busy(conn: Connection, worker_id: str, day: date) -> list[Interval]:
    rows = conn.execute(
        select(appointments.c.start_min, appointments.c.end_min).where(and_(
            appointments.c.worker == worker_id,
            appointments.c.day == day.isoformat(),
            appointments.c.status.in_(ACTIVE),
        ))
    ).all()
    return [(r.start_min, r.end_min) for r in rows]


def _get(conn: Connection, appointment_id: int) -> Appointment | None:
    row = conn.execute(select(appointments).where(appointments.c.id == appointment_id)).one_or_none()
    return _to_model(row) if row else None


class _SqlBookingSession:
    """Lo que se puede hacer mientras se tiene la reserva exclusiva de una encargada."""

    def __init__(self, conn: Connection):
        self.conn = conn

    def busy(self, worker_id: str, day: date) -> list[Interval]:
        return _busy(self.conn, worker_id, day)

    def count_active_for_client(self, phone: str, from_day: date) -> int:
        return self.conn.execute(
            select(func.count()).select_from(appointments).where(and_(
                appointments.c.client_phone == phone,
                appointments.c.status.in_(ACTIVE),
                appointments.c.day >= from_day.isoformat(),
            ))
        ).scalar_one()

    def add(self, a: Appointment) -> Appointment:
        new_id = self.conn.execute(
            appointments.insert().values(
                worker=a.worker_id, day=a.day.isoformat(), start_min=a.start_min, end_min=a.end_min,
                client_phone=a.client_phone, client_name=a.client_name, service=a.service, status=a.status,
            )
        ).inserted_primary_key[0]
        return _get(self.conn, new_id)


class SqlAlchemyAppointmentRepository:
    """Implementa el puerto AppointmentRepository.

    `exclusive()` protege el agendamiento en dos niveles:
    1. Un candado por encargada dentro del proceso (hilos de FastAPI).
    2. En Postgres, además un advisory lock de transacción (protege incluso
       si algún día hay más de una instancia del servicio).
    """

    def __init__(self, engine: Engine):
        self.engine = engine
        self._locks: defaultdict[str, threading.Lock] = defaultdict(threading.Lock)
        self._locks_guard = threading.Lock()

    def _lock(self, worker_id: str) -> threading.Lock:
        with self._locks_guard:
            return self._locks[worker_id]

    @contextmanager
    def exclusive(self, worker_id: str) -> Iterator[_SqlBookingSession]:
        with self._lock(worker_id), self.engine.begin() as conn:
            if conn.dialect.name == "postgresql":
                key = zlib.crc32(f"citas:{worker_id}".encode())
                conn.execute(text("SELECT pg_advisory_xact_lock(:k)"), {"k": key})
            yield _SqlBookingSession(conn)

    def busy(self, worker_id: str, day: date) -> list[Interval]:
        with self.engine.connect() as conn:
            return _busy(conn, worker_id, day)

    def get(self, appointment_id: int) -> Appointment | None:
        with self.engine.connect() as conn:
            return _get(conn, appointment_id)

    def change_status(self, appointment_id: int, new_status: str,
                      only_from: tuple[str, ...]) -> Appointment | None:
        with self.engine.begin() as conn:
            changed = conn.execute(
                update(appointments)
                .where(and_(appointments.c.id == appointment_id, appointments.c.status.in_(only_from)))
                .values(status=new_status)
            ).rowcount
            return _get(conn, appointment_id) if changed else None

    def _list(self, *conditions, order_by=(appointments.c.day, appointments.c.start_min)) -> list[Appointment]:
        with self.engine.connect() as conn:
            rows = conn.execute(select(appointments).where(and_(*conditions)).order_by(*order_by)).all()
        return [_to_model(r) for r in rows]

    def active_for_client(self, phone: str, from_day: date) -> list[Appointment]:
        return self._list(appointments.c.client_phone == phone, appointments.c.status.in_(ACTIVE),
                          appointments.c.day >= from_day.isoformat())

    def pending_for_worker(self, worker_id: str, from_day: date) -> list[Appointment]:
        return self._list(appointments.c.worker == worker_id, appointments.c.status == PENDING,
                          appointments.c.day >= from_day.isoformat())

    def active_on_day(self, day: date) -> list[Appointment]:
        return self._list(appointments.c.day == day.isoformat(), appointments.c.status.in_(ACTIVE),
                          order_by=(appointments.c.worker, appointments.c.start_min))
