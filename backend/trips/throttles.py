"""Cache-resilient throttles.

Kept apart from trips.api: DRF imports DEFAULT_THROTTLE_CLASSES while defining APIView, so this
module must not import rest_framework.views.
"""

import logging

from rest_framework.throttling import AnonRateThrottle

log = logging.getLogger(__name__)


class _FailOpen:
    """If the throttle store (Redis) is down, let the request through rather than fail it."""

    def allow_request(self, request, view):
        try:
            return super().allow_request(request, view)  # type: ignore[misc]
        except Exception:
            log.warning("throttle store unavailable; allowing request", exc_info=True)
            return True


class AnonThrottle(_FailOpen, AnonRateThrottle):
    scope = "anon"


class TripPlanThrottle(_FailOpen, AnonRateThrottle):
    """Planning a trip spends TomTom and Open-Meteo quota; it gets its own, stricter budget."""

    scope = "trip_plan"
