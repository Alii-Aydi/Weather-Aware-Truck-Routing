"""TomTom Routing (Calculate Route v1, truck mode), Fuzzy Search and Reverse Geocode clients.

Free tier: 2,500 non-tile requests/day. Docs:
https://docs.tomtom.com/routing-api/documentation/tomtom-maps/v1/calculate-route
https://docs.tomtom.com/search-api/documentation/search-service/fuzzy-search
https://docs.tomtom.com/search-api/documentation/reverse-geocoding-service/reverse-geocode
"""

from __future__ import annotations

import logging
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from urllib.parse import quote

import httpx

from domain.geo import LatLon

from .errors import NoRouteError, ProviderError

log = logging.getLogger(__name__)

BASE_URL = "https://api.tomtom.com"
PROVIDER = "TomTom"
KG_PER_LB = 0.453_592_37
NO_ROUTE_CODES = frozenset({"NO_ROUTE_FOUND", "MAP_MATCHING_FAILURE", "CANNOT_RESTORE_BASEROUTE"})
PIN_KIND = "Pin"  # a place picked on the map rather than found by name


@dataclass(frozen=True)
class TruckProfile:
    """Vehicle parameters sent to the routing engine (restrictions: weight, height, length)."""

    gross_weight_lb: float
    length_m: float = 21.95  # 72 ft: 53 ft trailer + tractor
    width_m: float = 2.59  # 102 in
    height_m: float = 4.11  # 13 ft 6 in
    axles: int = 5

    def params(self) -> dict[str, Any]:
        return {
            "travelMode": "truck",
            "vehicleCommercial": "true",
            "vehicleWeight": round(self.gross_weight_lb * KG_PER_LB),
            "vehicleLength": self.length_m,
            "vehicleWidth": self.width_m,
            "vehicleHeight": self.height_m,
            "vehicleNumberOfAxles": self.axles,
        }


@dataclass(frozen=True)
class Place:
    label: str
    lat: float
    lon: float
    kind: str


@dataclass(frozen=True)
class ProviderRoute:
    points: tuple[LatLon, ...]
    length_m: float
    travel_time_s: float  # driving time including predicted traffic at departure
    traffic_delay_s: float
    guidance: tuple[tuple[float, float], ...]  # (route offset m, cumulative travel time s)
    strategy: str  # how it was obtained: fastest / alternative / shortest / eco / via


