"""Rank route options and explain the recommendation.

Sort key, ascending: (no_travel_mi, unknown_mi, severe_mi, high_mi, avg_risk, travel_time).
- No-Travel miles rank first: the brief's list starts at Severe, but No Travel is strictly worse,
  and any other reading would recommend a route the rules forbid.
- Miles without a forecast rank next. Missing data is never treated as Low, so a route we could
  not check is not recommended over one we could just because its gaps add no Severe miles.
- Miles are compared in whole tenths and avg_risk in hundredths. This only absorbs float noise
  (it is a fixed bucketing, so the order stays total and transitive); it never reorders criteria.
- The spec's priority order *is* the risk/time balance: risk first, time breaks ties. The time
  cost of the safer choice is reported separately ("+18 min vs fastest").
- Equal keys keep the provider's order (stable sort).
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal

from .risk import RiskLevel

Criterion = Literal[
    "no_travel", "unknown", "severe", "high", "avg_risk", "travel_time", "tie", "only_route"
]
_CRITERIA: tuple[Criterion, ...] = (
    "no_travel",
    "unknown",
    "severe",
    "high",
    "avg_risk",
    "travel_time",
)


@dataclass(frozen=True)
class RiskTotals:
    """Per-route aggregate of checkpoint levels, weighted by the miles each checkpoint owns."""

    no_travel_mi: float
    severe_mi: float
    high_mi: float
    unknown_mi: float
    avg_risk: float | None  # None when no checkpoint has data
    max_level: RiskLevel | None


def risk_totals(levels: Sequence[RiskLevel | None], owned_mi: Sequence[float]) -> RiskTotals:
    miles = dict.fromkeys(RiskLevel, 0.0)
    unknown = 0.0
    for level, mi in zip(levels, owned_mi, strict=True):
        if level is None:
            unknown += mi
        else:
            miles[level] += mi
    known = math.fsum(miles.values())
    known_levels = [lv for lv in levels if lv is not None]
    return RiskTotals(
        no_travel_mi=miles[RiskLevel.NO_TRAVEL],
        severe_mi=miles[RiskLevel.SEVERE],
        high_mi=miles[RiskLevel.HIGH],
        unknown_mi=unknown,
        avg_risk=math.fsum(lv * mi for lv, mi in miles.items()) / known if known > 0 else None,
        max_level=max(known_levels) if known_levels else None,
    )


@dataclass(frozen=True)
class RouteScore:
    key: str
    label: str
    no_travel_mi: float
    severe_mi: float
    high_mi: float
    avg_risk: float | None  # distance-weighted mean level (0-4) over known miles; None if no data
    travel_time_s: float
    unknown_mi: float = 0.0


@dataclass(frozen=True)
class Comparison:
    criterion: Criterion
    text: str


@dataclass(frozen=True)
class Ranking:
    ranked: tuple[RouteScore, ...]  # best first
    rationale: Comparison  # why the recommended route beats the runner-up
    versus: dict[str, Comparison]  # route key -> why it lost to the recommended route
    extra_time_vs_fastest_s: float
    fastest_key: str
    no_safe_route: bool  # every route crosses No-Travel conditions

    @property
    def recommended(self) -> RouteScore:
        return self.ranked[0]


def _bucket(value: float, per_unit: int) -> int:
    return math.floor(value * per_unit + 0.5)


def sort_key(score: RouteScore) -> tuple[int, int, int, int, tuple[int, int], int]:
    # A route with no forecast data at all sorts after any route with a known average.
    risk = (1, 0) if score.avg_risk is None else (0, _bucket(score.avg_risk, 100))
    return (
        _bucket(score.no_travel_mi, 10),
        _bucket(score.unknown_mi, 10),
        _bucket(score.severe_mi, 10),
        _bucket(score.high_mi, 10),
        risk,
        round(score.travel_time_s),
    )


def format_miles(miles: float) -> str:
    """Same tenth-of-a-mile buckets the ranking compares, so text never contradicts the order."""
    return f"{_bucket(miles, 10) / 10:.1f}".removesuffix(".0")


def format_duration(seconds: float) -> str:
    minutes = round(seconds / 60)
    if minutes < 60:
        return f"{minutes} min"
    return f"{minutes // 60} h {minutes % 60:02d} min"


def _avg(value: float | None) -> str:
    return "no data" if value is None else f"{value:.2f}"


def compare(better: RouteScore, worse: RouteScore) -> Comparison:
    """Explain why ``better`` ranks ahead of ``worse`` using the first criterion that differs."""
    for criterion, a, b in zip(_CRITERIA, sort_key(better), sort_key(worse), strict=True):
        if a == b:
            continue
        match criterion:
            case "no_travel" | "unknown" | "severe" | "high":
                noun = {
                    "no_travel": "No-Travel",
                    "unknown": "unforecast",
                    "severe": "Severe",
                    "high": "High-risk",
                }
                mine = getattr(better, f"{criterion}_mi")
                theirs = getattr(worse, f"{criterion}_mi")
                text = (
                    f"{better.label}: {format_miles(mine)} {noun[criterion]} miles "
                    f"vs {format_miles(theirs)} on {worse.label}"
                )
            case "avg_risk":
                text = (
                    f"{better.label}: lower average risk ({_avg(better.avg_risk)} "
                    f"vs {_avg(worse.avg_risk)} on {worse.label})"
                )
            case _:
                saved = worse.travel_time_s - better.travel_time_s
                # Under 30 s rounds to "0 min", which reads like a tie.
                margin = format_duration(saved) if saved >= 30 else "slightly"
                text = f"Same risk as {worse.label}; {better.label} is {margin} faster"
        return Comparison(criterion, text)
    return Comparison("tie", f"{better.label} and {worse.label} are equal on risk and travel time")


def rank_routes(scores: Sequence[RouteScore]) -> Ranking:
    if not scores:
        raise ValueError("at least one route is required")
    ranked = tuple(sorted(scores, key=sort_key))
    best = ranked[0]
    fastest = min(scores, key=lambda s: s.travel_time_s)

    if len(ranked) == 1:
        rationale = Comparison("only_route", f"{best.label} is the only route found")
    else:
        rationale = compare(best, ranked[1])

    return Ranking(
        ranked=ranked,
        rationale=rationale,
        versus={s.key: compare(best, s) for s in ranked[1:]},
        extra_time_vs_fastest_s=best.travel_time_s - fastest.travel_time_s,
        fastest_key=fastest.key,
        no_safe_route=all(_bucket(s.no_travel_mi, 10) > 0 for s in scores),
    )
