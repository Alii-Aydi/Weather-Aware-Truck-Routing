"""Best-effort shared cache (Upstash Redis in production, in-process locally).

A cache outage must never fail a request: errors are logged and treated as misses.
"""

import logging
from collections.abc import Iterable, Mapping
from typing import Any

from django.core.cache import cache

log = logging.getLogger(__name__)

PREFIX = "tr:v1:"


def key(namespace: str, *parts: object) -> str:
    return PREFIX + namespace + ":" + ":".join(str(p) for p in parts)


def get_many(keys: Iterable[str]) -> dict[str, Any]:
    keys = list(keys)
    if not keys:
        return {}
    try:
        return cache.get_many(keys)
    except Exception:  # any backend failure is a miss
        log.warning("cache get_many failed for %s keys", len(keys), exc_info=True)
        return {}


def set_many(values: Mapping[str, Any], timeout_s: int) -> None:
    if not values:
        return
    try:
        cache.set_many(dict(values), timeout=timeout_s)
    except Exception:
        log.warning("cache set_many failed for %s keys", len(values), exc_info=True)


def get_one(k: str) -> Any:
    return get_many([k]).get(k)


def set_one(k: str, value: Any, timeout_s: int) -> None:
    set_many({k: value}, timeout_s)
