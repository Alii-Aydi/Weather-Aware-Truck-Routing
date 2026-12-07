"""Pins every rule decision in the README's "Rule interpretation" section."""

import pytest

from domain.risk import (
    RiskLevel,
    WindMetric,
    apply_load_rules,
    classify_checkpoint,
    classify_rain,
    classify_snow,
    classify_wind,
)

L, M, H, S, NT = (
    RiskLevel.LOW,
    RiskLevel.MODERATE,
    RiskLevel.HIGH,
    RiskLevel.SEVERE,
    RiskLevel.NO_TRAVEL,
)
EPS = 1e-9


@pytest.mark.parametrize(
    ("mph", "expected"),
    [
        (0, L),
        (24.999, L),
        (25, M),  # shared endpoint goes to the higher class
        (34, M),
        (34.6, M),  # "25-34" read as 25 <= w < 35
        (35 - EPS, M),
        (35, H),
        (44.99, H),
        (45, S),
        (54.99, S),
        (55, NT),
        (80, NT),
    ],
)
def test_wind_bands(mph, expected):
    assert classify_wind(mph) is expected


@pytest.mark.parametrize(
    ("in_hr", "expected"),
    [
        (0, L),
        (0.10 - EPS, L),
        (0.10, M),
        (0.25 - EPS, M),
        (0.25, H),
        (0.50 - EPS, H),
        (0.50, S),
        (1.00, S),  # next class is a strict "> 1.00", so 1.00 stays Severe
        (1.00 + EPS, NT),
        (3.0, NT),
    ],
)
def test_rain_bands(in_hr, expected):
    assert classify_rain(in_hr) is expected


@pytest.mark.parametrize(
    ("in_hr", "expected"),
    [
        (0, L),
        (0.5 - EPS, L),
        (0.5, M),
        (1.0 - EPS, M),
        (1.0, H),
        (2.0 - EPS, H),
        (2.0, S),
        (3.0, S),  # strict "> 3.0" for No Travel
        (3.0 + EPS, NT),
    ],
)
def test_snow_bands(in_hr, expected):
    assert classify_snow(in_hr) is expected


@pytest.mark.parametrize("classify", [classify_wind, classify_rain, classify_snow])
def test_negative_values_are_rejected(classify):
    with pytest.raises(ValueError, match="negative"):
        classify(-0.1)


@pytest.mark.parametrize(
    ("base", "load", "expected"),
    [
        (S, 30_000, S),  # exactly 30,000 is not "> 30,000"
        (S, 30_001, NT),
        (S, 0, S),
        (H, 40_000, H),  # exactly 40,000 is not escalated
        (H, 40_001, S),
        (H, 30_001, H),  # the 30k rule applies to Severe wind only
        (NT, 0, NT),  # >= 55 mph is No Travel for any load
        (M, 80_000, M),  # loads never escalate Low/Moderate
        (L, 80_000, L),
    ],
)
def test_load_rules(base, load, expected):
    assert apply_load_rules(base, load) is expected


def checkpoint(wind=0.0, rain=0.0, snow=0.0, load=0, gust=None, metric: WindMetric = "sustained"):
    return classify_checkpoint(
        wind_mph=wind,
        gust_mph=gust,
        rain_in_hr=rain,
        snow_in_hr=snow,
        load_lb=load,
        wind_metric=metric,
    )


def test_level_is_max_of_factors():
    result = checkpoint(wind=26, rain=0.3, snow=0.6)  # M, H, M

    assert result.level is H
    assert result.deciding == ("rain",)


def test_ties_keep_every_deciding_factor():
    result = checkpoint(wind=40, rain=0.3)  # wind H, rain H

    assert result.level is H
    assert result.deciding == ("wind", "rain")
    assert result.reason == "Wind 40.0 mph + Rain 0.30 in/hr → High"


def test_heavy_load_escalates_wind_and_explains_it():
    result = checkpoint(wind=38, load=42_000)

    assert result.level is S
    wind = result.factors[0]
    assert (wind.base_level, wind.level, wind.escalated) == (H, S, True)
    assert result.reason == "Wind 38.0 mph with 42,000 lb load (escalated from High) → Severe"


def test_escalated_wind_can_outrank_precipitation():
    result = checkpoint(wind=50, rain=0.6, load=30_001)  # wind S->NT, rain S

    assert result.level is NT
    assert result.deciding == ("wind",)


def test_low_reason_lists_all_conditions():
    assert checkpoint(wind=12.34).reason == ("Wind 12.3 mph, Rain 0.00 in/hr, Snow 0.0 in/hr → Low")


def test_gusts_are_informational_by_default():
    result = checkpoint(wind=20, gust=50)

    assert result.level is L
    assert [f.name for f in result.factors] == ["wind", "rain", "snow"]


def test_classify_on_gusts_option():
    result = checkpoint(wind=20, gust=50, load=35_000, metric="gust")

    assert result.level is NT
    assert result.deciding == ("gust",)
    assert result.reason.startswith("Gusts 50.0 mph with 35,000 lb load")


def test_missing_data_is_unknown_never_low():
    result = classify_checkpoint(
        wind_mph=None, gust_mph=None, rain_in_hr=0.0, snow_in_hr=0.0, load_lb=0
    )

    assert result.level is None
    assert result.missing == ("wind",)
    assert result.deciding == ()
    assert result.reason == "Unknown: no forecast for wind"


def test_partial_data_stays_unknown_even_if_known_factors_are_high():
    result = classify_checkpoint(
        wind_mph=40, gust_mph=None, rain_in_hr=None, snow_in_hr=0.0, load_lb=0
    )

    assert result.level is None


def test_partial_data_that_already_reaches_no_travel_is_definitive():
    result = classify_checkpoint(
        wind_mph=60, gust_mph=None, rain_in_hr=None, snow_in_hr=None, load_lb=0
    )

    assert result.level is NT
    assert result.missing == ("rain", "snow")


@pytest.mark.parametrize("load", [-1, 80_001])
def test_load_out_of_range_is_rejected(load):
    with pytest.raises(ValueError, match="load"):
        checkpoint(load=load)


def test_labels():
    assert [level.label for level in RiskLevel] == [
        "Low",
        "Moderate",
        "High",
        "Severe",
        "No Travel",
    ]


def test_low_has_no_deciding_factor():
    assert checkpoint(wind=10).deciding == ()
