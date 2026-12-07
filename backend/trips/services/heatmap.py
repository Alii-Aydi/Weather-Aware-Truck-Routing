"""Corridor weather heatmap: 49 hourly frames (departure + 0..48 h) as base64 byte grids.

Risk frames use the same domain classifier (load-aware) as the checkpoints, so the thresholds
exist in exactly one place; the frontend only maps bytes to colours.
"""

from __future__ import annotations

import base64
import logging

from django.db import IntegrityError, transaction

from domain.corridor import NO_DATA, corridor_grid, quantize
from domain.geo import decode_polyline, miles_to_m
from domain.risk import RAIN_BANDS_IN_HR, SNOW_BANDS_IN_HR, WIND_BANDS_MPH, classify_checkpoint
from domain.weather_time import HOUR_S, weather_at

from ..models import HeatmapSnapshot, Trip
from .weather import HEATMAP_HOURS, fetch_cells, forecast_window

log = logging.getLogger(__name__)

FRAMES = HEATMAP_HOURS + 1
CORRIDOR_BUFFER_MI = 30
MAX_CELLS = 300
SCALES = {"wind": 1, "rain": 100, "snow": 10}  # byte = round(value * scale)
LAYERS = ("risk", "wind", "rain", "snow")


def build_payload(trip: Trip) -> dict:
    routes = [decode_polyline(r.polyline) for r in trip.routes.all()]
    grid = corridor_grid(routes, miles_to_m(CORRIDOR_BUFFER_MI), max_inside=MAX_CELLS)
    inside = grid.inside
    centers = [grid.center(i) for i in inside]
    series = fetch_cells(centers, forecast_window(trip.departure_utc, 0))

    cells = grid.nx * grid.ny
    layers = {name: bytearray([NO_DATA]) * (FRAMES * cells) for name in LAYERS}
    departure = trip.departure_utc.timestamp()
    for hour in range(FRAMES):
        t = departure + hour * HOUR_S
        base = hour * cells
        for index, center in zip(inside, centers, strict=True):
            cell_series = series.get(center)
            if cell_series is None:
                continue
            sample = weather_at(cell_series, t).rounded()
            risk = classify_checkpoint(
                wind_mph=sample.wind_mph,
                gust_mph=sample.gust_mph,
                rain_in_hr=sample.rain_in_hr,
                snow_in_hr=sample.snow_in_hr,
                load_lb=trip.load_lb,
                wind_metric=trip.wind_metric,
            )
            wind = sample.gust_mph if trip.wind_metric == "gust" else sample.wind_mph
            layers["risk"][base + index] = NO_DATA if risk.level is None else int(risk.level)
            layers["wind"][base + index] = quantize(wind, SCALES["wind"])
            layers["rain"][base + index] = quantize(sample.rain_in_hr, SCALES["rain"])
            layers["snow"][base + index] = quantize(sample.snow_in_hr, SCALES["snow"])

    unavailable = sum(1 for c in centers if series.get(c) is None)
    log.info(
        "heatmap trip=%s step=%s cells=%s unavailable=%s",
        trip.id,
        grid.step,
        len(inside),
        unavailable,
    )
    return {
        "grid": {
            "west": round(grid.west, 6),
            "north": round(grid.north, 6),
            "east": round(grid.east, 6),
            "south": round(grid.south, 6),
            "step": round(grid.step, 6),
            "nx": grid.nx,
            "ny": grid.ny,
            "rows": "north_to_south",
        },
        "start_utc": trip.departure_utc.isoformat().replace("+00:00", "Z"),
        "hours": FRAMES,
        "buffer_mi": CORRIDOR_BUFFER_MI,
        "no_data": NO_DATA,
        "scales": SCALES,
        # Band edges for legend ticks, straight from domain.risk (the UI never hard-codes them).
        "thresholds": {
            "wind": [band.upper for band in WIND_BANDS_MPH],
            "rain": [band.upper for band in RAIN_BANDS_IN_HR],
            "snow": [band.upper for band in SNOW_BANDS_IN_HR],
        },
        "cells": len(inside),
        "unavailable_cells": unavailable,
        "mask": base64.b64encode(bytes(grid.mask)).decode(),
        "layers": {name: base64.b64encode(data).decode() for name, data in layers.items()},
    }


def get_or_build(trip: Trip) -> dict:
    """The heatmap is frozen with the trip on first request (shared links show the same data)."""
    snapshot = HeatmapSnapshot.objects.filter(trip=trip).first()
    if snapshot is not None:
        return snapshot.payload
    payload = build_payload(trip)
    if payload["unavailable_cells"]:
        # Don't freeze a provider outage into the trip: serve it now, retry on the next request.
        return payload
    try:
        with transaction.atomic():
            HeatmapSnapshot.objects.create(trip=trip, payload=payload)
    except IntegrityError:  # a concurrent request stored it first; serve that one
        return HeatmapSnapshot.objects.get(trip=trip).payload
    return payload
