"""Plan a trip: routes -> checkpoints & ETAs -> weather -> risk -> ranking -> persisted snapshot.

This module owns the order of operations; every rule lives in ``domain`` and every provider
detail in ``integrations``.
"""

from __future__ import annotations

import logging
import string
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from django.conf import settings
from django.db import transaction

from domain import geo
from domain.eta import DriveTimeProfile, Schedule, schedule
from domain.eta import RestStop as HosStop
from domain.recommend import Ranking, RouteScore, rank_routes, risk_totals
from domain.risk import CheckpointRisk, WindMetric, classify_checkpoint
from domain.weather_time import WeatherSample, weather_at
from integrations.timezones import timezone_at
from integrations.tomtom import ProviderRoute, TruckProfile

from ..models import Checkpoint, RestStop, RouteOption, Trip
from . import providers
from .routing import find_routes
from .weather import fetch_cells, forecast_window, snap

log = logging.getLogger(__name__)

DISPLAY_TOLERANCE_M = 25  # Douglas-Peucker tolerance for the stored/display polyline


@dataclass(frozen=True)
class Endpoint:
    label: str
    lat: float
    lon: float

    @property
    def point(self) -> geo.LatLon:
        return (self.lat, self.lon)


@dataclass(frozen=True)
class TripRequest:
    origin: Endpoint
    destination: Endpoint
    departure_utc: datetime
    load_lb: int
    interval_mi: int
    hos: bool
    wind_metric: WindMetric


def resolve_departure(local: datetime | None, tz_name: str, now: datetime) -> datetime:
    """Origin-local wall-clock time -> aware UTC. ``None`` means "depart now".

    The browser's own time zone never matters: 08:00 means 08:00 at the origin. Non-existent
    local times (spring-forward gap) resolve with the pre-transition offset (zoneinfo fold=0).
    """
    if local is None:
        return now.astimezone(UTC).replace(second=0, microsecond=0)
    if local.tzinfo is not None:
        return local.astimezone(UTC)
    return local.replace(tzinfo=ZoneInfo(tz_name)).astimezone(UTC)


@dataclass
class _Checkpoint:
    seq: int
    kind: str
    offset_m: float
    owned_m: float
    point: geo.LatLon
    elapsed_s: float
    tz: str
    sample: WeatherSample | None = None
    risk: CheckpointRisk | None = None


@dataclass
class _Route:
    index: int
    label: str
    provider: ProviderRoute
    plan: Schedule
    checkpoints: list[_Checkpoint]
    stops: list[tuple[HosStop, geo.LatLon]]


def _analyze(index: int, route: ProviderRoute, interval_mi: int, hos: bool) -> _Route:
    """Checkpoints, owned miles and ETAs along one route (no weather yet)."""
    points = route.points
    cumulative = geo.rescale(geo.cumulative_distances_m(points), route.length_m)
    offsets = geo.sample_offsets_m(route.length_m, geo.miles_to_m(interval_mi))
    owned = geo.owned_lengths_m(offsets, route.length_m)

    profile = (
        DriveTimeProfile.from_points(route.guidance, route.length_m, route.travel_time_s)
        if route.guidance
        else DriveTimeProfile.linear(route.length_m, route.travel_time_s)
    )
    plan = schedule(profile, hos=hos)

    checkpoints = []
    last_seq = len(offsets) - 1
    for seq, (offset, owned_m) in enumerate(zip(offsets, owned, strict=True)):
        point = geo.interpolate_along(points, cumulative, offset)
        if seq == 0:
            kind = "origin"
        elif seq == last_seq:
            kind = "destination"
        else:
            kind = "sample"
        checkpoints.append(
            _Checkpoint(
                seq=seq,
                kind=kind,
                offset_m=offset,
                owned_m=owned_m,
                point=point,
                elapsed_s=plan.elapsed_at(offset),
                tz=timezone_at(*point),
            )
        )
    stops = [(s, geo.interpolate_along(points, cumulative, s.offset_m)) for s in plan.stops]
    label = f"Route {string.ascii_uppercase[index]}"
    return _Route(index, label, route, plan, checkpoints, stops)


def _attach_weather(routes: list[_Route], request: TripRequest) -> tuple[int, int]:
    """Fetch one forecast per checkpoint cell and classify every checkpoint."""
    departure = request.departure_utc.timestamp()
    window = forecast_window(request.departure_utc, max(r.plan.total_elapsed_s for r in routes))
    series = fetch_cells(
        (snap(c.point) for r in routes for c in r.checkpoints),
        window,
    )
    unknown = 0
    for route in routes:
        for cp in route.checkpoints:
            cell_series = series.get(snap(cp.point))
            sample = (
                weather_at(cell_series, departure + cp.elapsed_s).rounded()
                if cell_series
                else WeatherSample(None, None, None, None)
            )
            cp.sample = sample
            cp.risk = classify_checkpoint(
                wind_mph=sample.wind_mph,
                gust_mph=sample.gust_mph,
                rain_in_hr=sample.rain_in_hr,
                snow_in_hr=sample.snow_in_hr,
                load_lb=request.load_lb,
                wind_metric=request.wind_metric,
            )
            unknown += cp.risk.level is None
    return len(series), unknown


def _score(route: _Route) -> RouteScore:
    totals = risk_totals(
        [c.risk.level if c.risk else None for c in route.checkpoints],
        [geo.m_to_miles(c.owned_m) for c in route.checkpoints],
    )
    return RouteScore(
        key=str(route.index),
        label=route.label,
        no_travel_mi=totals.no_travel_mi,
        severe_mi=totals.severe_mi,
        high_mi=totals.high_mi,
        avg_risk=totals.avg_risk,
        travel_time_s=route.plan.total_elapsed_s,
        unknown_mi=totals.unknown_mi,
    )


