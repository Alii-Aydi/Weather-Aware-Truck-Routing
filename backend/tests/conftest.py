import json
from pathlib import Path
from typing import Any

import pytest
from django.core.cache import cache

FIXTURES = Path(__file__).parent / "fixtures"


def load_fixture(name: str) -> Any:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


@pytest.fixture(autouse=True)
def _empty_cache():
    """Tests run on the in-process cache (pytest-env blanks REDIS_URL); start each one empty."""
    cache.clear()
