"""Mocked providers for API tests: TomTom from a recorded response, Open-Meteo synthesised."""

import copy
from collections.abc import Callable
from datetime import UTC, datetime

import httpx
import pytest
import time_machine

from tests.conftest import load_fixture
from trips.services import providers

ROUTE_URL = "https://api.tomtom.com/routing/1/calculateRoute/"
SEARCH_URL = "https://api.tomtom.com/search/2/search/"
REVERSE_URL = "https://api.tomtom.com/search/2/reverseGeocode/"
WEATHER_URL = "https://api.open-meteo.com/v1/forecast"
NOW = datetime(2026, 12, 7, 12, 0, tzinfo=UTC)

RECORDED = load_fixture("tomtom_route_dallas_denver.json")

DALLAS = {"label": "Dallas, TX", "lat": 32.7767, "lon": -96.7970}
DENVER = {"label": "Denver, CO", "lat": 39.7392, "lon": -104.9903}


def trip_body(**overrides):
    return {
        "origin": DALLAS,
        "destination": DENVER,
        "departure": "now",
        "load_lb": 42_000,
        "interval_mi": 25,
        "hos": True,
    } | overrides


@pytest.fixture(autouse=True)
def frozen_now():
    with time_machine.travel(NOW, tick=False):
        yield


@pytest.fixture(autouse=True)
def configured_providers(settings):
    settings.TOMTOM_API_KEY = "test-key"
    providers.tomtom.cache_clear()
    providers.open_meteo.cache_clear()
    yield
    providers.tomtom.cache_clear()
    providers.open_meteo.cache_clear()


def _shifted(route: dict, dlat: float) -> dict:
    shifted = copy.deepcopy(route)
    for leg in shifted["legs"]:
        for p in leg["points"]:
            p["latitude"] += dlat
    return shifted


def tomtom_responder(*, via_succeeds: bool = False) -> Callable[[httpx.Request], httpx.Response]:
    """Primary request -> 2 recorded routes; shortest/eco -> a copy of route 2 (a duplicate);
    via requests -> a clearly different corridor, or no route."""

    def respond(request: httpx.Request) -> httpx.Response:
        locations = request.url.path.split("/calculateRoute/")[1].split("/")[0]
        if locations.count(":") > 1:
            if via_succeeds:
                return httpx.Response(200, json={"routes": [_shifted(RECORDED["routes"][1], 0.6)]})
            return httpx.Response(400, json={"detailedError": {"code": "NO_ROUTE_FOUND"}})
        if "maxAlternatives" in request.url.params:
            return httpx.Response(200, json=RECORDED)
        return httpx.Response(200, json={"routes": [RECORDED["routes"][1]]})

    return respond


type Field = float | Callable[[float, float], float]


def weather_responder(
    *, wind: Field = 10.0, gust: Field = 15.0, rain: Field = 0.0, snow: Field = 0.0
) -> Callable[[httpx.Request], httpx.Response]:
    """Constant (or position-dependent) hourly weather for whatever window is requested."""

    def value(field: Field, lat: float, lon: float) -> float:
        return field(lat, lon) if callable(field) else field

    def respond(request: httpx.Request) -> httpx.Response:
        params = request.url.params
        start = datetime.strptime(params["start_hour"], "%Y-%m-%dT%H:%M").replace(tzinfo=UTC)
        end = datetime.strptime(params["end_hour"], "%Y-%m-%dT%H:%M").replace(tzinfo=UTC)
        hours = int((end - start).total_seconds() // 3600) + 1
        times = [int(start.timestamp()) + 3600 * i for i in range(hours)]
        items = []
        for lat_s, lon_s in zip(
            params["latitude"].split(","), params["longitude"].split(","), strict=True
        ):
            lat, lon = float(lat_s), float(lon_s)
            items.append(
                {
                    "latitude": lat,
                    "longitude": lon,
                    "hourly_units": {
                        "time": "unixtime",
                        "wind_speed_10m": "mp/h",
                        "wind_gusts_10m": "mp/h",
                        "rain": "inch",
                        "showers": "inch",
                        "snowfall": "inch",
                    },
                    "hourly": {
                        "time": times,
                        "wind_speed_10m": [value(wind, lat, lon)] * hours,
                        "wind_gusts_10m": [value(gust, lat, lon)] * hours,
                        "rain": [value(rain, lat, lon)] * hours,
                        "showers": [0.0] * hours,
                        "snowfall": [value(snow, lat, lon)] * hours,
                    },
                }
            )
        return httpx.Response(200, json=items if len(items) > 1 else items[0])

    return respond


@pytest.fixture
def mock_providers(respx_mock):
    """Default: calm weather, TomTom gives 2 distinct routes (fallbacks find nothing new)."""

    class Mocks:
        routes = respx_mock.get(url__startswith=ROUTE_URL).mock(side_effect=tomtom_responder())
        weather = respx_mock.get(WEATHER_URL).mock(side_effect=weather_responder())
        search = respx_mock.get(url__startswith=SEARCH_URL)
        reverse = respx_mock.get(url__startswith=REVERSE_URL)

    return Mocks
