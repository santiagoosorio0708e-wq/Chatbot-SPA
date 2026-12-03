"""Lógica pura de agenda (sin base de datos), fácil de probar.

Todos los tiempos se manejan en minutos desde la medianoche:
7:30 am = 450, 2:00 pm = 840, etc.
"""
from __future__ import annotations

Interval = tuple[int, int]


def fmt(minutes: int) -> str:
    """840 -> "14:00"."""
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def fits_in_blocks(start: int, duration: int, blocks: list[Interval]) -> bool:
    """La cita debe empezar y terminar dentro de un mismo bloque de trabajo
    (no puede atravesar la hora de almuerzo ni pasarse de las 6 pm)."""
    end = start + duration
    return any(bs <= start and end <= be for bs, be in blocks)


def overlaps(start: int, end: int, busy: list[Interval], buffer: int = 0) -> bool:
    return any(start < b_end + buffer and b_start < end + buffer for b_start, b_end in busy)


def is_free(start: int, duration: int, busy: list[Interval], blocks: list[Interval],
            buffer: int = 0, not_before: int = 0) -> bool:
    return (
        start >= not_before
        and fits_in_blocks(start, duration, blocks)
        and not overlaps(start, start + duration, busy, buffer)
    )


def _candidates(busy: list[Interval], blocks: list[Interval], step: int, buffer: int) -> list[int]:
    """Posibles horas de inicio: la cuadrícula (7:30, 8:00, ...) más el momento
    exacto en que termina cada cita ya agendada (para no dejar huecos)."""
    points: set[int] = set()
    for bs, be in blocks:
        points.update(range(bs, be, step))
    for _, b_end in busy:
        points.add(b_end + buffer)
    return sorted(points)


def free_starts(duration: int, busy: list[Interval], blocks: list[Interval],
                step: int = 30, buffer: int = 0, not_before: int = 0) -> list[int]:
    """Horas de inicio en las que la encargada puede atender ese día."""
    return [
        s for s in _candidates(busy, blocks, step, buffer)
        if is_free(s, duration, busy, blocks, buffer, not_before)
    ]


def suggest(requested: int, duration: int, busy: list[Interval], blocks: list[Interval],
            step: int = 30, buffer: int = 0, not_before: int = 0) -> dict[str, int | None]:
    """Cuando la hora pedida está ocupada, propone la hora libre más cercana
    después (p. ej. cuando termine la cita anterior) y la más cercana antes."""
    options = free_starts(duration, busy, blocks, step, buffer, not_before)
    after = next((s for s in options if s >= requested), None)
    before = next((s for s in reversed(options) if s < requested), None)
    return {"after": after, "before": before}
