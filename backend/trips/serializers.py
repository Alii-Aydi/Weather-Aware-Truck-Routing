"""Request validation and response shapes. Imperial units at this edge, SI inside."""

from __future__ import annotations

from datetime import datetime, timedelta

from django.utils import timezone
from rest_framework import serializers

from domain.geo import haversine_m, m_to_miles
from domain.risk import MAX_LOAD_LB
from integrations.timezones import timezone_at

from .models import Checkpoint, Level, RestStop, RouteOption, Trip
from .services.planner import Endpoint, TripRequest, resolve_departure

INTERVALS_MI = (10, 25, 50)
MIN_TRIP_M = 1_000
DEPARTURE_PAST_LIMIT = timedelta(hours=1)
DEPARTURE_FUTURE_LIMIT = timedelta(days=7)


# --- request ------------------------------------------------------------------------------


class EndpointSerializer(serializers.Serializer):
    label = serializers.CharField(max_length=200)
    lat = serializers.FloatField(min_value=-90, max_value=90)
    lon = serializers.FloatField(min_value=-180, max_value=180)


class TripCreateSerializer(serializers.Serializer):
    origin = EndpointSerializer()
    destination = EndpointSerializer()
    departure = serializers.CharField(
        default="now",
        help_text='"now", or wall-clock time at the origin as YYYY-MM-DDTHH:MM (no offset).',
    )
    load_lb = serializers.IntegerField(min_value=0, max_value=MAX_LOAD_LB)
    interval_mi = serializers.ChoiceField(choices=INTERVALS_MI, default=25)
    hos = serializers.BooleanField(default=True)
    wind_metric = serializers.ChoiceField(choices=Trip.WindMetric.values, default="sustained")

    def validate_departure(self, value: str) -> datetime | None:
        value = value.strip()
        if value.lower() == "now":
            return None
        try:
            return datetime.fromisoformat(value)
        except ValueError as exc:
            raise serializers.ValidationError(
                'Use "now" or a local date and time like 2026-12-07T08:00.'
            ) from exc

    def validate(self, attrs: dict) -> TripRequest:
        origin = Endpoint(**attrs["origin"])
        destination = Endpoint(**attrs["destination"])
        if haversine_m(origin.point, destination.point) < MIN_TRIP_M:
            raise serializers.ValidationError(
                {"destination": "Origin and destination must be different places."}
            )

        now = timezone.now()
        origin_tz = timezone_at(*origin.point)
        departure_utc = resolve_departure(attrs["departure"], origin_tz, now)
        if departure_utc < now - DEPARTURE_PAST_LIMIT:
            raise serializers.ValidationError(
                {"departure": "Departure can be at most 1 hour in the past."}
            )
        if departure_utc > now + DEPARTURE_FUTURE_LIMIT:
            raise serializers.ValidationError(
                {"departure": "Departure must be within the next 7 days (forecast range)."}
            )

        return TripRequest(
            origin=origin,
            destination=destination,
            departure_utc=departure_utc,
            load_lb=attrs["load_lb"],
            interval_mi=int(attrs["interval_mi"]),
            hos=attrs["hos"],
            wind_metric=attrs["wind_metric"],
        )


# --- response -----------------------------------------------------------------------------


def _level_label(level: int | None) -> str:
    return "Unknown" if level is None else Level(level).label


class CheckpointSerializer(serializers.ModelSerializer):
    level_label = serializers.SerializerMethodField()

    class Meta:
        model = Checkpoint
        fields = (
            "seq",
            "kind",
            "mile",
            "owned_mi",
            "lat",
            "lon",
            "eta_utc",
            "tz",
            "wind_mph",
            "gust_mph",
            "rain_in_hr",
            "snow_in_hr",
            "level",
            "level_label",
            "deciding",
            "reason",
        )

    def get_level_label(self, obj: Checkpoint) -> str:
        return _level_label(obj.level)


class RestStopSerializer(serializers.ModelSerializer):
    class Meta:
        model = RestStop
        fields = ("kind", "mile", "lat", "lon", "start_utc", "end_utc")


