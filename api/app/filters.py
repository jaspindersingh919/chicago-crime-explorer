"""Shared query-parameter parsing for every endpoint."""
from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date

from fastapi import HTTPException, Query

MONTH_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")


def parse_month(value: str) -> date:
    if not MONTH_RE.match(value):
        raise HTTPException(422, f"invalid month {value!r}; expected YYYY-MM")
    y, m = map(int, value.split("-"))
    return date(y, m, 1)


def next_month(d: date) -> date:
    return date(d.year + (d.month == 12), d.month % 12 + 1, 1)


def months_between(start: date, end_exclusive: date) -> int:
    return (end_exclusive.year - start.year) * 12 + end_exclusive.month - start.month


@dataclass(frozen=True)
class Filters:
    start: date            # first day of the start month (inclusive)
    end: date              # first day of the month after the end month (exclusive)
    types: list[str] | None
    areas: list[int] | None

    @property
    def params(self) -> dict:
        return {"start": self.start, "end": self.end, "types": self.types, "areas": self.areas}

    @property
    def months(self) -> int:
        return months_between(self.start, self.end)


def filters(
    start: str = Query("2024-01", description="First month, YYYY-MM (inclusive)"),
    end: str = Query("2024-12", description="Last month, YYYY-MM (inclusive)"),
    type: list[str] | None = Query(None, description="Primary crime type(s); omit for all"),
    area: list[int] | None = Query(None, description="Community area id(s) 1-77; omit for all"),
) -> Filters:
    s, e = parse_month(start), next_month(parse_month(end))
    if e <= s:
        raise HTTPException(422, "end must be on or after start")
    if area and any(not 1 <= a <= 77 for a in area):
        raise HTTPException(422, "community area ids run from 1 to 77")
    return Filters(s, e, [t.upper() for t in type] if type else None, area or None)


# Reusable SQL predicates. Passing NULL arrays means "no filter", which keeps
# every query fully parameterised (no string-built SQL, no injection risk).
TYPE_PRED = "(%(types)s::text[] IS NULL OR primary_type = ANY(%(types)s))"
AREA_PRED = "(%(areas)s::int[] IS NULL OR community_area = ANY(%(areas)s))"