class TomTomClient:
    def __init__(self, api_key: str, http: httpx.Client, base_url: str = BASE_URL) -> None:
        self._key = api_key
        self._http = http
        self._base = base_url.rstrip("/")

    # --- transport -------------------------------------------------------------------------

    def _get(self, path: str, params: dict[str, Any]) -> dict[str, Any]:
        if not self._key:
            raise ProviderError(PROVIDER, "Routing is not configured (missing TomTom API key).")
        try:
            response = self._http.get(f"{self._base}{path}", params={"key": self._key, **params})
        except httpx.TimeoutException as exc:
            raise ProviderError(PROVIDER, "TomTom timed out.", retryable=True) from exc
        except httpx.TransportError as exc:
            raise ProviderError(PROVIDER, "Could not reach TomTom.", retryable=True) from exc
        except httpx.HTTPError as exc:  # decoding errors, redirect loops, ...
            raise ProviderError(PROVIDER, "TomTom request failed.", retryable=True) from exc

        if response.status_code == 200:
            try:
                return response.json()
            except ValueError as exc:
                raise ProviderError(
                    PROVIDER, "TomTom returned an unreadable response.", retryable=True
                ) from exc

        code = _error_code(response)
        # path is /<api>/<version>/<endpoint>/...: log the endpoint, never the query after it.
        log.warning("tomtom %s -> HTTP %s %s", path.split("/")[3], response.status_code, code)
        if response.status_code == 400 and code in NO_ROUTE_CODES:
            raise NoRouteError(code)
        if response.status_code in (401, 403):
            raise ProviderError(PROVIDER, "TomTom rejected the API key.")
        if response.status_code == 429:
            raise ProviderError(
                PROVIDER, "TomTom rate limit reached; try again shortly.", retryable=True
            )
        raise ProviderError(
            PROVIDER,
            f"TomTom returned HTTP {response.status_code}.",
            retryable=response.is_server_error,
        )

    # --- search ----------------------------------------------------------------------------

    def search(self, query: str, *, limit: int = 6, countries: str = "US,CA,MX") -> list[Place]:
        """Typeahead place search (cities, addresses, POIs) restricted to North America."""
        data = self._get(
            f"/search/2/search/{_path_segment(query)}.json",
            {"typeahead": "true", "limit": limit, "countrySet": countries},
        )
        return [place for item in data.get("results", []) if (place := _place(item))]

    def reverse_geocode(self, lat: float, lon: float) -> Place | None:
        """Names a point picked on the map; None where TomTom has no address (open water).

        The place keeps the picked coordinates, not the matched address's: the pin stays where
        it was dropped, and routing snaps it to the nearest road anyway.
        """
        data = self._get(f"/search/2/reverseGeocode/{lat:.6f},{lon:.6f}.json", {})
        for item in data.get("addresses", []):
            address = item.get("address") or {}
            label = address.get("freeformAddress") or ", ".join(
                p for p in (address.get("municipality"), address.get("countrySubdivision")) if p
            )
            if label:
                return Place(label=label, lat=lat, lon=lon, kind=PIN_KIND)
        return None

    # --- routing ---------------------------------------------------------------------------

    def calculate_route(
        self,
        locations: Sequence[LatLon],
        *,
        depart_at: datetime,
        truck: TruckProfile,
        route_type: str = "fastest",
        max_alternatives: int = 0,
        strategy: str | None = None,
    ) -> list[ProviderRoute]:
        """Routes through ``locations`` (origin, optional via points, destination).

        The first returned route is the reference route; with ``max_alternatives`` > 0 the rest
        are labelled ``alternative``.
        """
        path = ":".join(f"{lat:.6f},{lon:.6f}" for lat, lon in locations)
        params: dict[str, Any] = {
            **truck.params(),
            "routeType": route_type,
            "traffic": "true",
            "departAt": depart_at.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "routeRepresentation": "polyline",
            "instructionsType": "coded",
            "computeTravelTimeFor": "all",
        }
        if max_alternatives:
            params["maxAlternatives"] = max_alternatives
        data = self._get(f"/routing/1/calculateRoute/{path}/json", params)

        base = strategy or route_type
        routes = []
        for i, raw in enumerate(data.get("routes", [])):
            route = _route(raw, base if i == 0 else "alternative")
            if route is not None:
                routes.append(route)
        if not routes:
            raise NoRouteError("EMPTY_RESPONSE")
        return routes


def _error_code(response: httpx.Response) -> str:
    try:
        body = response.json()
    except ValueError:
        return ""
    detailed = body.get("detailedError") or body.get("error") or {}
    return str(detailed.get("code", "")) if isinstance(detailed, dict) else ""


def _path_segment(text: str) -> str:
    """The search query is a URL path segment: percent-encode everything, including "/"."""
    return quote(" ".join(text.split()), safe="")


def _place(item: dict[str, Any]) -> Place | None:
    position = item.get("position") or {}
    address = item.get("address") or {}
    if "lat" not in position or "lon" not in position:
        return None
    label = address.get("freeformAddress", "")
    poi = (item.get("poi") or {}).get("name")
    if poi:
        locality = ", ".join(
            p for p in (address.get("municipality"), address.get("countrySubdivision")) if p
        )
        label = f"{poi}, {locality}" if locality else poi
    if not label:
        return None
    return Place(label=label, lat=position["lat"], lon=position["lon"], kind=item.get("type", ""))


def _route(raw: dict[str, Any], strategy: str) -> ProviderRoute | None:
    summary = raw.get("summary") or {}
    points = tuple(
        (p["latitude"], p["longitude"])
        for leg in raw.get("legs", [])
        for p in leg.get("points", [])
    )
    if len(points) < 2 or "lengthInMeters" not in summary:
        return None
    instructions = (raw.get("guidance") or {}).get("instructions", [])
    guidance = tuple(
        (float(i["routeOffsetInMeters"]), float(i["travelTimeInSeconds"]))
        for i in instructions
        if "routeOffsetInMeters" in i and "travelTimeInSeconds" in i
    )
    return ProviderRoute(
        points=points,
        length_m=float(summary["lengthInMeters"]),
        travel_time_s=float(summary.get("travelTimeInSeconds", 0)),
        traffic_delay_s=float(summary.get("trafficDelayInSeconds", 0)),
        guidance=guidance,
        strategy=strategy,
    )
