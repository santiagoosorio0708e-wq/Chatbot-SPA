import threading
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient

from app import config
from app.adapters.http.api import appointment_json, create_api
from app.adapters.persistence.sqlalchemy_repository import SqlAlchemyAppointmentRepository, make_engine
from app.application.booking import BookingService
from app.domain import schedule as eng
from app.domain.errors import BookingError

BLOCKS = [(450, 720), (810, 1080)]  # 7:30-12:00, 13:30-18:00
DAY = date(2026, 12, 4)  # viernes


def hm(s: str) -> int:
    h, m = s.split(":")
    return int(h) * 60 + int(m)


class FixedClock:
    """Jueves 3 de diciembre de 2026, 9:00 am en Bogotá."""
    def now(self):
        return datetime(2026, 12, 3, 9, 0, tzinfo=ZoneInfo(config.TIMEZONE))


@pytest.fixture
def booking(tmp_path):
    repo = SqlAlchemyAppointmentRepository(make_engine(f"sqlite:///{tmp_path / 'test.db'}"))
    return BookingService(repo, FixedClock(), config.WORKERS, config.RULES)


@pytest.fixture
def client(booking):
    with TestClient(create_api(lambda: booking, config.TIMEZONE)) as c:
        yield c


def book(svc, *args, **kw):
    """Agenda y devuelve la cita en el mismo formato JSON que recibe el bot."""
    return appointment_json(svc.book(*args, **kw), svc)


def slots(svc, worker, day):
    return [eng.fmt(s) for s in svc.availability(worker, day).starts]


# ---------- motor puro ----------

def test_cita_no_puede_cruzar_almuerzo_ni_pasarse_de_las_6():
    assert eng.fits_in_blocks(hm("09:30"), 120, BLOCKS)        # 9:30-11:30
    assert not eng.fits_in_blocks(hm("11:00"), 120, BLOCKS)    # terminaría 1:00 pm
    assert eng.fits_in_blocks(hm("15:00"), 180, BLOCKS)        # Ivon 3:00-6:00
    assert not eng.fits_in_blocks(hm("15:30"), 180, BLOCKS)    # terminaría 6:30 pm
    assert not eng.fits_in_blocks(hm("07:00"), 120, BLOCKS)    # antes de abrir


def test_ejemplo_yuri_2pm_y_2_30pm_sugiere_4pm():
    busy = [(hm("14:00"), hm("16:00"))]  # cliente X con Yuri a las 2 pm (2 h)
    assert not eng.is_free(hm("14:30"), 120, busy, BLOCKS)
    tip = eng.suggest(hm("14:30"), 120, busy, BLOCKS)
    assert tip["after"] == hm("16:00")  # cuando Yuri termina
    assert tip["before"] == hm("10:00")  # o en la mañana, 10:00-12:00


def test_sugiere_exactamente_cuando_termina_aunque_no_este_en_la_cuadricula():
    busy = [(hm("13:40"), hm("15:40"))]
    tip = eng.suggest(hm("14:00"), 120, busy, BLOCKS)
    assert tip["after"] == hm("15:40")


def test_duraciones_distintas_por_encargada():
    # Maria 2h30 desde 13:30 -> termina 16:00; la siguiente puede ser 16:00? 16:00+2:30=18:30 no cabe.
    busy = [(hm("13:30"), hm("16:00"))]
    assert eng.free_starts(150, busy, [(810, 1080)]) == []
    # Ivon (3h) en la mañana solo tiene inicios hasta 9:00 (9:00-12:00).
    starts = eng.free_starts(180, [], [(450, 720)])
    assert [eng.fmt(s) for s in starts] == ["07:30", "08:00", "08:30", "09:00"]


def test_buffer_entre_citas():
    busy = [(hm("14:00"), hm("16:00"))]
    assert not eng.is_free(hm("16:00"), 60, busy, BLOCKS, buffer=10)
    assert eng.is_free(hm("16:10"), 60, busy, BLOCKS, buffer=10)


# ---------- servicio con base de datos ----------

