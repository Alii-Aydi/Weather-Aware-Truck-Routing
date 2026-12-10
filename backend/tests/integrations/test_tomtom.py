from datetime import UTC, datetime

import httpx
import pytest

from integrations.errors import NoRouteError, ProviderError
from integrations.tomtom import TomTomClient, TruckProfile
from tests.conftest import load_fixture

ROUTE_URL = "https://api.tomtom.com/routing/1/calculateRoute/"
SEARCH_URL = "https://api.tomtom.com/search/2/search/"
DALLAS = (32.7767, -96.7970)
DENVER = (39.7392, -104.9903)
DEPART = datetime(2026, 12, 7, 14, 0, tzinfo=UTC)
TRUCK = TruckProfile(gross_weight_lb=77_000)


@pytest.fixture
def client():
    with httpx.Client() as http:
        yield TomTomClient("test-key", http)


def plan(client, **kwargs):
    return client.calculate_route([DALLAS, DENVER], depart_at=DEPART, truck=TRUCK, **kwargs)


def test_parses_recorded_truck_routes(client, respx_mock):
    respx_mock.get(url__startswith=ROUTE_URL).respond(
        json=load_fixture("tomtom_route_dallas_denver.json")
    )

    routes = plan(client, max_alternatives=2)

    assert [r.strategy for r in routes] == ["fastest", "alternative"]
    first = routes[0]
    assert first.length_m == 1_421_482
    assert first.travel_time_s == 44_125
    assert first.points[0] == pytest.approx(DALLAS, abs=0.01)
    assert first.points[-1] == pytest.approx(DENVER, abs=0.01)
    offsets = [o for o, _ in first.guidance]
    times = [t for _, t in first.guidance]
    assert offsets == sorted(offsets)
    assert times == sorted(times)
    assert first.guidance[-1] == (1_421_482, 44_125)


def test_sends_truck_parameters_and_utc_departure(client, respx_mock):
    route = respx_mock.get(url__startswith=ROUTE_URL).respond(
        json=load_fixture("tomtom_route_dallas_denver.json")
    )

    plan(client, max_alternatives=2, route_type="fastest")

    request = route.calls.last.request
    params = request.url.params
    assert "/32.776700,-96.797000:39.739200,-104.990300/json" in request.url.path
    assert params["key"] == "test-key"
    assert params["travelMode"] == "truck"
    assert params["vehicleCommercial"] == "true"
    assert params["vehicleWeight"] == "34927"  # 77,000 lb in kg
    assert params["vehicleHeight"] == "4.11"
    assert params["departAt"] == "2026-12-07T14:00:00Z"
    assert params["maxAlternatives"] == "2"
    assert params["instructionsType"] == "coded"


def test_strategy_label_overrides_route_type(client, respx_mock):
    respx_mock.get(url__startswith=ROUTE_URL).respond(
        json=load_fixture("tomtom_route_dallas_denver.json")
    )

    routes = plan(client, strategy="via")

    assert routes[0].strategy == "via"


@pytest.mark.parametrize("code", ["NO_ROUTE_FOUND", "MAP_MATCHING_FAILURE"])
def test_no_route_maps_to_no_route_error(client, respx_mock, code):
    respx_mock.get(url__startswith=ROUTE_URL).respond(
        400, json={"detailedError": {"code": code, "message": "..."}}
    )

    with pytest.raises(NoRouteError):
        plan(client)


@pytest.mark.parametrize(
    ("status", "message", "retryable"),
    [
        (401, "TomTom rejected the API key.", False),
        (403, "TomTom rejected the API key.", False),
        (429, "TomTom rate limit reached; try again shortly.", True),
        (503, "TomTom returned HTTP 503.", True),
        (400, "TomTom returned HTTP 400.", False),
    ],
)
def test_http_errors_map_to_friendly_provider_errors(
    client, respx_mock, status, message, retryable
):
    respx_mock.get(url__startswith=ROUTE_URL).respond(status, json={"detailedError": {"code": "X"}})

    with pytest.raises(ProviderError) as info:
        plan(client)

    assert info.value.message == message
    assert info.value.retryable is retryable
    assert "test-key" not in str(info.value)


