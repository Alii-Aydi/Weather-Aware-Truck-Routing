"""Find up to three genuinely different truck routes.

TomTom often returns fewer than ``maxAlternatives`` (Dallas -> Denver: 2 of 3). Strategy:
1. In parallel: ``fastest`` with 2 alternatives (the reference), plus ``shortest`` and ``eco``.
2. If still short: via-point detours off the corridor midpoint, one on each side.
Candidates are accepted greedily, least-overlapping first. A candidate is a duplicate when >= 90%
of its road is shared with an accepted route, and is rejected when it takes more than 1.6x the
fastest route's time (a detour nobody would drive). ``minDeviation*`` can't be relaxed instead:
TomTom only honours it when reconstructing a route from supporting points.
"""

from __future__ import annotations

import logging
from collections.abc import Callable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime

from domain.geo import LatLon, haversine_m, overlap_fraction, perpendicular_points
from integrations.errors import NoRouteError, ProviderError
from integrations.tomtom import ProviderRoute, TomTomClient, TruckProfile

log = logging.getLogger(__name__)

MAX_ROUTES = 3
DUPLICATE_OVERLAP = 0.90
MAX_TIME_RATIO = 1.6
VIA_OFFSET_FRACTION = 0.2
MIN_VIA_DISTANCE_M = 40_000  # detours make no sense for short hops
OVERLAP_PROBE_STRIDE = 4  # probe every 4th vertex of the candidate (~0.5 km apart)


@dataclass(frozen=True)
class RouteSearch:
    routes: tuple[ProviderRoute, ...]
    note: str | None  # shown to the user when fewer than three routes exist


def _max_overlap(candidate: ProviderRoute, accepted: Sequence[ProviderRoute]) -> float:
    probe = candidate.points[::OVERLAP_PROBE_STRIDE]
    return max((overlap_fraction(probe, a.points) for a in accepted), default=0.0)


def select_distinct(
    accepted: list[ProviderRoute], candidates: Sequence[ProviderRoute], fastest_s: float
) -> list[ProviderRoute]:
    """Greedily add the least-overlapping acceptable candidates until there are three."""
    pool = [c for c in candidates if c.travel_time_s <= MAX_TIME_RATIO * fastest_s]
    accepted = list(accepted)
    while pool and len(accepted) < MAX_ROUTES:
        # Ties on overlap go to the earlier candidate (provider order).
        overlap, best = min((_max_overlap(c, accepted), i) for i, c in enumerate(pool))
        if overlap >= DUPLICATE_OVERLAP:
            break
        accepted.append(pool.pop(best))
    return accepted


def _attempt(call: Callable[[], list[ProviderRoute]]) -> list[ProviderRoute]:
    """Fallback requests are best-effort: their failure must not fail the trip."""
    try:
        return call()
    except (NoRouteError, ProviderError) as exc:
        log.info("fallback route request failed: %s", type(exc).__name__)
        return []


def find_routes(
    client: TomTomClient,
    origin: LatLon,
    destination: LatLon,
    *,
    depart_at: datetime,
    truck: TruckProfile,
) -> RouteSearch:
    def request(locations: list[LatLon], **kwargs) -> Callable[[], list[ProviderRoute]]:
        return lambda: client.calculate_route(locations, depart_at=depart_at, truck=truck, **kwargs)

    endpoints = [origin, destination]
    with ThreadPoolExecutor(max_workers=3) as pool:
        primary = pool.submit(request(endpoints, max_alternatives=MAX_ROUTES - 1))
        variants = [
            pool.submit(_attempt, request(endpoints, route_type=route_type))
            for route_type in ("shortest", "eco")
        ]
        reference = primary.result()  # NoRouteError / ProviderError propagate
        variant_routes = [route for f in variants for route in f.result()]

    fastest_s = min(r.travel_time_s for r in reference)
    accepted = select_distinct(reference[:1], reference[1:], fastest_s)
    accepted = select_distinct(accepted, variant_routes, fastest_s)

    if len(accepted) < MAX_ROUTES and haversine_m(origin, destination) >= MIN_VIA_DISTANCE_M:
        vias = perpendicular_points(origin, destination, VIA_OFFSET_FRACTION)
        with ThreadPoolExecutor(max_workers=2) as pool:
            detours = pool.map(
                lambda via: _attempt(request([origin, via, destination], strategy="via")), vias
            )
            via_routes = [route for routes in detours for route in routes]
        accepted = select_distinct(accepted, via_routes, fastest_s)

    note = None
    if len(accepted) < MAX_ROUTES:
        count = (
            "Only one truck route"
            if len(accepted) == 1
            else f"Only {len(accepted)} distinct truck routes"
        )
        note = (
            f"{count} found between these points; other options overlapped too much "
            "or were far longer."
        )
    return RouteSearch(routes=tuple(accepted), note=note)
