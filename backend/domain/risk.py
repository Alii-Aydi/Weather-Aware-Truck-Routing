"""Risk classification: the single place where the brief's thresholds live.

Weather values stay in the rule table's own units (mph, in/hr) so boundary comparisons are exact;
converting 25 mph to m/s and back would make "exactly on the threshold" depend on float rounding.

Interpretation (see README, "Rule interpretation"):
- The table's ranges share endpoints. A shared endpoint belongs to the *higher* class, except where
  the next class is defined with a strict ">" (No Travel), in which case it stays in the lower one.
- Integer wind ranges ("25-34 mph") are read as half-open: 34.6 mph is Moderate.
- Load rules escalate wind only, with a strict ">" on weight: exactly 30,000 / 40,000 lb is not
  escalated.
- Checkpoint level = max(wind after load rules, rain, snow). Missing data is Unknown (None), never
  silently Low.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from enum import IntEnum
from typing import Literal

WindMetric = Literal["sustained", "gust"]
FactorName = Literal["wind", "gust", "rain", "snow"]


class RiskLevel(IntEnum):
    LOW = 0
    MODERATE = 1
    HIGH = 2
    SEVERE = 3
    NO_TRAVEL = 4

    @property
    def label(self) -> str:
        return _LABELS[self]


_LABELS = {
    RiskLevel.LOW: "Low",
    RiskLevel.MODERATE: "Moderate",
    RiskLevel.HIGH: "High",
    RiskLevel.SEVERE: "Severe",
    RiskLevel.NO_TRAVEL: "No Travel",
}


@dataclass(frozen=True)
class Band:
    """Upper edge of one level; ``inclusive`` means ``value <= upper`` is still in this level."""

    level: RiskLevel
    upper: float
    inclusive: bool = False

    def contains(self, value: float) -> bool:
        return value <= self.upper if self.inclusive else value < self.upper


# Bands are checked in order; a value above every band is No Travel.
WIND_BANDS_MPH: tuple[Band, ...] = (
    Band(RiskLevel.LOW, 25),
    Band(RiskLevel.MODERATE, 35),
    Band(RiskLevel.HIGH, 45),
    Band(RiskLevel.SEVERE, 55),
)
RAIN_BANDS_IN_HR: tuple[Band, ...] = (
    Band(RiskLevel.LOW, 0.10),
    Band(RiskLevel.MODERATE, 0.25),
    Band(RiskLevel.HIGH, 0.50),
    Band(RiskLevel.SEVERE, 1.00, inclusive=True),
)
SNOW_BANDS_IN_HR: tuple[Band, ...] = (
    Band(RiskLevel.LOW, 0.5),
    Band(RiskLevel.MODERATE, 1.0),
    Band(RiskLevel.HIGH, 2.0),
    Band(RiskLevel.SEVERE, 3.0, inclusive=True),
)

# Load rules (wind only, strict ">" on weight).
SEVERE_WIND_NO_TRAVEL_ABOVE_LB = 30_000
HIGH_WIND_SEVERE_ABOVE_LB = 40_000

MAX_LOAD_LB = 80_000


def _classify(value: float, bands: Sequence[Band]) -> RiskLevel:
    if value < 0:
        raise ValueError(f"weather values cannot be negative, got {value}")
    for band in bands:
        if band.contains(value):
            return band.level
    return RiskLevel.NO_TRAVEL


def classify_wind(mph: float) -> RiskLevel:
    """Base wind level, before load rules."""
    return _classify(mph, WIND_BANDS_MPH)


def classify_rain(in_hr: float) -> RiskLevel:
    return _classify(in_hr, RAIN_BANDS_IN_HR)


def classify_snow(in_hr: float) -> RiskLevel:
    return _classify(in_hr, SNOW_BANDS_IN_HR)


def apply_load_rules(wind_level: RiskLevel, load_lb: float) -> RiskLevel:
    """Escalate a base wind level for heavy loads.

    - Severe wind with load > 30,000 lb -> No Travel.
    - High wind with load > 40,000 lb -> Severe.
    No Travel wind (>= 55 mph) is already No Travel for any load.
    """
    if wind_level is RiskLevel.SEVERE and load_lb > SEVERE_WIND_NO_TRAVEL_ABOVE_LB:
        return RiskLevel.NO_TRAVEL
    if wind_level is RiskLevel.HIGH and load_lb > HIGH_WIND_SEVERE_ABOVE_LB:
        return RiskLevel.SEVERE
    return wind_level


@dataclass(frozen=True)
class Factor:
    """One weather variable's contribution to a checkpoint's level."""

    name: FactorName
    value: float
    level: RiskLevel
    base_level: RiskLevel  # before load rules; differs from ``level`` only for escalated wind

    @property
    def escalated(self) -> bool:
        return self.level != self.base_level


@dataclass(frozen=True)
class CheckpointRisk:
    level: RiskLevel | None  # None = Unknown (missing weather data)
    factors: tuple[Factor, ...]
    deciding: tuple[FactorName, ...]  # factors that set the level (empty when Low or Unknown)
    missing: tuple[FactorName, ...]
    reason: str


def classify_checkpoint(
    *,
    wind_mph: float | None,
    gust_mph: float | None,
    rain_in_hr: float | None,
    snow_in_hr: float | None,
    load_lb: float,
    wind_metric: WindMetric = "sustained",
) -> CheckpointRisk:
    """Classify one checkpoint: max of wind (after load rules), rain and snow.

    ``wind_metric="gust"`` classifies on gusts instead of sustained wind (an advanced option; the
    brief says "wind", so sustained is the default). Gusts are otherwise informational.

    If any variable is missing the level is Unknown, unless the known factors already reach No
    Travel, which no missing value could lower.
    """
    if not 0 <= load_lb <= MAX_LOAD_LB:
        raise ValueError(f"load must be within 0-{MAX_LOAD_LB:,} lb, got {load_lb}")

    wind_name: FactorName = "gust" if wind_metric == "gust" else "wind"
    wind_value = gust_mph if wind_metric == "gust" else wind_mph

    factors: list[Factor] = []
    missing: list[FactorName] = []

    if wind_value is None:
        missing.append(wind_name)
    else:
        base = classify_wind(wind_value)
        factors.append(Factor(wind_name, wind_value, apply_load_rules(base, load_lb), base))
    precipitation: tuple[tuple[FactorName, float | None, Callable[[float], RiskLevel]], ...] = (
        ("rain", rain_in_hr, classify_rain),
        ("snow", snow_in_hr, classify_snow),
    )
    for name, value, classify in precipitation:
        if value is None:
            missing.append(name)
        else:
            level = classify(value)
            factors.append(Factor(name, value, level, level))

    known_max = max((f.level for f in factors), default=None)
    level = known_max if not missing or known_max is RiskLevel.NO_TRAVEL else None

    # Low is the absence of risk: no factor "decides" it.
    deciding: tuple[FactorName, ...] = tuple(
        f.name for f in factors if level not in (None, RiskLevel.LOW) and f.level == level
    )
    return CheckpointRisk(
        level=level,
        factors=tuple(factors),
        deciding=deciding,
        missing=tuple(missing),
        reason=_reason(level, factors, deciding, missing, load_lb),
    )


def _describe(factor: Factor, load_lb: float) -> str:
    match factor.name:
        case "wind" | "gust":
            noun = "Wind" if factor.name == "wind" else "Gusts"
            text = f"{noun} {factor.value:.1f} mph"
            if factor.escalated:
                text += f" with {load_lb:,.0f} lb load (escalated from {factor.base_level.label})"
            return text
        case "rain":
            return f"Rain {factor.value:.2f} in/hr"
        case "snow":
            return f"Snow {factor.value:.1f} in/hr"


def _reason(
    level: RiskLevel | None,
    factors: Sequence[Factor],
    deciding: Sequence[FactorName],
    missing: Sequence[FactorName],
    load_lb: float,
) -> str:
    if level is None:
        return f"Unknown: no forecast for {', '.join(missing)}"
    if level is RiskLevel.LOW:
        return ", ".join(_describe(f, load_lb) for f in factors) + " → Low"
    parts = [_describe(f, load_lb) for f in factors if f.name in deciding]
    return " + ".join(parts) + f" → {level.label}"
