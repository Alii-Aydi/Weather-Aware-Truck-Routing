"""Provider failures, phrased for end users.

Messages never include request URLs: TomTom authenticates with a query-string key, and httpx
exception strings contain the full URL.
"""


class ProviderError(Exception):
    """An upstream API failed or is misconfigured. Maps to HTTP 502."""

    def __init__(self, provider: str, message: str, *, retryable: bool = False) -> None:
        super().__init__(message)
        self.provider = provider
        self.message = message
        self.retryable = retryable


class NoRouteError(Exception):
    """The routing engine found no truck route between the points. Maps to HTTP 422."""
