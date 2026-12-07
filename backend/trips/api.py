"""Map provider failures to HTTP responses with user-facing messages."""

import logging

from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import exception_handler

from integrations.errors import NoRouteError, ProviderError

log = logging.getLogger(__name__)


def api_exception_handler(exc, context):
    if isinstance(exc, NoRouteError):
        return Response(
            {
                "detail": "No truck route was found between these locations.",
                "code": "no_route",
            },
            status=status.HTTP_422_UNPROCESSABLE_ENTITY,
        )
    if isinstance(exc, ProviderError):
        log.warning("provider failure: %s: %s", exc.provider, exc.message)
        return Response(
            {"detail": exc.message, "code": "provider_error", "retryable": exc.retryable},
            status=status.HTTP_502_BAD_GATEWAY,
        )
    return exception_handler(exc, context)
