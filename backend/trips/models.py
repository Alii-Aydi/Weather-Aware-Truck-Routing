"""A planned trip is an immutable snapshot: routes, checkpoints and weather as they were computed,
so a shared /trip/<id> link shows exactly what the planner saw."""

import uuid

from django.db import models

from domain.risk import RiskLevel


class Level(models.IntegerChoices):
    LOW = RiskLevel.LOW, "Low"
    MODERATE = RiskLevel.MODERATE, "Moderate"
    HIGH = RiskLevel.HIGH, "High"
    SEVERE = RiskLevel.SEVERE, "Severe"
    NO_TRAVEL = RiskLevel.NO_TRAVEL, "No Travel"


class Trip(models.Model):
    class WindMetric(models.TextChoices):
        SUSTAINED = "sustained", "Sustained wind"
        GUST = "gust", "Gusts"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    created_at = models.DateTimeField(auto_now_add=True)

    origin_label = models.CharField(max_length=200)
    origin_lat = models.FloatField()
    origin_lon = models.FloatField()
    origin_tz = models.CharField(max_length=64)
    destination_label = models.CharField(max_length=200)
    destination_lat = models.FloatField()
    destination_lon = models.FloatField()
    destination_tz = models.CharField(max_length=64)

    departure_utc = models.DateTimeField()
    load_lb = models.PositiveIntegerField()
    sample_interval_mi = models.PositiveSmallIntegerField()
    hos_enabled = models.BooleanField(default=True)
    wind_metric = models.CharField(max_length=10, choices=WindMetric, default=WindMetric.SUSTAINED)

    no_safe_route = models.BooleanField(default=False)
    extra_time_vs_fastest_s = models.FloatField(default=0)
    notes = models.JSONField(default=list, blank=True)
    weather_locations = models.PositiveIntegerField(default=0)  # Open-Meteo quota telemetry

    class Meta:
        ordering = ["-created_at"]

    def __str__(self) -> str:
        return (
            f"{self.origin_label} → {self.destination_label} ({self.departure_utc:%Y-%m-%d %H:%M}Z)"
        )


class RouteOption(models.Model):
    trip = models.ForeignKey(Trip, on_delete=models.CASCADE, related_name="routes")
    index = models.PositiveSmallIntegerField()  # provider order; drives the A/B/C label
    label = models.CharField(max_length=20)
    strategy = models.CharField(max_length=20)
    polyline = models.TextField()  # Google encoded polyline (precision 5), simplified

    distance_m = models.FloatField()
    drive_time_s = models.FloatField()
    total_time_s = models.FloatField()  # driving + HOS stops
    traffic_delay_s = models.FloatField(default=0)
    arrival_utc = models.DateTimeField()

    no_travel_mi = models.FloatField()
    severe_mi = models.FloatField()
    high_mi = models.FloatField()
    unknown_mi = models.FloatField()
    avg_risk = models.FloatField(null=True)
    max_level = models.PositiveSmallIntegerField(choices=Level, null=True)

    rank = models.PositiveSmallIntegerField()
    is_recommended = models.BooleanField(default=False)
    comparison = models.JSONField(default=dict)  # {criterion, text}: why chosen / why not
    progress = models.JSONField(default=list)  # [[elapsed_s, mile], ...] for the truck marker

    class Meta:
        ordering = ["rank"]
        constraints = [
            models.UniqueConstraint(fields=["trip", "index"], name="unique_route_index_per_trip")
        ]

    def __str__(self) -> str:
        return f"{self.label} (rank {self.rank})"


class Checkpoint(models.Model):
    class Kind(models.TextChoices):
        ORIGIN = "origin"
        SAMPLE = "sample"
        DESTINATION = "destination"

    route = models.ForeignKey(RouteOption, on_delete=models.CASCADE, related_name="checkpoints")
    seq = models.PositiveIntegerField()
    kind = models.CharField(max_length=12, choices=Kind)
    mile = models.FloatField()
    owned_mi = models.FloatField()
    lat = models.FloatField()
    lon = models.FloatField()
    eta_utc = models.DateTimeField()
    tz = models.CharField(max_length=64)

    wind_mph = models.FloatField(null=True)
    gust_mph = models.FloatField(null=True)
    rain_in_hr = models.FloatField(null=True)
    snow_in_hr = models.FloatField(null=True)
    level = models.PositiveSmallIntegerField(choices=Level, null=True)  # null = Unknown
    deciding = models.JSONField(default=list)  # factor names that set the level
    reason = models.CharField(max_length=200)

    class Meta:
        ordering = ["seq"]
        constraints = [
            models.UniqueConstraint(fields=["route", "seq"], name="unique_checkpoint_seq_per_route")
        ]

    def __str__(self) -> str:
        return f"#{self.seq} mile {self.mile:.1f}"


class RestStop(models.Model):
    class Kind(models.TextChoices):
        BREAK = "break_30m", "30-min break"
        OFF_DUTY = "off_duty_10h", "10-h off duty"

    route = models.ForeignKey(RouteOption, on_delete=models.CASCADE, related_name="rest_stops")
    kind = models.CharField(max_length=12, choices=Kind)
    mile = models.FloatField()
    lat = models.FloatField()
    lon = models.FloatField()
    start_utc = models.DateTimeField()
    end_utc = models.DateTimeField()

    class Meta:
        ordering = ["start_utc"]

    def __str__(self) -> str:
        return f"{self.get_kind_display()} at mile {self.mile:.1f}"


class HeatmapSnapshot(models.Model):
    """Corridor weather frames, computed on first request and frozen with the trip."""

    trip = models.OneToOneField(
        Trip, on_delete=models.CASCADE, primary_key=True, related_name="heatmap"
    )
    created_at = models.DateTimeField(auto_now_add=True)
    payload = models.JSONField()

    def __str__(self) -> str:
        return f"Heatmap for {self.trip_id}"
