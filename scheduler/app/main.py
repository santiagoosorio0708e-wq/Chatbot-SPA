"""Punto de arranque: conecta los adaptadores con los casos de uso.

    uvicorn app.main:app

Es el único lugar que sabe qué piezas concretas se usan (Postgres/SQLite,
reloj real, FastAPI). El resto del código solo conoce los puertos.
"""
from __future__ import annotations

from . import config
from .adapters.clock import SystemClock
from .adapters.http.api import create_api
from .adapters.persistence.sqlalchemy_repository import SqlAlchemyAppointmentRepository, make_engine
from .application.booking import BookingService


def build_service() -> BookingService:
    repo = SqlAlchemyAppointmentRepository(make_engine(config.DATABASE_URL))
    return BookingService(repo, SystemClock(config.TIMEZONE), config.WORKERS, config.RULES)


app = create_api(build_service, config.TIMEZONE)
