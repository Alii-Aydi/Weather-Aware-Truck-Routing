"""Read an hourly forecast at an arbitrary instant (the truck's ETA at a checkpoint).

- Instantaneous variables (wind, gusts) are linearly interpolated between the two hourly samples
  around the instant.
- Accumulations (rain, showers, snowfall) are stamped at the *end* of their hour: the value at
  15:00 covers 14:00-15:00. The instant uses the bucket that contains it, i.e. the sample at
  ceil(instant to the hour). An instant exactly on the hour belongs to the bucket ending there.
- Anything outside the series, or touching a missing sample, is None (Unknown).
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass

HOUR_S = 3_600

type Values = Sequence[float | None]


def instantaneous_at(start_utc: float, values: Values, t_utc: float) -> float | None:
    pos = (t_utc - start_utc) / HOUR_S
    if pos < 0 or pos > len(values) - 1:
        return None
    i = math.floor(pos)
    frac = pos - i
    a = values[i]
    if frac == 0:
        return a
    b = values[i + 1]
    if a is None or b is None:
        return None
    return a + (b - a) * frac


def accumulation_at(start_utc: float, values: Values, t_utc: float) -> float | None:
    i = math.ceil((t_utc - start_utc) / HOUR_S)
    if i < 0 or i >= len(values):
        return None
    return values[i]


@dataclass(frozen=True)
class HourlySeries:
    """Hourly forecast for one location. ``start_utc`` is the epoch second of the first sample."""

    start_utc: int
    wind_mph: Values
    gust_mph: Values
    rain_in: Values  # liquid precipitation over the preceding hour
    showers_in: Values  # convective liquid precipitation over the preceding hour
    snowfall_in: Values  # snow depth over the preceding hour

    @property
    def hours(self) -> int:
        return len(self.wind_mph)


def _round_half_up(value: float | None, step_per_unit: int) -> float | None:
    return None if value is None else math.floor(value * step_per_unit + 0.5) / step_per_unit


@dataclass(frozen=True)
class WeatherSample:
    wind_mph: float | None
    gust_mph: float | None
    rain_in_hr: float | None
    snow_in_hr: float | None

    def rounded(self) -> WeatherSample:
        """Round to display precision (0.1 mph, 0.01 in/hr rain, 0.1 in/hr snow), half-up.

        Classify the *rounded* sample: every threshold is a multiple of its display step, so the
        number the UI shows always falls in the class it shows (never "25.0 mph -> Low").
        """
        return WeatherSample(
            wind_mph=_round_half_up(self.wind_mph, 10),
            gust_mph=_round_half_up(self.gust_mph, 10),
            rain_in_hr=_round_half_up(self.rain_in_hr, 100),
            snow_in_hr=_round_half_up(self.snow_in_hr, 10),
        )


def weather_at(series: HourlySeries, t_utc: float) -> WeatherSample:
    """Wind, gusts, rain (rain + showers) and snow rate experienced at ``t_utc``."""
    rain = accumulation_at(series.start_utc, series.rain_in, t_utc)
    showers = accumulation_at(series.start_utc, series.showers_in, t_utc)
    # Some forecast models don't split convective showers out of rain and report them as null;
    # rain alone is then the full liquid amount. A null *rain* value is genuinely missing.
    rain_rate = None if rain is None else rain + (showers or 0.0)
    return WeatherSample(
        wind_mph=instantaneous_at(series.start_utc, series.wind_mph, t_utc),
        gust_mph=instantaneous_at(series.start_utc, series.gust_mph, t_utc),
        rain_in_hr=rain_rate,
        snow_in_hr=accumulation_at(series.start_utc, series.snowfall_in, t_utc),
    )
