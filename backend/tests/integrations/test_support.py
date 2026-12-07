import logging

import pytest

from integrations import cache
from integrations.timezones import timezone_at


@pytest.mark.parametrize(
    ("point", "zone"),
    [
        ((32.7767, -96.7970), "America/Chicago"),
        ((39.7392, -104.9903), "America/Denver"),
        ((33.4484, -112.0740), "America/Phoenix"),
        ((34.0522, -118.2437), "America/Los_Angeles"),
    ],
)
def test_timezone_at(point, zone):
    assert timezone_at(*point) == zone


def test_cache_round_trip():
    key = cache.key("test", "a", 1)

    cache.set_many({key: {"x": 1}}, timeout_s=60)

    assert key == "tr:v1:test:a:1"
    assert cache.get_many([key, "missing"]) == {key: {"x": 1}}
    assert cache.get_one(key) == {"x": 1}


class BrokenBackend:
    def get_many(self, *_args, **_kwargs):
        raise ConnectionError("redis down")

    set_many = get_many


class UntouchableBackend:
    def get_many(self, *_args, **_kwargs):
        pytest.fail("backend should not be called")

    set_many = get_many


def test_cache_failures_are_misses(monkeypatch, caplog):
    monkeypatch.setattr(cache, "cache", BrokenBackend())

    with caplog.at_level(logging.WARNING):
        assert cache.get_many(["k"]) == {}
        cache.set_many({"k": 1}, timeout_s=1)  # must not raise

    assert "cache get_many failed" in caplog.text


def test_cache_empty_inputs_skip_the_backend(monkeypatch):
    monkeypatch.setattr(cache, "cache", UntouchableBackend())

    assert cache.get_many([]) == {}
    cache.set_many({}, timeout_s=1)
