import hashlib

from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action, api_view, throttle_classes
from rest_framework.exceptions import ValidationError
from rest_framework.request import Request
from rest_framework.response import Response

from integrations import cache
from integrations.tomtom import PIN_KIND, Place

from .models import Trip
from .serializers import PlaceSerializer, PointQuerySerializer, TripCreateSerializer, TripSerializer
from .services import heatmap, providers
from .services.planner import plan_trip
from .throttles import AnonThrottle, TripPlanThrottle

GEOCODE_TTL_S = 7 * 24 * 3600
PIN_CELL_DP = 4  # pins within the same ~10 m cell share one cached name


@api_view(["GET"])
@throttle_classes([])
def health(request: Request) -> Response:
    """Liveness probe. The frontend also calls it on page load to wake a cold Cloud Run instance."""
    return Response({"status": "ok"})


@api_view(["GET"])
@throttle_classes([AnonThrottle])
def geocode(request: Request) -> Response:
    """Typeahead place search: ?q=<at least 3 characters>. Cached for a week."""
    query = " ".join(request.query_params.get("q", "").split())
    if not 3 <= len(query) <= 100:
        raise ValidationError({"q": "Enter 3 to 100 characters."})
    key = cache.key("place", hashlib.sha256(query.lower().encode()).hexdigest()[:32])
    places = cache.get_one(key)
    if places is None:
        places = PlaceSerializer(providers.tomtom().search(query), many=True).data
        cache.set_one(key, places, GEOCODE_TTL_S)
    return Response(places)


@api_view(["GET"])
@throttle_classes([AnonThrottle])
def reverse_geocode(request: Request) -> Response:
    """Names a point picked on the map: ?lat=&lon=. Answers with the picked coordinates and the
    nearest address, or the coordinates themselves where there is none. Cached for a week."""
    query = PointQuerySerializer(data=request.query_params)
    query.is_valid(raise_exception=True)
    lat = round(query.validated_data["lat"], 5)
    lon = round(query.validated_data["lon"], 5)
    key = cache.key("place-at", f"{lat:.{PIN_CELL_DP}f},{lon:.{PIN_CELL_DP}f}")
    label = cache.get_one(key)
    if label is None:
        found = providers.tomtom().reverse_geocode(lat, lon)
        label = found.label if found else f"{lat:.{PIN_CELL_DP}f}, {lon:.{PIN_CELL_DP}f}"
        cache.set_one(key, label, GEOCODE_TTL_S)
    return Response(PlaceSerializer(Place(label=label, lat=lat, lon=lon, kind=PIN_KIND)).data)


class TripViewSet(mixins.CreateModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    """POST /api/trips plans a trip; GET /api/trips/<id> replays it; /heatmap adds the corridor."""

    queryset = Trip.objects.prefetch_related("routes__checkpoints", "routes__rest_stops")
    serializer_class = TripSerializer

    def get_throttles(self):
        if self.action == "create":
            return [AnonThrottle(), TripPlanThrottle()]
        return [AnonThrottle()]

    def create(self, request: Request, *args, **kwargs) -> Response:
        incoming = TripCreateSerializer(data=request.data)
        incoming.is_valid(raise_exception=True)
        trip = plan_trip(incoming.validated_data)
        trip = self.get_queryset().get(pk=trip.pk)
        return Response(TripSerializer(trip).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["get"])
    def heatmap(self, request: Request, pk: str | None = None) -> Response:
        trip = self.get_object()
        return Response(heatmap.get_or_build(trip))
