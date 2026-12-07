"""Process-wide provider clients (pooled HTTP connections shared by gunicorn threads)."""

from functools import cache

from django.conf import settings

from integrations.http import build_client
from integrations.open_meteo import OpenMeteoClient
from integrations.tomtom import TomTomClient


@cache
def tomtom() -> TomTomClient:
    return TomTomClient(settings.TOMTOM_API_KEY, build_client(settings.HTTP_TIMEOUT_SECONDS))


@cache
def open_meteo() -> OpenMeteoClient:
    return OpenMeteoClient(build_client(settings.HTTP_TIMEOUT_SECONDS))
