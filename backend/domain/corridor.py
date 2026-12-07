"""Heatmap grid over the route corridor, and the compact byte encoding of its frames.

The grid covers every route buffered by ``buffer_m``. Its spacing is the finest step whose cells
*inside* the corridor fit the weather budget (Open-Meteo counts calls per location); cells outside
the corridor are masked and never fetched. Grid lines sit on multiples of the step, so trips that
share a corridor share weather cells (and cache entries).
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass

from .geo import LatLon, bbox, cumulative_distances_m, haversine_m, interpolate_along

M_PER_DEG_LAT = 111_195.0
STEPS_DEG = (0.1, 0.125, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.75)
NO_DATA = 255
MAX_BYTE = 254  # 255 is reserved for "no data"


@dataclass(frozen=True)
class Grid:
    """Cell centres on a regular lat/lon lattice. Rows run north -> south (image order)."""

    west: float
    north: float
    step: float
    nx: int
    ny: int
    mask: tuple[bool, ...]  # row-major, True = inside the corridor

    @property
    def east(self) -> float:
        return self.west + (self.nx - 1) * self.step

    @property
    def south(self) -> float:
        return self.north - (self.ny - 1) * self.step

    @property
    def inside(self) -> list[int]:
        return [i for i, inside in enumerate(self.mask) if inside]

    def center(self, index: int) -> LatLon:
        y, x = divmod(index, self.nx)
        return (round(self.north - y * self.step, 4), round(self.west + x * self.step, 4))


def resample(points: Sequence[LatLon], spacing_m: float) -> list[LatLon]:
    """Points every ``spacing_m`` along a polyline, both ends included."""
    cumulative = cumulative_distances_m(points)
    total = cumulative[-1]
    count = max(1, math.ceil(total / spacing_m))
    return [interpolate_along(points, cumulative, total * k / count) for k in range(count + 1)]


def _lattice(
    samples: Sequence[LatLon],
    buffer_m: float,
    extent: tuple[float, float, float, float],
    step: float,
) -> Grid:
    south, west, north, east = extent
    west0 = math.floor(west / step) * step
    north0 = math.ceil(north / step) * step
    nx = math.ceil((east - west0) / step) + 1
    ny = math.ceil((north0 - south) / step) + 1
    mask = [False] * (nx * ny)
    dlat = buffer_m / M_PER_DEG_LAT

    # Stamp a disc around each sample: only cells near it are distance-tested.
    for lat, lon in samples:
        dlon = dlat / max(math.cos(math.radians(lat)), 0.01)
        y0 = max(0, math.floor((north0 - (lat + dlat)) / step))
        y1 = min(ny - 1, math.ceil((north0 - (lat - dlat)) / step))
        x0 = max(0, math.floor((lon - dlon - west0) / step))
        x1 = min(nx - 1, math.ceil((lon + dlon - west0) / step))
        for y in range(y0, y1 + 1):
            row = y * nx
            cell_lat = north0 - y * step
            for x in range(x0, x1 + 1):
                if not mask[row + x] and (
                    haversine_m((cell_lat, west0 + x * step), (lat, lon)) <= buffer_m
                ):
                    mask[row + x] = True
    return Grid(west=west0, north=north0, step=step, nx=nx, ny=ny, mask=tuple(mask))


def corridor_grid(
    routes: Sequence[Sequence[LatLon]],
    buffer_m: float,
    *,
    max_inside: int = 300,
    steps: Sequence[float] = STEPS_DEG,
) -> Grid:
    """Finest grid whose in-corridor cell count fits ``max_inside`` (coarsest step otherwise)."""
    samples = [p for route in routes for p in resample(route, buffer_m / 6)]
    south, west, north, east = bbox(samples)
    dlat = buffer_m / M_PER_DEG_LAT
    widest = min(max(abs(south), abs(north)) + dlat, 89.0)
    dlon = dlat / math.cos(math.radians(widest))
    extent = (south - dlat, west - dlon, north + dlat, east + dlon)

    grid = None
    for step in steps:
        grid = _lattice(samples, buffer_m, extent, step)
        if sum(grid.mask) <= max_inside:
            break
    assert grid is not None
    return grid


def quantize(value: float | None, scale: float) -> int:
    """Encode a non-negative value as one byte: round(value * scale), clamped; None -> NO_DATA."""
    if value is None:
        return NO_DATA
    return min(MAX_BYTE, max(0, round(value * scale)))
