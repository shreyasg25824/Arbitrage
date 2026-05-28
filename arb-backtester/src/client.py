import time
import functools
from typing import Iterator

import requests

BASE_URL = "https://api.oddpool.com"


def _retry_on_5xx(max_retries: int = 3, base_delay: float = 1.0):
    def decorator(func):
        @functools.wraps(func)
        def wrapper(*args, **kwargs):
            last_exc = None
            for attempt in range(max_retries):
                try:
                    return func(*args, **kwargs)
                except requests.HTTPError as exc:
                    if exc.response is not None and exc.response.status_code >= 500:
                        last_exc = exc
                        time.sleep(base_delay * (2 ** attempt))
                    else:
                        raise
            raise last_exc
        return wrapper
    return decorator


class OddpoolClient:
    def __init__(self, api_key: str) -> None:
        self.session = requests.Session()
        self.session.headers.update({"X-API-Key": api_key})

    @_retry_on_5xx()
    def _get(self, path: str, params: dict) -> dict:
        resp = self.session.get(f"{BASE_URL}{path}", params=params, timeout=30)
        resp.raise_for_status()
        return resp.json()

    def kalshi_top_of_book(
        self,
        market_id: str,
        start_ms: int,
        end_ms: int,
        granularity: str = "1m",
    ) -> Iterator[dict]:
        """Yields snapshots, transparently following pagination_key."""
        params: dict = {
            "market_id": market_id,
            "start_time": start_ms,
            "end_time": end_ms,
            "granularity": granularity,
            "limit": 200,
        }
        while True:
            data = self._get("/historical/kalshi/top-of-book", params)
            yield from data.get("snapshots", [])
            pagination = data.get("pagination", {})
            if not pagination.get("has_more"):
                break
            params["pagination_key"] = pagination["pagination_key"]

    def polymarket_top_of_book(
        self,
        market_id: str,
        asset_id: str,
        start_ms: int,
        end_ms: int,
        granularity: str = "1m",
    ) -> Iterator[dict]:
        """Yields snapshots, transparently following pagination_key."""
        params: dict = {
            "market_id": market_id,
            "asset_id": asset_id,
            "start_time": start_ms,
            "end_time": end_ms,
            "granularity": granularity,
            "limit": 200,
        }
        while True:
            data = self._get("/historical/polymarket/top-of-book", params)
            yield from data.get("snapshots", [])
            pagination = data.get("pagination", {})
            if not pagination.get("has_more"):
                break
            params["pagination_key"] = pagination["pagination_key"]

    def search_markets(self, q: str, limit: int = 25) -> list[dict]:
        """Search for markets — copy-paste fodder for pairs.yaml."""
        data = self._get("/search/markets", {"q": q, "limit": limit})
        if isinstance(data, list):
            return data
        return data.get("markets", data.get("results", []))
