import copy

import httpx
import pytest

from integrations.open_meteo import ForecastWindow, OpenMeteoClient, parse_series
from tests.conftest import load_fixture

URL = "https://api.open-meteo.com/v1/forecast"
RECORDED = load_fixture("open_meteo_3_locations.json")
WINDOW = ForecastWindow(start_utc=int(RECORDED[0]["hourly"]["time"][0]), hours=51)
LOCATIONS = [(32.78, -96.80), (35.22, -101.83), (39.74, -104.99)]


@pytest.fixture
def sleeps():
    return []


@pytest.fixture
def client(sleeps):
    with httpx.Client() as http:
        yield OpenMeteoClient(http, sleep=sleeps.append)


def location_payload(item=RECORDED[0]):
    return copy.deepcopy(item)


def test_parses_recorded_multi_location_response(client, respx_mock):
    route = respx_mock.get(URL).respond(json=RECORDED)

    series = client.fetch(LOCATIONS, WINDOW)

    assert len(series) == 3
    first = series[0]
    assert first is not None
    assert first.start_utc == WINDOW.start_utc
    assert first.hours == 51
    assert first.wind_mph[0] == pytest.approx(5.4)
    params = route.calls.last.request.url.params
    assert params["latitude"] == "32.7800,35.2200,39.7400"
    assert params["wind_speed_unit"] == "mph"
    assert params["precipitation_unit"] == "inch"
    assert params["timeformat"] == "unixtime"
    assert params["start_hour"] == "2026-12-07T13:00"
    assert params["end_hour"] == "2026-12-09T15:00"


def test_single_location_response_is_a_plain_object(client, respx_mock):
    respx_mock.get(URL).respond(json=location_payload())

    assert client.fetch(LOCATIONS[:1], WINDOW)[0] is not None


def test_batches_at_most_100_locations_per_request(client, respx_mock):
    def reply(request):
        n = len(request.url.params["latitude"].split(","))
        return httpx.Response(200, json=[location_payload()] * n)

    route = respx_mock.get(URL).mock(side_effect=reply)

    series = client.fetch([(30 + i * 0.01, -100.0) for i in range(250)], WINDOW)

    assert len(series) == 250
    assert all(s is not None for s in series)
    sizes = sorted(len(c.request.url.params["latitude"].split(",")) for c in route.calls)
    assert sizes == [50, 100, 100]


def test_rate_limit_backs_off_and_retries_once(client, respx_mock, sleeps):
    respx_mock.get(URL).mock(
        side_effect=[
            httpx.Response(429, json={"reason": "limit"}),
            httpx.Response(200, json=RECORDED),
        ]
    )

    series = client.fetch(LOCATIONS, WINDOW)

    assert all(s is not None for s in series)
    assert sleeps == [1.5]


def test_persistent_rate_limit_degrades_to_unknown(client, respx_mock):
    respx_mock.get(URL).respond(429, json={"reason": "limit"})

    assert client.fetch(LOCATIONS, WINDOW) == [None, None, None]


@pytest.mark.parametrize(
    "failure",
    [
        httpx.Response(500),
        httpx.Response(400, json={"reason": "out of range"}),
        httpx.ConnectError("x"),
    ],
)
def test_other_failures_degrade_to_unknown(client, respx_mock, failure):
    respx_mock.get(URL).mock(side_effect=[failure])

    assert client.fetch(LOCATIONS, WINDOW) == [None, None, None]


def test_item_count_mismatch_degrades_the_batch(client, respx_mock):
    respx_mock.get(URL).respond(json=RECORDED[:2])

    assert client.fetch(LOCATIONS, WINDOW) == [None, None, None]


def test_empty_request_makes_no_call(client, respx_mock):
    assert client.fetch([], WINDOW) == []
    assert not respx_mock.calls


def test_units_are_converted_from_what_the_response_declares():
    item = location_payload()
    item["hourly_units"] |= {"wind_speed_10m": "km/h", "rain": "mm", "snowfall": "cm"}
    item["hourly"]["wind_speed_10m"][0] = 100.0
    item["hourly"]["rain"][0] = 25.4
    item["hourly"]["snowfall"][0] = 2.54

    series = parse_series(item, WINDOW)

    assert series is not None
    assert series.wind_mph[0] == pytest.approx(62.137, abs=1e-3)
    assert series.rain_in[0] == pytest.approx(1.0)
    assert series.snowfall_in[0] == pytest.approx(1.0)


def test_unknown_unit_makes_the_location_unknown():
    item = location_payload()
    item["hourly_units"]["wind_gusts_10m"] = "furlongs/fortnight"

    assert parse_series(item, WINDOW) is None


def test_window_mismatch_makes_the_location_unknown():
    item = location_payload()
    item["hourly"]["time"] = item["hourly"]["time"][1:]

    assert parse_series(item, WINDOW) is None


def test_null_samples_are_kept_as_unknown_and_negatives_clamped():
    item = location_payload()
    item["hourly"]["rain"][3] = None
    item["hourly"]["showers"][4] = -0.01

    series = parse_series(item, WINDOW)

    assert series is not None
    assert series.rain_in[3] is None
    assert series.showers_in[4] == 0.0


def test_window_end():
    assert WINDOW.end_utc == WINDOW.start_utc + 50 * 3600
