"""Forecasts for many points, deduplicated into cells and cached.

Open-Meteo's free quota is counted per location, so points are snapped to a grid (0.05 deg ~ 5 km,
finer than the underlying models) and each cell is fetched once. Cached series live 45 minutes,
keyed by cell and forecast window; windows are standardised (start = departure hour - 1 h, length
rounded up to whole days) so "depart now" trips in the same hour share entries.
"""

from __future__ import annotations

import logging
import math
from collections.abc import Iterable
from datetime import datetime

from domain.geo import LatLon
from domain.weather_time import HOUR_S, HourlySeries
from integrations import cache
from integrations.open_meteo import ForecastWindow

from . import providers

log = logging.getLogger(__name__)

CHECKPOINT_CELL_DEG = 0.05
CACHE_TTL_S = 45 * 60
HEATMAP_HOURS = 48
MAX_FORECAST_HOURS = 15 * 24  # Open-Meteo serves ~16 days ahead


def snap(point: LatLon, cell_deg: float = CHECKPOINT_CELL_DEG) -> LatLon:
    lat, lon = point
    return (round(round(lat / cell_deg) * cell_deg, 4), round(round(lon / cell_deg) * cell_deg, 4))


def forecast_window(departure_utc: datetime, longest_trip_s: float) -> ForecastWindow:
    """Hourly samples covering the departure, every ETA, and the 0-48 h heatmap slider.

    Starts one hour before the departure hour (accumulations are stamped at the end of their
    hour) and ends at least one hour after the last instant needed.
    """
    start = math.floor(departure_utc.timestamp() / HOUR_S) * HOUR_S - HOUR_S
    needed_h = max(HEATMAP_HOURS, math.ceil(longest_trip_s / HOUR_S)) + 3
    hours = min(24 * math.ceil(needed_h / 24), MAX_FORECAST_HOURS)
    return ForecastWindow(start_utc=start, hours=hours)


def _encode(series: HourlySeries) -> tuple:
    return (
        series.start_utc,
        list(series.wind_mph),
        list(series.gust_mph),
        list(series.rain_in),
        list(series.showers_in),
        list(series.snowfall_in),
    )


def _decode(value: tuple) -> HourlySeries:
    start, wind, gust, rain, showers, snow = value
    return HourlySeries(start, tuple(wind), tuple(gust), tuple(rain), tuple(showers), tuple(snow))


def fetch_cells(
    cells: Iterable[LatLon], window: ForecastWindow
) -> dict[LatLon, HourlySeries | None]:
    """Series per cell (None = unavailable). Cache first, then one batched provider call."""
    unique = list(dict.fromkeys(cells))
    keys = {
        cell: cache.key("wx", window.start_utc, window.hours, f"{cell[0]},{cell[1]}")
        for cell in unique
    }
    cached = cache.get_many(keys.values())

    result: dict[LatLon, HourlySeries | None] = {}
    misses: list[LatLon] = []
    for cell in unique:
        hit = cached.get(keys[cell])
        if hit is None:
            misses.append(cell)
        else:
            result[cell] = _decode(hit)

    fetched = providers.open_meteo().fetch(misses, window) if misses else []
    to_cache = {}
    for cell, series in zip(misses, fetched, strict=True):
        result[cell] = series
        if series is not None:
            to_cache[keys[cell]] = _encode(series)
    cache.set_many(to_cache, CACHE_TTL_S)

    unavailable = sum(1 for cell in misses if result[cell] is None)
    log.info(
        "weather cells=%s cached=%s fetched=%s unavailable=%s",
        len(unique),
        len(unique) - len(misses),
        len(misses),
        unavailable,
    )
    return result