def test_timeout_is_retryable_and_hides_the_url(client, respx_mock):
    respx_mock.get(url__startswith=ROUTE_URL).mock(side_effect=httpx.ReadTimeout("boom"))

    with pytest.raises(ProviderError) as info:
        plan(client)

    assert info.value.retryable
    assert "key" not in str(info.value)


def test_missing_key_fails_before_any_request(respx_mock):
    with httpx.Client() as http:
        client = TomTomClient("", http)
        with pytest.raises(ProviderError, match="not configured"):
            plan(client)
    assert not respx_mock.calls


def test_empty_route_list_is_no_route(client, respx_mock):
    respx_mock.get(url__startswith=ROUTE_URL).respond(json={"routes": []})

    with pytest.raises(NoRouteError):
        plan(client)


def test_search_parses_places(client, respx_mock):
    respx_mock.get(url__startswith=SEARCH_URL).respond(
        json=load_fixture("tomtom_search_denver.json")
    )

    places = client.search("denver")

    assert places[0].label == "Denver, CO"
    assert places[0].lat == pytest.approx(39.74, abs=0.01)
    assert places[0].kind == "Geography"
    assert len(places) == 4


def test_search_labels_pois_with_their_locality(client, respx_mock):
    respx_mock.get(url__startswith=SEARCH_URL).respond(
        json={
            "results": [
                {
                    "type": "POI",
                    "poi": {"name": "Love's Travel Stop"},
                    "address": {"municipality": "Amarillo", "countrySubdivision": "TX"},
                    "position": {"lat": 35.2, "lon": -101.8},
                },
                {"type": "Street", "address": {}, "position": {"lat": 1, "lon": 2}},  # no label
                {"type": "Street", "address": {"freeformAddress": "Somewhere"}},  # no position
            ]
        }
    )

    places = client.search("loves")

    assert [p.label for p in places] == ["Love's Travel Stop, Amarillo, TX"]


def test_search_query_is_encoded_as_one_path_segment(client, respx_mock):
    route = respx_mock.get(url__startswith=SEARCH_URL).respond(json={"results": []})

    client.search("  Dallas/Fort  Worth?x#y ")

    assert route.calls.last.request.url.raw_path.decode().startswith(
        "/search/2/search/Dallas%2FFort%20Worth%3Fx%23y.json?"
    )


REVERSE_URL = "https://api.tomtom.com/search/2/reverseGeocode/"


def test_reverse_geocode_keeps_the_picked_point_and_names_it(client, respx_mock):
    route = respx_mock.get(url__startswith=REVERSE_URL).respond(
        json={
            "addresses": [
                {
                    "address": {"freeformAddress": "1200 S Polk St, Amarillo, TX 79101"},
                    "position": "35.200310,-101.800720",
                }
            ]
        }
    )

    place = client.reverse_geocode(35.2, -101.8)

    assert place is not None
    assert (place.label, place.lat, place.lon, place.kind) == (
        "1200 S Polk St, Amarillo, TX 79101",
        35.2,
        -101.8,
        "Pin",
    )
    assert (
        route.calls.last.request.url.path == "/search/2/reverseGeocode/35.200000,-101.800000.json"
    )


def test_reverse_geocode_falls_back_to_the_locality(client, respx_mock):
    respx_mock.get(url__startswith=REVERSE_URL).respond(
        json={"addresses": [{"address": {"municipality": "Amarillo", "countrySubdivision": "TX"}}]}
    )

    place = client.reverse_geocode(35.2, -101.8)

    assert place is not None
    assert place.label == "Amarillo, TX"


@pytest.mark.parametrize("body", [{"addresses": []}, {"addresses": [{"address": {}}]}, {}])
def test_reverse_geocode_without_an_address_is_none(client, respx_mock, body):
    respx_mock.get(url__startswith=REVERSE_URL).respond(json=body)

    assert client.reverse_geocode(0.0, -140.0) is None
