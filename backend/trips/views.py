from rest_framework.decorators import api_view, throttle_classes
from rest_framework.request import Request
from rest_framework.response import Response


@api_view(["GET"])
@throttle_classes([])
def health(request: Request) -> Response:
    """Liveness probe. The frontend also calls it on page load to wake a cold Cloud Run instance."""
    return Response({"status": "ok"})
