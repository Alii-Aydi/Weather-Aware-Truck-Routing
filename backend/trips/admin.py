from django.contrib import admin

from .models import Checkpoint, RestStop, RouteOption, Trip


class RouteInline(admin.TabularInline):
    model = RouteOption
    extra = 0
    fields = (
        "label",
        "rank",
        "is_recommended",
        "distance_m",
        "total_time_s",
        "severe_mi",
        "high_mi",
    )
    readonly_fields = fields
    show_change_link = True


@admin.register(Trip)
class TripAdmin(admin.ModelAdmin):
    list_display = ("__str__", "load_lb", "sample_interval_mi", "no_safe_route", "created_at")
    list_filter = ("no_safe_route", "hos_enabled", "sample_interval_mi")
    search_fields = ("origin_label", "destination_label")
    inlines = [RouteInline]


class CheckpointInline(admin.TabularInline):
    model = Checkpoint
    extra = 0
    fields = ("seq", "mile", "eta_utc", "level", "reason")
    readonly_fields = fields


class RestStopInline(admin.TabularInline):
    model = RestStop
    extra = 0


@admin.register(RouteOption)
class RouteOptionAdmin(admin.ModelAdmin):
    list_display = ("__str__", "trip", "strategy", "severe_mi", "high_mi", "avg_risk")
    inlines = [CheckpointInline, RestStopInline]
    exclude = ("polyline", "progress")
