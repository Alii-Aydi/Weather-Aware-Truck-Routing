"""Geometry along a route polyline. Distances in meters, coordinates as (lat, lon) degrees."""

from __future__ import annotations

import math
from bisect import bisect_right
from collections.abc import Sequence
from itertools import pairwise

EARTH_RADIUS_M = 6_371_008.8  # IUGG mean radius
METERS_PER_MILE = 1_609.344
MERCATOR_MAX_LAT = 85.051_128_779_806_59

type LatLon = tuple[float, float]
type BBox = tuple[float, float, float, float]  # (south, west, north, east)


def miles_to_m(miles: float) -> float:
    return miles * METERS_PER_MILE


def m_to_miles(meters: float) -> float:
    return meters / METERS_PER_MILE


def haversine_m(a: LatLon, b: LatLon) -> float:
    lat1, lon1 = map(math.radians, a)
    lat2, lon2 = map(math.radians, b)
    h = (
        math.sin((lat2 - lat1) / 2) ** 2
        + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    )
    return 2 * EARTH_RADIUS_M * math.asin(min(1.0, math.sqrt(h)))


def cumulative_distances_m(points: Sequence[LatLon]) -> list[float]:
    """Running great-circle distance from the first point, one entry per point."""
    out = [0.0]
    for a, b in pairwise(points):
        out.append(out[-1] + haversine_m(a, b))
    return out


def rescale(cumulative: Sequence[float], total_m: float) -> list[float]:
    """Stretch cumulative distances so the last one equals the provider's reported route length.

    Polyline vertices under-measure curved roads slightly; rescaling makes mile markers agree with
    the routing API's distance (and therefore with its travel-time profile).
    """
    measured = cumulative[-1]
    if measured <= 0:
        return [0.0 for _ in cumulative]
    factor = total_m / measured
    return [d * factor for d in cumulative]


def interpolate_along(
    points: Sequence[LatLon], cumulative: Sequence[float], offset_m: float
) -> LatLon:
    """Position at ``offset_m`` along the polyline (clamped to its ends)."""
    if offset_m <= 0:
        return points[0]
    if offset_m >= cumulative[-1]:
        return points[-1]
    i = bisect_right(cumulative, offset_m) - 1
    seg = cumulative[i + 1] - cumulative[i]
    t = 0.0 if seg == 0 else (offset_m - cumulative[i]) / seg
    (lat1, lon1), (lat2, lon2) = points[i], points[i + 1]
    return (lat1 + (lat2 - lat1) * t, lon1 + (lon2 - lon1) * t)


def sample_offsets_m(
    total_m: float, interval_m: float, *, merge_within_m: float = 1.0
) -> list[float]:
    """Checkpoint offsets: the origin, every ``interval_m``, and the destination.

    A regular sample that lands within ``merge_within_m`` of the destination *is* the destination
    (avoids a duplicate checkpoint from float noise when the length is an exact multiple).
    """
    if interval_m <= 0:
        raise ValueError("interval must be positive")
    if total_m <= 0:
        return [0.0]
    offsets = [k * interval_m for k in range(int(total_m // interval_m) + 1)]
    if total_m - offsets[-1] <= merge_within_m and len(offsets) > 1:
        offsets[-1] = total_m
    else:
        offsets.append(total_m)
    return offsets


def owned_lengths_m(offsets: Sequence[float], total_m: float) -> list[float]:
    """Length of road each checkpoint is responsible for.

    A checkpoint owns everything nearer to it than to its neighbours: half the gap on either side,
    and the route ends for the first and last checkpoints. The lengths sum to ``total_m``.
    """
    if len(offsets) == 1:
        return [total_m]
    bounds = [0.0, *((a + b) / 2 for a, b in pairwise(offsets)), total_m]
    return [hi - lo for lo, hi in pairwise(bounds)]


def lat_to_mercator_y(lat: float) -> float:
    """Normalised Web-Mercator Y (unitless, same scale as radians of longitude)."""
    lat = max(-MERCATOR_MAX_LAT, min(MERCATOR_MAX_LAT, lat))
    return math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))


def mercator_y_to_lat(y: float) -> float:
    return math.degrees(2 * math.atan(math.exp(y)) - math.pi / 2)


def _mercator_xy(p: LatLon) -> tuple[float, float]:
    """Web-Mercator meters (x east, y north)."""
    return math.radians(p[1]) * EARTH_RADIUS_M, lat_to_mercator_y(p[0]) * EARTH_RADIUS_M


def _segment_distance(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    dx, dy = bx - ax, by - ay
    length_sq = dx * dx + dy * dy
    if length_sq == 0:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / length_sq))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def simplify(points: Sequence[LatLon], tolerance_m: float) -> list[LatLon]:
    """Douglas-Peucker simplification with a ground-distance tolerance in meters.

    Works in Web-Mercator meters scaled by cos(latitude) at each tested point, which is accurate
    at route scale. Iterative, so long polylines cannot hit the recursion limit.
    """
    n = len(points)
    if n < 3:
        return list(points)
    xy = [_mercator_xy(p) for p in points]
    scale = [math.cos(math.radians(p[0])) for p in points]  # mercator -> ground meters
    keep = [False] * n
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        start, end = stack.pop()
        if end - start < 2:
            continue
        ax, ay = xy[start]
        bx, by = xy[end]
        best_i, best_d = -1, -1.0
        for i in range(start + 1, end):
            d = _segment_distance(*xy[i], ax, ay, bx, by) * scale[i]
            if d > best_d:
                best_i, best_d = i, d
        if best_d > tolerance_m:
            keep[best_i] = True
            stack.append((start, best_i))
            stack.append((best_i, end))
    return [p for p, k in zip(points, keep, strict=True) if k]


