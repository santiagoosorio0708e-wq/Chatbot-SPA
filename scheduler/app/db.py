"""Acceso a la base de datos (Postgres en producción, SQLite en local)."""
from __future__ import annotations

from sqlalchemy import (Column, DateTime, Integer, MetaData, String, Table,
                        create_engine, func, inspect, text)
from sqlalchemy.engine import Engine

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
    Column("status", String(12), nullable=False, default="booked"),  # booked | cancelled
    Column("created_at", DateTime(timezone=True), server_default=func.now()),
)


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
