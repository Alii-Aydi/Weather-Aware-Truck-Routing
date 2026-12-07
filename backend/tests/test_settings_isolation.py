"""Guard: the suite must never reach Neon, Upstash or TomTom, even with a real backend/.env."""

from django.conf import settings


def test_tests_use_in_memory_database():
    assert settings.DATABASES["default"]["ENGINE"] == "django.db.backends.sqlite3"


def test_tests_use_in_process_cache():
    assert settings.CACHES["default"]["BACKEND"].endswith("LocMemCache")


def test_tests_have_no_provider_key():
    assert settings.TOMTOM_API_KEY == ""
