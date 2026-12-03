"""Errores del negocio. Cada uno lleva un código estable que el bot entiende
(por ejemplo "unavailable" con una hora sugerida)."""
from __future__ import annotations


class BookingError(Exception):
    def __init__(self, code: str, message: str, **extra):
        super().__init__(message)
        self.code = code
        self.message = message
        self.extra = extra
