import base64
import math
from datetime import datetime

import httpx
import pytest
from rest_framework.test import APIClient

from trips.models import Trip
from trips.throttles import TripPlanThrottle

from .conftest import DALLAS, tomtom_responder, trip_body, weather_responder

pytestmark = pytest.mark.django_db


@pytest.fixture
def client():
    return APIClient()


def post_trip(client, **overrides):
    return client.post("/api/trips", trip_body(**overrides), format="json")


def parse(ts: str) -> datetime:
    return datetime.fromisoformat(ts.replace("Z", "+00:00"))


# --- happy path -----------------------------------------------------------------------------


def test_plan_trip_returns_ranked_routes_with_checkpoints(client, mock_providers):
    response = post_trip(client)

    assert response.status_code == 201, response.json()
    trip = response.json()
    routes = trip["routes"]
    assert [r["rank"] for r in routes] == [1, 2]
    assert [r["is_recommended"] for r in routes] == [True, False]
    assert {r["label"] for r in routes} == {"Route A", "Route B"}
    # shortest/eco duplicated route B and the via detours found nothing: say so.
    assert any("Only 2 distinct truck routes" in n for n in trip["notes"])
    assert trip["recommendation"]["criterion"] == "travel_time"  # calm everywhere: time decides
    assert trip["recommendation"]["route_id"] == routes[0]["id"]

    for route in routes:
        cps = route["checkpoints"]
        assert cps[0]["kind"] == "origin"
        assert cps[0]["mile"] == 0
        assert cps[-1]["kind"] == "destination"
        assert cps[-1]["mile"] == pytest.approx(route["distance_mi"], abs=0.1)
        assert len(cps) == math.floor(route["distance_mi"] / 25) + 2
        assert sum(c["owned_mi"] for c in cps) == pytest.approx(route["distance_mi"], abs=0.1)
        etas = [parse(c["eta_utc"]) for c in cps]
        assert etas == sorted(etas)
        assert all(c["level_label"] == "Low" for c in cps)
        assert route["risk"]["avg_risk"] == 0
        # 12+ h of driving: a 30-min break at 8 h and a 10-h rest at 11 h.
        assert [s["kind"] for s in route["rest_stops"]] == ["break_30m", "off_duty_10h"]
        assert route["total_time_s"] == route["drive_time_s"] + 10.5 * 3600


def test_departure_is_wall_clock_time_at_the_origin(client, mock_providers):
    # 08:00 in Dallas (CST, UTC-6) is 14:00 UTC, whatever the browser's time zone.
    response = post_trip(client, departure="2026-12-08T08:00")

    assert response.status_code == 201
    assert response.json()["departure_utc"] == "2026-12-08T14:00:00Z"
    assert response.json()["origin"]["tz"] == "America/Chicago"


def test_hos_off_means_driving_time_only(client, mock_providers):
    routes = post_trip(client, hos=False).json()["routes"]

    for route in routes:
        assert route["rest_stops"] == []
        assert route["total_time_s"] == route["drive_time_s"]


def test_third_route_from_a_via_detour(client, respx_mock, mock_providers):
    mock_providers.routes.mock(side_effect=tomtom_responder(via_succeeds=True))

    trip = post_trip(client).json()

    assert len(trip["routes"]) == 3
    assert trip["notes"] == []
    assert {r["strategy"] for r in trip["routes"]} == {"fastest", "alternative", "via"}


def test_heavy_load_escalates_wind_risk(client, mock_providers):
    mock_providers.weather.mock(side_effect=weather_responder(wind=38.0))  # High wind

    light = post_trip(client, load_lb=40_000).json()
    heavy = post_trip(client, load_lb=40_001).json()

    assert {c["level_label"] for r in light["routes"] for c in r["checkpoints"]} == {"High"}
    assert {c["level_label"] for r in heavy["routes"] for c in r["checkpoints"]} == {"Severe"}
    cp = heavy["routes"][0]["checkpoints"][1]
    assert cp["reason"] == "Wind 38.0 mph with 40,001 lb load (escalated from High) → Severe"
    assert cp["deciding"] == ["wind"]


def test_safer_route_wins_over_faster_route(client, mock_providers):
    # Severe rain only east of -100.5 on the northern corridor (route A goes north via Kansas).
    def rain(lat, lon):
        return 0.6 if lat > 35.5 and lon > -100.5 else 0.0

    mock_providers.weather.mock(side_effect=weather_responder(rain=rain))

    trip = post_trip(client).json()
    ranked = {r["label"]: r for r in trip["routes"]}

    recommended = next(r for r in trip["routes"] if r["is_recommended"])
    other = next(r for r in trip["routes"] if not r["is_recommended"])
    assert recommended["risk"]["severe_mi"] < other["risk"]["severe_mi"]
    assert trip["recommendation"]["criterion"] == "severe"
    assert trip["recommendation"]["text"].startswith(f"{recommended['label']}: ")
    assert trip["recommendation"]["extra_time_vs_fastest_s"] == round(
        recommended["total_time_s"] - min(r["total_time_s"] for r in ranked.values())
    )