def plan_trip(request: TripRequest) -> Trip:
    truck = TruckProfile(gross_weight_lb=settings.TRUCK_TARE_LB + request.load_lb)
    search = find_routes(
        providers.tomtom(),
        request.origin.point,
        request.destination.point,
        depart_at=request.departure_utc,
        truck=truck,
    )
    routes = [_analyze(i, r, request.interval_mi, request.hos) for i, r in enumerate(search.routes)]
    weather_locations, unknown = _attach_weather(routes, request)

    scores = {s.key: s for s in map(_score, routes)}
    ranking = rank_routes(list(scores.values()))
    rank_of = {s.key: rank for rank, s in enumerate(ranking.ranked, start=1)}

    notes = [search.note] if search.note else []
    total_checkpoints = sum(len(r.checkpoints) for r in routes)
    if unknown:
        notes.append(
            f"Weather unavailable for {unknown} of {total_checkpoints} checkpoints (beyond the "
            "forecast range or provider limits); those miles are shown as Unknown."
        )
    log.info(
        "trip planned routes=%s checkpoints=%s weather_locations=%s unknown=%s",
        len(routes),
        total_checkpoints,
        weather_locations,
        unknown,
    )
    return _persist(request, routes, scores, ranking, rank_of, notes, weather_locations)


@transaction.atomic
def _persist(
    request: TripRequest,
    routes: list[_Route],
    scores: dict[str, RouteScore],
    ranking: Ranking,
    rank_of: dict[str, int],
    notes: list[str],
    weather_locations: int,
) -> Trip:
    dep = request.departure_utc
    trip = Trip.objects.create(
        origin_label=request.origin.label,
        origin_lat=request.origin.lat,
        origin_lon=request.origin.lon,
        origin_tz=timezone_at(*request.origin.point),
        destination_label=request.destination.label,
        destination_lat=request.destination.lat,
        destination_lon=request.destination.lon,
        destination_tz=timezone_at(*request.destination.point),
        departure_utc=dep,
        load_lb=request.load_lb,
        sample_interval_mi=request.interval_mi,
        hos_enabled=request.hos,
        wind_metric=request.wind_metric,
        no_safe_route=ranking.no_safe_route,
        extra_time_vs_fastest_s=ranking.extra_time_vs_fastest_s,
        notes=notes,
        weather_locations=weather_locations,
    )
    checkpoints, stops = [], []
    for route in routes:
        key = str(route.index)
        score = scores[key]
        known_levels = [
            c.risk.level for c in route.checkpoints if c.risk and c.risk.level is not None
        ]
        is_recommended = key == ranking.recommended.key
        # The winner explains why it beat the runner-up; every other route, why it lost.
        comparison = ranking.rationale if is_recommended else ranking.versus[key]
        option = RouteOption.objects.create(
            trip=trip,
            index=route.index,
            label=route.label,
            strategy=route.provider.strategy,
            polyline=geo.encode_polyline(geo.simplify(route.provider.points, DISPLAY_TOLERANCE_M)),
            distance_m=route.provider.length_m,
            drive_time_s=round(route.plan.total_drive_s),
            total_time_s=round(route.plan.total_elapsed_s),
            traffic_delay_s=route.provider.traffic_delay_s,
            arrival_utc=dep + timedelta(seconds=round(route.plan.total_elapsed_s)),
            no_travel_mi=score.no_travel_mi,
            severe_mi=score.severe_mi,
            high_mi=score.high_mi,
            unknown_mi=score.unknown_mi,
            avg_risk=score.avg_risk,
            max_level=max(known_levels) if known_levels else None,
            rank=rank_of[key],
            is_recommended=is_recommended,
            comparison={"criterion": comparison.criterion, "text": comparison.text},
            progress=[[round(t), round(geo.m_to_miles(o), 3)] for t, o in route.plan.knots()],
        )
        for cp in route.checkpoints:
            assert cp.sample is not None
            assert cp.risk is not None
            checkpoints.append(
                Checkpoint(
                    route=option,
                    seq=cp.seq,
                    kind=cp.kind,
                    mile=round(geo.m_to_miles(cp.offset_m), 3),
                    owned_mi=round(geo.m_to_miles(cp.owned_m), 3),
                    lat=round(cp.point[0], 6),
                    lon=round(cp.point[1], 6),
                    eta_utc=dep + timedelta(seconds=round(cp.elapsed_s)),
                    tz=cp.tz,
                    wind_mph=cp.sample.wind_mph,
                    gust_mph=cp.sample.gust_mph,
                    rain_in_hr=cp.sample.rain_in_hr,
                    snow_in_hr=cp.sample.snow_in_hr,
                    level=cp.risk.level,
                    deciding=list(cp.risk.deciding),
                    reason=cp.risk.reason[:200],
                )
            )
        for stop, point in route.stops:
            stops.append(
                RestStop(
                    route=option,
                    kind=stop.kind,
                    mile=round(geo.m_to_miles(stop.offset_m), 3),
                    lat=round(point[0], 6),
                    lon=round(point[1], 6),
                    start_utc=dep + timedelta(seconds=round(stop.start_s)),
                    end_utc=dep + timedelta(seconds=round(stop.end_s)),
                )
            )
    Checkpoint.objects.bulk_create(checkpoints)
    RestStop.objects.bulk_create(stops)
    return trip