class RouteSerializer(serializers.ModelSerializer):
    distance_mi = serializers.SerializerMethodField()
    risk = serializers.SerializerMethodField()
    checkpoints = CheckpointSerializer(many=True, read_only=True)
    rest_stops = RestStopSerializer(many=True, read_only=True)

    class Meta:
        model = RouteOption
        fields = (
            "id",
            "index",
            "label",
            "strategy",
            "rank",
            "is_recommended",
            "comparison",
            "polyline",
            "distance_m",
            "distance_mi",
            "drive_time_s",
            "total_time_s",
            "traffic_delay_s",
            "arrival_utc",
            "risk",
            "progress",
            "checkpoints",
            "rest_stops",
        )

    def get_distance_mi(self, obj: RouteOption) -> float:
        return round(m_to_miles(obj.distance_m), 1)

    def get_risk(self, obj: RouteOption) -> dict:
        return {
            "no_travel_mi": round(obj.no_travel_mi, 1),
            "severe_mi": round(obj.severe_mi, 1),
            "high_mi": round(obj.high_mi, 1),
            "unknown_mi": round(obj.unknown_mi, 1),
            "avg_risk": None if obj.avg_risk is None else round(obj.avg_risk, 2),
            "max_level": obj.max_level,
            "max_level_label": _level_label(obj.max_level),
        }


class TripSerializer(serializers.ModelSerializer):
    origin = serializers.SerializerMethodField()
    destination = serializers.SerializerMethodField()
    recommendation = serializers.SerializerMethodField()
    first_no_travel = serializers.SerializerMethodField()
    routes = RouteSerializer(many=True, read_only=True)

    class Meta:
        model = Trip
        fields = (
            "id",
            "created_at",
            "origin",
            "destination",
            "departure_utc",
            "load_lb",
            "sample_interval_mi",
            "hos_enabled",
            "wind_metric",
            "no_safe_route",
            "first_no_travel",
            "recommendation",
            "notes",
            "routes",
        )

    def get_origin(self, obj: Trip) -> dict:
        return {
            "label": obj.origin_label,
            "lat": obj.origin_lat,
            "lon": obj.origin_lon,
            "tz": obj.origin_tz,
        }

    def get_destination(self, obj: Trip) -> dict:
        return {
            "label": obj.destination_label,
            "lat": obj.destination_lat,
            "lon": obj.destination_lon,
            "tz": obj.destination_tz,
        }

    def _recommended(self, obj: Trip) -> RouteOption | None:
        return next((r for r in obj.routes.all() if r.is_recommended), None)

    def get_recommendation(self, obj: Trip) -> dict | None:
        route = self._recommended(obj)
        if route is None:
            return None
        fastest = min(obj.routes.all(), key=lambda r: r.total_time_s)
        return {
            "route_id": route.id,
            "label": route.label,
            "criterion": route.comparison.get("criterion"),
            "text": route.comparison.get("text"),
            "extra_time_vs_fastest_s": round(obj.extra_time_vs_fastest_s),
            "fastest_route_id": fastest.id,
        }

    def get_first_no_travel(self, obj: Trip) -> dict | None:
        """Where the recommended route first hits No Travel (for the "no safe route" banner)."""
        if not obj.no_safe_route:
            return None
        route = self._recommended(obj)
        if route is None:
            return None
        checkpoint = next((c for c in route.checkpoints.all() if c.level == Level.NO_TRAVEL), None)
        if checkpoint is None:
            return None
        return {
            "route_id": route.id,
            "mile": checkpoint.mile,
            "eta_utc": serializers.DateTimeField().to_representation(checkpoint.eta_utc),
            "tz": checkpoint.tz,
            "reason": checkpoint.reason,
        }


class PointQuerySerializer(serializers.Serializer):
    """?lat=&lon= of a point picked on the map. DRF already rejects nan and inf."""

    lat = serializers.FloatField(min_value=-90, max_value=90)
    lon = serializers.FloatField(min_value=-180, max_value=180)


class PlaceSerializer(serializers.Serializer):
    label = serializers.CharField()
    lat = serializers.FloatField()
    lon = serializers.FloatField()
    kind = serializers.CharField()
    tz = serializers.SerializerMethodField(help_text="IANA zone, so the UI can label local times.")

    def get_tz(self, obj) -> str:
        return timezone_at(obj.lat, obj.lon)