def test_no_safe_route_banner(client, mock_providers):
    mock_providers.weather.mock(side_effect=weather_responder(wind=60.0))

    trip = post_trip(client).json()

    assert trip["no_safe_route"] is True
    first = trip["first_no_travel"]
    assert first["mile"] == 0
    assert first["reason"].endswith("→ No Travel")


def test_weather_outage_degrades_to_unknown_not_failure(client, mock_providers):
    mock_providers.weather.mock(return_value=httpx.Response(500))

    response = post_trip(client)

    assert response.status_code == 201
    trip = response.json()
    cps = [c for r in trip["routes"] for c in r["checkpoints"]]
    assert {c["level_label"] for c in cps} == {"Unknown"}
    assert all(c["level"] is None for c in cps)
    assert any(n.startswith("Weather unavailable for") for n in trip["notes"])
    assert trip["routes"][0]["risk"]["avg_risk"] is None


def test_weather_is_cached_between_trips(client, mock_providers):
    post_trip(client)
    calls = mock_providers.weather.call_count
    post_trip(client)

    assert mock_providers.weather.call_count == calls  # same cells, same window: all cache hits


def test_get_trip_replays_the_snapshot(client, mock_providers):
    created = post_trip(client).json()

    fetched = client.get(f"/api/trips/{created['id']}")

    assert fetched.status_code == 200
    assert fetched.json() == created


def test_unknown_trip_is_404(client):
    assert client.get("/api/trips/00000000-0000-0000-0000-000000000000").status_code == 404


# --- heatmap --------------------------------------------------------------------------------


def test_heatmap_payload_shape_and_snapshot(client, mock_providers):
    mock_providers.weather.mock(side_effect=weather_responder(wind=38.0, rain=0.12, snow=0.7))
    trip_id = post_trip(client).json()["id"]

    response = client.get(f"/api/trips/{trip_id}/heatmap")

    assert response.status_code == 200
    payload = response.json()
    grid = payload["grid"]
    cells = grid["nx"] * grid["ny"]
    mask = base64.b64decode(payload["mask"])
    assert len(mask) == cells
    assert sum(mask) == payload["cells"] <= 300
    assert payload["hours"] == 49
    assert payload["buffer_mi"] == 30
    assert payload["thresholds"] == {
        "wind": [25, 35, 45, 55],
        "rain": [0.10, 0.25, 0.50, 1.00],
        "snow": [0.5, 1.0, 2.0, 3.0],
    }
    layers = {k: base64.b64decode(v) for k, v in payload["layers"].items()}
    assert all(len(data) == 49 * cells for data in layers.values())
    inside = [i for i, m in enumerate(mask) if m]
    outside = [i for i, m in enumerate(mask) if not m]
    # wind 38 + 42,000 lb -> Severe (3); rain 0.12 -> 12 hundredths; snow 0.7 -> 7 tenths
    assert {layers["risk"][i] for i in inside} == {3}
    assert {layers["wind"][i] for i in inside} == {38}
    assert {layers["rain"][i] for i in inside} == {12}
    assert {layers["snow"][i] for i in inside} == {7}
    assert {layers["risk"][i] for i in outside} <= {255}

    calls = mock_providers.weather.call_count
    again = client.get(f"/api/trips/{trip_id}/heatmap")
    assert again.json() == payload
    assert mock_providers.weather.call_count == calls  # frozen with the trip


def test_heatmap_with_missing_weather_is_not_frozen(client, mock_providers):
    trip_id = post_trip(client).json()["id"]
    mock_providers.weather.mock(return_value=httpx.Response(500))

    partial = client.get(f"/api/trips/{trip_id}/heatmap").json()
    assert partial["unavailable_cells"] > 0

    mock_providers.weather.mock(side_effect=weather_responder())
    healed = client.get(f"/api/trips/{trip_id}/heatmap").json()
    assert healed["unavailable_cells"] == 0  # retried, not served from a frozen outage


# --- validation and errors ------------------------------------------------------------------


@pytest.mark.parametrize(
    ("overrides", "field"),
    [
        ({"destination": DALLAS}, "destination"),
        ({"load_lb": 80_001}, "load_lb"),
        ({"load_lb": -1}, "load_lb"),
        ({"interval_mi": 30}, "interval_mi"),
        ({"departure": "tomorrow-ish"}, "departure"),
        ({"departure": "2026-12-20T08:00"}, "departure"),  # > 7 days ahead
        ({"departure": "2026-12-07T04:00"}, "departure"),  # 10:00Z: 2 h in the past
        ({"wind_metric": "breeze"}, "wind_metric"),
    ],
)
def test_invalid_requests_are_400_with_field_errors(client, mock_providers, overrides, field):
    response = post_trip(client, **overrides)

    assert response.status_code == 400
    assert field in response.json()
    assert not mock_providers.routes.called


