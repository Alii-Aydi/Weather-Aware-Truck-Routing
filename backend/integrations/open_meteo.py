"""Open-Meteo hourly forecast client (no key).

Free limits are counted per *location*: 600/min, 5,000/h, 10,000/day. Locations are batched
(<= 100 per request, <= 3 requests in flight). Weather never fails a trip: on errors the affected
locations come back as None (Unknown) and the caller says so.
Docs: https://open-meteo.com/en/docs
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import httpx

from domain.geo import LatLon
from domain.weather_time import HOUR_S, HourlySeries

log = logging.getLogger(__name__)

BASE_URL = "https://api.open-meteo.com/v1/forecast"
HOURLY_VARIABLES = ("wind_speed_10m", "wind_gusts_10m", "rain", "showers", "snowfall")

# Requested units are mph / inch, but every response is converted from its declared units.
SPEED_TO_MPH = {"mp/h": 1.0, "mph": 1.0, "km/h": 1 / 1.609_344, "m/s": 2.236_936_3, "kn": 1.150_779}
DEPTH_TO_INCH = {"inch": 1.0, "in": 1.0, "mm": 1 / 25.4, "cm": 1 / 2.54}
UNIT_TABLE = {
    "wind_speed_10m": SPEED_TO_MPH,
    "wind_gusts_10m": SPEED_TO_MPH,
    "rain": DEPTH_TO_INCH,
    "showers": DEPTH_TO_INCH,
    "snowfall": DEPTH_TO_INCH,
}


@dataclass(frozen=True)
class ForecastWindow:
    start_utc: int  # epoch seconds, aligned to the hour
    hours: int  # number of hourly samples

    @property
    def end_utc(self) -> int:
        return self.start_utc + (self.hours - 1) * HOUR_S


class OpenMeteoClient:
    def __init__(
        self,
        http: httpx.Client,
        *,
        base_url: str = BASE_URL,
        batch_size: int = 100,
        max_in_flight: int = 3,
        retry_after_s: float = 1.5,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._http = http
        self._url = base_url
        self._batch = batch_size
        self._in_flight = max_in_flight
        self._retry_after = retry_after_s
        self._sleep = sleep

    def fetch(
        self, locations: Sequence[LatLon], window: ForecastWindow
    ) -> list[HourlySeries | None]:
        """One series per location, in order; None where the forecast is unavailable."""
        if not locations:
            return []
        batches = [locations[i : i + self._batch] for i in range(0, len(locations), self._batch)]
        with ThreadPoolExecutor(max_workers=min(self._in_flight, len(batches))) as pool:
            results = pool.map(lambda batch: self._fetch_batch(batch, window), batches)
            return [series for batch in results for series in batch]

    def _fetch_batch(
        self, batch: Sequence[LatLon], window: ForecastWindow
    ) -> list[HourlySeries | None]:
        params = {
            "latitude": ",".join(f"{lat:.4f}" for lat, _ in batch),
            "longitude": ",".join(f"{lon:.4f}" for _, lon in batch),
            "hourly": ",".join(HOURLY_VARIABLES),
            "wind_speed_unit": "mph",
            "precipitation_unit": "inch",
            "timezone": "GMT",
            "timeformat": "unixtime",
            "start_hour": _iso_hour(window.start_utc),
            "end_hour": _iso_hour(window.end_utc),
        }
        response = self._get(params)
        if response is not None and response.status_code == 429:
            log.warning("open-meteo 429, retrying once in %.1fs", self._retry_after)
            self._sleep(self._retry_after)
            response = self._get(params)
        if response is None:
            return [None] * len(batch)
        if response.status_code != 200:
            log.warning(
                "open-meteo HTTP %s for %s locations: %s",
                response.status_code,
                len(batch),
                response.text[:200],
            )
            return [None] * len(batch)

        try:
            body = response.json()
            items = body if isinstance(body, list) else [body]
            if len(items) != len(batch):
                log.warning("open-meteo returned %s items for %s locations", len(items), len(batch))
                return [None] * len(batch)
            return [parse_series(item, window) for item in items]
        except (ValueError, KeyError, TypeError, IndexError) as exc:
            # A maintenance page or truncated body degrades to Unknown; weather never fails a trip.
            log.warning("open-meteo unreadable response: %s", type(exc).__name__)
            return [None] * len(batch)

    def _get(self, params: dict[str, str]) -> httpx.Response | None:
        try:
            return self._http.get(self._url, params=params)
        except httpx.HTTPError as exc:
            log.warning("open-meteo transport error: %s", type(exc).__name__)
            return None


def _iso_hour(epoch: int) -> str:
    return datetime.fromtimestamp(epoch, UTC).strftime("%Y-%m-%dT%H:%M")


def _convert(values: Sequence[float | None], factor: float) -> tuple[float | None, ...]:
    return tuple(None if v is None else max(0.0, v * factor) for v in values)


def parse_series(item: dict[str, Any], window: ForecastWindow) -> HourlySeries | None:
    """Validate one location's payload against the requested window and normalise its units."""
    hourly = item.get("hourly") or {}
    units = item.get("hourly_units") or {}
    times = hourly.get("time") or []
    if len(times) != window.hours or (times and int(times[0]) != window.start_utc):
        log.warning("open-meteo window mismatch: got %s samples from %s", len(times), times[:1])
        return None

    columns: dict[str, tuple[float | None, ...]] = {}
    for name in HOURLY_VARIABLES:
        values = hourly.get(name)
        factor = UNIT_TABLE[name].get(units.get(name, ""))
        if values is None or len(values) != window.hours or factor is None:
            log.warning("open-meteo unusable %s (unit %r)", name, units.get(name))
            return None
        columns[name] = _convert(values, factor)

    return HourlySeries(
        start_utc=window.start_utc,
        wind_mph=columns["wind_speed_10m"],
        gust_mph=columns["wind_gusts_10m"],
        rain_in=columns["rain"],
        showers_in=columns["showers"],
        snowfall_in=columns["snowfall"],
    )
