import pytest

from domain.weather_time import (
    HOUR_S,
    HourlySeries,
    WeatherSample,
    accumulation_at,
    instantaneous_at,
    weather_at,
)

T0 = 1_765_000_800  # an epoch second aligned to the hour (14:00 in the examples below)


def at(hours: float) -> float:
    return T0 + hours * HOUR_S


class TestInstantaneous:
    values = (10.0, 20.0, 40.0)

    def test_exact_sample(self):
        assert instantaneous_at(T0, self.values, at(1)) == 20.0

    def test_linear_interpolation(self):
        assert instantaneous_at(T0, self.values, at(0.25)) == pytest.approx(12.5)
        assert instantaneous_at(T0, self.values, at(1.5)) == pytest.approx(30.0)

    def test_last_sample_is_inside_the_series(self):
        assert instantaneous_at(T0, self.values, at(2)) == 40.0

    def test_outside_the_series_is_unknown(self):
        assert instantaneous_at(T0, self.values, at(-0.5)) is None
        assert instantaneous_at(T0, self.values, at(2.01)) is None

    def test_missing_neighbour_is_unknown(self):
        values = (10.0, None, 40.0)
        assert instantaneous_at(T0, values, at(0.5)) is None
        assert instantaneous_at(T0, values, at(1)) is None
        assert instantaneous_at(T0, values, at(2)) == 40.0


class TestAccumulation:
    # value at 14:00 covers 13:00-14:00, at 15:00 covers 14:00-15:00, at 16:00 covers 15:00-16:00
    values = (0.01, 0.20, 0.60)

    def test_uses_the_bucket_ending_after_the_instant(self):
        assert accumulation_at(T0, self.values, at(0.25)) == 0.20  # 14:15 -> 14:00-15:00 bucket
        assert accumulation_at(T0, self.values, at(1.99)) == 0.60

    def test_instant_exactly_on_the_hour_uses_the_bucket_ending_there(self):
        assert accumulation_at(T0, self.values, at(1)) == 0.20  # 15:00 -> (14:00, 15:00]

    def test_instant_in_the_hour_before_the_first_sample(self):
        assert accumulation_at(T0, self.values, at(-0.5)) == 0.01  # 13:30 -> 13:00-14:00

    def test_outside_the_series_is_unknown(self):
        assert accumulation_at(T0, self.values, at(-1.5)) is None
        assert accumulation_at(T0, self.values, at(2.5)) is None


def make_series(**overrides) -> HourlySeries:
    base = {
        "start_utc": T0,
        "wind_mph": (20.0, 30.0, 40.0),
        "gust_mph": (30.0, 45.0, 60.0),
        "rain_in": (0.0, 0.10, 0.30),
        "showers_in": (0.0, 0.05, 0.10),
        "snowfall_in": (0.0, 0.0, 1.2),
    }
    return HourlySeries(**(base | overrides))


def test_weather_at_combines_interpolation_and_buckets():
    sample = weather_at(make_series(), at(1.5))

    assert sample.wind_mph == pytest.approx(35.0)
    assert sample.gust_mph == pytest.approx(52.5)
    assert sample.rain_in_hr == pytest.approx(0.40)  # rain + showers, 16:00 bucket
    assert sample.snow_in_hr == pytest.approx(1.2)


def test_null_showers_count_as_zero_but_null_rain_is_unknown():
    no_showers = weather_at(make_series(showers_in=(None, None, None)), at(1))
    no_rain = weather_at(make_series(rain_in=(None, None, None)), at(1))

    assert no_showers.rain_in_hr == pytest.approx(0.10)
    assert no_rain.rain_in_hr is None


def test_beyond_forecast_horizon_is_all_unknown():
    sample = weather_at(make_series(), at(10))

    assert sample == type(sample)(None, None, None, None)
    assert make_series().hours == 3


def test_rounded_sample_uses_display_precision_half_up():
    sample = WeatherSample(24.96, 30.04, 0.095, 0.449).rounded()

    assert sample == WeatherSample(25.0, 30.0, 0.10, 0.4)


def test_rounding_keeps_display_and_class_consistent():
    # 24.96 mph would print as "25.0 mph"; after rounding it is also classified at 25.0.
    from domain.risk import RiskLevel, classify_wind

    shown = WeatherSample(24.96, None, 0.0, 0.0).rounded().wind_mph
    assert shown == 25.0
    assert classify_wind(shown) is RiskLevel.MODERATE


def test_rounded_keeps_unknowns():
    assert WeatherSample(None, None, None, None).rounded() == WeatherSample(None, None, None, None)