def test_agenda_y_rechaza_cruce(booking):
    a = book(booking, "yuri", DAY, hm("14:00"), "573001", "Ana")
    assert (a["start"], a["end"]) == ("14:00", "16:00")
    with pytest.raises(BookingError) as err:
        book(booking, "yuri", DAY, hm("14:30"), "573002", "Bea")
    assert err.value.extra["suggestion_after"] == "16:00"
    # Otra encargada sí puede a las 2:30
    book(booking, "ivon", DAY, hm("14:30"), "573002", "Bea")


def test_concurrencia_solo_una_gana(booking):
    """20 clientas piden a Yuri a la vez entre 2:00 y 2:30 pm: solo una entra."""
    results, errors = [], []
    barrier = threading.Barrier(20)

    def attempt(i):
        barrier.wait()
        try:
            results.append(book(booking, "yuri", DAY, hm("14:00") + (i % 2) * 30, f"57300{i:02d}", f"C{i}"))
        except BookingError as e:
            errors.append(e)

    threads = [threading.Thread(target=attempt, args=(i,)) for i in range(20)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert len(results) == 1
    assert len(errors) == 19
    assert all(e.code == "unavailable" for e in errors)


def test_dia_no_laboral_y_pasado(booking):
    with pytest.raises(BookingError) as err:
        book(booking, "maria", date(2026, 12, 6), hm("08:00"), "1", "X")  # domingo
    assert err.value.code == "closed_day"
    with pytest.raises(BookingError) as err:
        book(booking, "maria", date(2026, 12, 2), hm("08:00"), "1", "X")
    assert err.value.code == "past_date"


def test_hoy_no_permite_horas_pasadas(booking):
    # "ahora" son las 9:00 del 3 de diciembre; con 30 min de aviso el primer turno es 9:30
    assert slots(booking, "yuri", date(2026, 12, 3))[0] == "09:30"


def test_limite_de_citas_por_cliente(booking):
    for t in ("07:30", "09:30"):
        book(booking, "yuri", DAY, hm(t), "573009", "Ana")
    book(booking, "maria", DAY, hm("07:30"), "573009", "Ana")
    with pytest.raises(BookingError) as err:
        book(booking, "ivon", DAY, hm("07:30"), "573009", "Ana")
    assert err.value.code == "too_many"


def test_cita_pendiente_bloquea_y_rechazo_libera(booking):
    a = book(booking, "yuri", DAY, hm("14:00"), "573001", "Ana", require_confirmation=True)
    assert a["status"] == "pending"
    # Mientras Yuri no responde, nadie más puede tomar ese horario
    with pytest.raises(BookingError):
        book(booking, "yuri", DAY, hm("14:30"), "573002", "Bea")
    # Otra encargada no puede responder por Yuri
    with pytest.raises(BookingError) as err:
        booking.respond(a["id"], "ivon", True)
    assert err.value.code == "wrong_worker"
    # Yuri rechaza -> el horario se libera
    assert booking.respond(a["id"], "yuri", False).status == "rejected"
    assert "14:00" in slots(booking, "yuri", DAY)
    # Responder dos veces no cambia nada
    with pytest.raises(BookingError) as err:
        booking.respond(a["id"], "yuri", True)
    assert err.value.code == "already_responded"


def test_aceptar_confirma(booking):
    a = book(booking, "maria", DAY, hm("08:00"), "573001", "Ana", require_confirmation=True)
    assert booking.respond(a["id"], "maria", True).status == "booked"
    assert booking.client_appointments("573001")[0].status == "booked"


def test_verificar_sin_guardar_y_tipo_de_servicio(booking):
    prev = book(booking, "yuri", DAY, hm("14:00"), "573001", "Ana", service="Acrílicas", dry_run=True)
    assert prev["id"] is None and prev["end"] == "16:00" and prev["service"] == "Acrílicas"
    assert booking.day_agenda(DAY) == []  # no se guardó nada
    a = book(booking, "yuri", DAY, hm("14:00"), "573001", "Ana", service="Acrílicas")
    assert a["service"] == "Acrílicas"
    with pytest.raises(BookingError) as e:
        book(booking, "yuri", DAY, hm("14:30"), "573002", "Bea", dry_run=True)
    assert e.value.code == "unavailable"


def test_migracion_agrega_columna_service(tmp_path):
    import sqlalchemy as sa
    url = f"sqlite:///{tmp_path / 'old.db'}"
    old = sa.create_engine(url)
    with old.begin() as c:
        c.execute(sa.text("CREATE TABLE appointments (id INTEGER PRIMARY KEY, worker VARCHAR(20), day VARCHAR(10), "
                          "start_min INTEGER, end_min INTEGER, client_phone VARCHAR(32), client_name VARCHAR(80), "
                          "status VARCHAR(12), created_at DATETIME)"))
    eng2 = make_engine(url)
    assert "service" in {c["name"] for c in sa.inspect(eng2).get_columns("appointments")}


def test_pendientes_por_encargada(booking):
    a = book(booking, "yuri", DAY, hm("08:00"), "573001", "Ana", require_confirmation=True)
    book(booking, "yuri", DAY, hm("14:00"), "573002", "Bea", require_confirmation=True)
    book(booking, "ivon", DAY, hm("08:00"), "573003", "Cata", require_confirmation=True)
    assert [x.client_name for x in booking.worker_pending("Yuri")] == ["Ana", "Bea"]
    booking.respond(a["id"], "yuri", True)
    assert [x.client_name for x in booking.worker_pending("yuri")] == ["Bea"]


# ---------- API HTTP ----------

def test_api_flujo_completo(client):
    r = client.get("/availability", params={"worker": "yuri", "date": DAY.isoformat()})
    assert r.status_code == 200 and "14:00" in r.json()["slots"]

    r = client.post("/appointments", json={"worker": "yuri", "date": DAY.isoformat(), "time": "14:00",
                                           "client_phone": "573001", "client_name": "Ana"})
    assert r.status_code == 201
    appt_id = r.json()["id"]

    r = client.post("/appointments", json={"worker": "yuri", "date": DAY.isoformat(), "time": "14:30",
                                           "client_phone": "573002", "client_name": "Bea"})
    assert r.status_code == 409
    assert r.json()["suggestion_after"] == "16:00"

    assert len(client.get("/appointments", params={"phone": "573001"}).json()) == 1
    assert client.delete(f"/appointments/{appt_id}", params={"phone": "999"}).status_code == 404
    assert client.delete(f"/appointments/{appt_id}", params={"phone": "573001"}).status_code == 200
    assert client.get("/appointments", params={"phone": "573001"}).json() == []

    client.post("/appointments", json={"worker": "ivon", "date": DAY.isoformat(), "time": "08:00",
                                       "client_phone": "573004", "client_name": "Dani", "require_confirmation": True})
    pend = client.get("/appointments", params={"worker": "ivon", "status": "pending"}).json()
    assert [x["client_name"] for x in pend] == ["Dani"]


def test_api_verificar_y_respuesta_repetida(client):
    body = {"worker": "yuri", "date": DAY.isoformat(), "time": "14:00", "client_phone": "573001",
            "client_name": "Ana", "service": "Gel"}
    r = client.post("/appointments/check", json=body)
    assert r.status_code == 200
    assert r.json() == {"available": True, "worker": "yuri", "worker_name": "Yuri", "date": DAY.isoformat(),
                        "start": "14:00", "end": "16:00", "client_name": "Ana", "service": "Gel"}
    appt = client.post("/appointments", json={**body, "require_confirmation": True}).json()
    assert appt["status"] == "pending"
    assert client.post(f"/appointments/{appt['id']}/respond", json={"worker": "yuri", "accept": True}).json()["status"] == "booked"
    r = client.post(f"/appointments/{appt['id']}/respond", json={"worker": "yuri", "accept": False})
    assert r.status_code == 409
    assert r.json()["error"] == "already_responded" and r.json()["appointment"]["status"] == "booked"
    assert client.get("/config").json()["today"] == "2026-12-03"
    assert client.get("/availability", params={"worker": "nadie", "date": DAY.isoformat()}).status_code == 404
