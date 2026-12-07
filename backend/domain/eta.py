"""ETAs along a route: a drive-time profile plus simplified Hours-of-Service breaks.

Drive-time profile: piecewise-linear driving time as a function of distance, built from the
routing provider's guidance (offset -> cumulative travel time), so highway and urban stretches
get their own speeds and departure-time traffic. Falls back to a constant average speed.

HOS (FMCSA property-carrying, simplified):
- a 30-minute break once 8 cumulative driving hours have passed without one;
- a 10-hour off-duty period after 11 driving hours, which resets both counters.
With those breaks the 14-hour on-duty window (11 h driving + 0.5 h break) never binds.
Not modelled: the 70 h / 8-day cycle, pickup/drop-off time, fuel stops.
A trip that ends exactly on a limit needs no stop.
"""

from __future__ import annotations

from bisect import bisect_right
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Literal

HOUR_S = 3_600
BREAK_AFTER_DRIVING_S = 8 * HOUR_S
BREAK_DURATION_S = 30 * 60
MAX_DRIVING_PER_SHIFT_S = 11 * HOUR_S
OFF_DUTY_DURATION_S = 10 * HOUR_S

RestKind = Literal["break_30m", "off_duty_10h"]


def _interpolate(xs: Sequence[float], ys: Sequence[float], x: float) -> float:
    """Piecewise-linear y(x) for non-decreasing ``xs``, clamped to the ends."""
    if x <= xs[0]:
        return ys[0]
    if x >= xs[-1]:
        return ys[-1]
    i = bisect_right(xs, x) - 1
    span = xs[i + 1] - xs[i]
    t = 0.0 if span == 0 else (x - xs[i]) / span
    return ys[i] + (ys[i + 1] - ys[i]) * t


@dataclass(frozen=True)
class DriveTimeProfile:
    """Driving time (s) as a function of distance from the origin (m)."""

    offsets_m: tuple[float, ...]
    times_s: tuple[float, ...]

    @classmethod
    def from_points(
        cls, points: Iterable[tuple[float, float]], total_m: float, total_s: float
    ) -> DriveTimeProfile:
        """Build from (offset_m, cumulative_time_s) guidance points.

        Points are clamped to the route, sorted, de-duplicated by offset (keeping the later time)
        and forced monotonic, then pinned to (0, 0) and (total_m, total_s).
        """
        merged: dict[float, float] = {0.0: 0.0}
        for offset, time in points:
            if 0 < offset < total_m and 0 <= time <= total_s:
                merged[offset] = max(time, merged.get(offset, 0.0))
        merged[total_m] = total_s
        offsets, times = [], []
        running = 0.0
        for offset in sorted(merged):
            running = max(running, merged[offset])
            offsets.append(offset)
            times.append(running)
        return cls(tuple(offsets), tuple(times))

    @classmethod
    def linear(cls, total_m: float, total_s: float) -> DriveTimeProfile:
        """Fallback when the provider gives no guidance: constant average speed."""
        return cls((0.0, total_m), (0.0, total_s))

    @property
    def total_m(self) -> float:
        return self.offsets_m[-1]

    @property
    def total_s(self) -> float:
        return self.times_s[-1]

    def time_at(self, offset_m: float) -> float:
        return _interpolate(self.offsets_m, self.times_s, offset_m)

    def offset_at(self, time_s: float) -> float:
        return _interpolate(self.times_s, self.offsets_m, time_s)


@dataclass(frozen=True)
class RestStop:
    kind: RestKind
    drive_s: float  # cumulative driving time when the stop starts
    offset_m: float
    start_s: float  # elapsed time since departure (driving + earlier stops)
    duration_s: float

    @property
    def end_s(self) -> float:
        return self.start_s + self.duration_s


@dataclass(frozen=True)
class Schedule:
    profile: DriveTimeProfile
    stops: tuple[RestStop, ...]

    @property
    def total_drive_s(self) -> float:
        return self.profile.total_s

    @property
    def total_elapsed_s(self) -> float:
        return self.profile.total_s + sum(s.duration_s for s in self.stops)

    def elapsed_at(self, offset_m: float) -> float:
        """Elapsed time when the truck *arrives* at ``offset_m`` (before any stop taken there)."""
        drive = self.profile.time_at(offset_m)
        return drive + sum(s.duration_s for s in self.stops if s.drive_s < drive)

    def knots(self) -> list[tuple[float, float]]:
        """(elapsed_s, offset_m) pairs describing the truck's progress, stops included.

        Consumers interpolate linearly between knots to place the truck at any time; during a
        stop the offset stays constant.
        """
        knots = [(self.elapsed_at(o), o) for o in self.profile.offsets_m]
        for stop in self.stops:
            knots.append((stop.start_s, stop.offset_m))
            knots.append((stop.end_s, stop.offset_m))
        knots.sort()
        return knots


def schedule(profile: DriveTimeProfile, *, hos: bool = True) -> Schedule:
    """Place HOS stops along the profile (none when ``hos`` is False)."""
    if not hos:
        return Schedule(profile, ())

    stops: list[RestStop] = []
    total = profile.total_s
    driven = since_break = since_rest = 0.0
    paused = 0.0  # time spent in earlier stops
    while True:
        to_break = BREAK_AFTER_DRIVING_S - since_break
        to_rest = MAX_DRIVING_PER_SHIFT_S - since_rest
        step = min(to_break, to_rest)
        if total - driven <= step:
            break
        driven += step
        since_break += step
        since_rest += step
        if to_rest <= to_break:
            kind: RestKind = "off_duty_10h"
            duration = OFF_DUTY_DURATION_S
            since_break = since_rest = 0.0
        else:
            kind = "break_30m"
            duration = BREAK_DURATION_S
            since_break = 0.0
        stops.append(
            RestStop(
                kind=kind,
                drive_s=driven,
                offset_m=profile.offset_at(driven),
                start_s=driven + paused,
                duration_s=duration,
            )
        )
        paused += duration
    return Schedule(profile, tuple(stops))
