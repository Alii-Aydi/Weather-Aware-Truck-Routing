import httpx

USER_AGENT = "truck-routing/0.1"


def build_client(timeout_s: float) -> httpx.Client:
    """One pooled, thread-safe client per provider (gunicorn gthread shares it across threads)."""
    return httpx.Client(
        timeout=httpx.Timeout(timeout_s, connect=5.0),
        limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
        headers={"User-Agent": USER_AGENT},
    )
