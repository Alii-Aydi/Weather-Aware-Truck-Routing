"""Offline coordinate -> IANA time zone lookup (timezonefinder, no network)."""

import threading
from functools import cache
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from timezonefinder import TimezoneFinder

_lock = threading.Lock()


@cache
def _finder() -> TimezoneFinder:
    return TimezoneFinder()


def timezone_at(lat: float, lon: float) -> str:
    """IANA zone name at a point; "UTC" if the point has no zone (open ocean) or it is unknown."""
    with _lock:  # the finder keeps file handles; serialise lookups (they take microseconds)
        name = _finder().timezone_at(lng=lon, lat=lat)
    if not name:
        return "UTC"
    try:
        ZoneInfo(name)
    except ZoneInfoNotFoundError:
        return "UTC"
    return name