def bbox(points: Sequence[LatLon]) -> BBox:
    lats = [p[0] for p in points]
    lons = [p[1] for p in points]
    return (min(lats), min(lons), max(lats), max(lons))


# --- Google encoded polyline (precision 5 = ~1.1 m) ---------------------------------------------


def encode_polyline(points: Sequence[LatLon], precision: int = 5) -> str:
    factor = 10**precision
    out: list[str] = []
    prev_lat = prev_lon = 0
    for lat, lon in points:
        ilat, ilon = round(lat * factor), round(lon * factor)
        for delta in (ilat - prev_lat, ilon - prev_lon):
            value = ~(delta << 1) if delta < 0 else delta << 1
            while value >= 0x20:
                out.append(chr((0x20 | (value & 0x1F)) + 63))
                value >>= 5
            out.append(chr(value + 63))
        prev_lat, prev_lon = ilat, ilon
    return "".join(out)


def decode_polyline(encoded: str, precision: int = 5) -> list[LatLon]:
    factor = 10**precision
    points: list[LatLon] = []
    index = lat = lon = 0
    while index < len(encoded):
        deltas = []
        for _ in range(2):
            shift = result = 0
            while True:
                byte = ord(encoded[index]) - 63
                index += 1
                result |= (byte & 0x1F) << shift
                shift += 5
                if byte < 0x20:
                    break
            deltas.append(~(result >> 1) if result & 1 else result >> 1)
        lat += deltas[0]
        lon += deltas[1]
        points.append((lat / factor, lon / factor))
    return points


def overlap_fraction(
    route: Sequence[LatLon], other: Sequence[LatLon], cell_deg: float = 0.002
) -> float:
    """Share of ``route``'s vertices that lie on ``other`` (within roughly one ``cell_deg``).

    Both polylines are hashed into a lat/lon grid; a vertex counts as shared when its cell or any
    neighbouring cell contains a vertex of ``other``. 0.002 deg is ~200 m: enough to absorb
    carriageway offsets without merging parallel roads. Assumes densely sampled polylines, as
    routing APIs return. Asymmetric on purpose: it answers "how much of *this* route is new road?"
    """
    if not route or not other:
        return 0.0
    occupied = {(round(lat / cell_deg), round(lon / cell_deg)) for lat, lon in other}
    shared = 0
    for lat, lon in route:
        i, j = round(lat / cell_deg), round(lon / cell_deg)
        if any((i + di, j + dj) in occupied for di in (-1, 0, 1) for dj in (-1, 0, 1)):
            shared += 1
    return shared / len(route)


def perpendicular_points(a: LatLon, b: LatLon, fraction: float) -> tuple[LatLon, LatLon]:
    """Two points off the midpoint of a->b, at ``fraction`` of its length to the left and right.

    Used as via points to force genuinely different corridors when the routing engine returns
    too few alternatives. Computed in a local equirectangular frame (fine at route scale).
    """
    mid_lat, mid_lon = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
    k = math.cos(math.radians(mid_lat))
    dx, dy = (b[1] - a[1]) * k, b[0] - a[0]  # east, north in "latitude degrees"
    nx, ny = -dy * fraction, dx * fraction  # left normal, scaled
    left = (mid_lat + ny, mid_lon + nx / k)
    right = (mid_lat - ny, mid_lon - nx / k)
    return left, right