def test_no_route_is_422(client, mock_providers):
    mock_providers.routes.mock(
        return_value=httpx.Response(400, json={"detailedError": {"code": "NO_ROUTE_FOUND"}})
    )

    response = post_trip(client)

    assert response.status_code == 422
    assert response.json()["code"] == "no_route"
    assert Trip.objects.count() == 0


def test_provider_failure_is_502_with_a_friendly_message(client, mock_providers):
    mock_providers.routes.mock(return_value=httpx.Response(401, json={}))

    response = post_trip(client)

    assert response.status_code == 502
    assert response.json() == {
        "detail": "TomTom rejected the API key.",
        "code": "provider_error",
        "retryable": False,
    }


def test_unreadable_routing_response_is_502_not_500(client, mock_providers):
    mock_providers.routes.mock(return_value=httpx.Response(200, text="<html>maintenance</html>"))

    response = post_trip(client)

    assert response.status_code == 502
    assert response.json()["detail"] == "TomTom returned an unreadable response."


def test_unreadable_weather_response_degrades_to_unknown(client, mock_providers):
    mock_providers.weather.mock(return_value=httpx.Response(200, text="<html>maintenance</html>"))

    response = post_trip(client)

    assert response.status_code == 201
    levels = {c["level_label"] for r in response.json()["routes"] for c in r["checkpoints"]}
    assert levels == {"Unknown"}


def test_trip_planning_is_throttled(client, mock_providers, monkeypatch):
    monkeypatch.setattr(
        TripPlanThrottle, "THROTTLE_RATES", {"trip_plan": "2/min", "anon": "100/min"}
    )

    statuses = [post_trip(client).status_code for _ in range(3)]

    assert statuses == [201, 201, 429]


# --- geocode --------------------------------------------------------------------------------


def test_geocode_returns_places_and_caches_them(client, mock_providers):
    mock_providers.search.mock(
        return_value=httpx.Response(
            200,
            json={
                "results": [
                    {
                        "type": "Geography",
                        "address": {"freeformAddress": "Amarillo, TX"},
                        "position": {"lat": 35.2, "lon": -101.8},
                    }
                ]
            },
        )
    )

    first = client.get("/api/geocode", {"q": "Amarillo"})
    second = client.get("/api/geocode", {"q": "  amarillo "})

    assert first.status_code == 200
    assert first.json() == [
        {
            "label": "Amarillo, TX",
            "lat": 35.2,
            "lon": -101.8,
            "kind": "Geography",
            "tz": "America/Chicago",
        }
    ]
    assert second.json() == first.json()
    assert mock_providers.search.call_count == 1


@pytest.mark.parametrize("query", ["", "ab", "x" * 101])
def test_geocode_validates_query_length(client, mock_providers, query):
    assert client.get("/api/geocode", {"q": query}).status_code == 400
    assert not mock_providers.search.called


# --- reverse geocode (a pin dropped on the map) ------------------------------------------------


def _addresses(*labels: str) -> httpx.Response:
    return httpx.Response(
        200, json={"addresses": [{"address": {"freeformAddress": label}} for label in labels]}
    )


def test_reverse_geocode_names_the_pin_and_caches_by_cell(client, mock_providers):
    mock_providers.reverse.mock(return_value=_addresses("1200 S Polk St, Amarillo, TX 79101"))

    first = client.get("/api/reverse-geocode", {"lat": "35.2000012", "lon": "-101.8"})
    nearby = client.get("/api/reverse-geocode", {"lat": "35.20003", "lon": "-101.8"})  # ~3 m off

    assert first.status_code == 200
    assert first.json() == {
        "label": "1200 S Polk St, Amarillo, TX 79101",
        "lat": 35.2,
        "lon": -101.8,
        "kind": "Pin",
        "tz": "America/Chicago",
    }
    # Same cached name, but each answer keeps its own pin's coordinates.
    assert nearby.json()["label"] == first.json()["label"]
    assert nearby.json()["lat"] == 35.20003
    assert mock_providers.reverse.call_count == 1


def test_reverse_geocode_without_an_address_answers_with_the_coordinates(client, mock_providers):
    mock_providers.reverse.mock(return_value=_addresses())

    response = client.get("/api/reverse-geocode", {"lat": "35.2", "lon": "-101.8"})

    assert response.status_code == 200
    assert response.json()["label"] == "35.2000, -101.8000"


def test_reverse_geocode_provider_failure_is_a_502(client, mock_providers):
    mock_providers.reverse.mock(return_value=httpx.Response(503))

    response = client.get("/api/reverse-geocode", {"lat": "35.2", "lon": "-101.8"})

    assert response.status_code == 502
    assert response.json()["code"] == "provider_error"


@pytest.mark.parametrize(
    "params",
    [
        {},
        {"lat": "35.2"},
        {"lat": "91", "lon": "0"},
        {"lat": "0", "lon": "-180.5"},
        {"lat": "nan", "lon": "0"},
        {"lat": "north", "lon": "0"},
    ],
)
def test_reverse_geocode_validates_coordinates(client, mock_providers, params):
    assert client.get("/api/reverse-geocode", params).status_code == 400
    assert not mock_providers.reverse.called
