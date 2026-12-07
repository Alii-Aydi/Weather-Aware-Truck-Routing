import pytest

from domain.recommend import (
    RouteScore,
    format_duration,
    format_miles,
    rank_routes,
    risk_totals,
)
from domain.risk import RiskLevel

MIN = 60


def route(
    key, *, nt=0.0, sev=0.0, high=0.0, avg: float | None = 0.5, minutes: float = 600, unknown=0.0
):
    return RouteScore(
        key=key,
        label=f"Route {key}",
        no_travel_mi=nt,
        severe_mi=sev,
        high_mi=high,
        avg_risk=avg,
        travel_time_s=minutes * MIN,
        unknown_mi=unknown,
    )


def test_no_travel_miles_decide_first():
    ranking = rank_routes([route("A", nt=3, minutes=500), route("B", sev=200, high=300, avg=2.5)])

    assert ranking.recommended.key == "B"
    assert ranking.rationale.criterion == "no_travel"
    assert ranking.rationale.text == "Route B: 0 No-Travel miles vs 3 on Route A"


def test_severe_miles_decide_when_no_travel_ties():
    ranking = rank_routes([route("A", sev=34, minutes=500), route("B", high=90, avg=1.9)])

    assert ranking.recommended.key == "B"
    assert ranking.rationale.criterion == "severe"
    assert ranking.rationale.text == "Route B: 0 Severe miles vs 34 on Route A"


def test_high_miles_decide_when_severe_ties():
    ranking = rank_routes([route("A", sev=5, high=40.5), route("B", sev=5, high=12.25, avg=3)])

    assert ranking.recommended.key == "B"
    assert ranking.rationale.criterion == "high"
    assert ranking.rationale.text == "Route B: 12.3 High-risk miles vs 40.5 on Route A"


def test_average_risk_decides_when_miles_tie():
    ranking = rank_routes([route("A", avg=0.8, minutes=400), route("B", avg=0.42)])

    assert ranking.recommended.key == "B"
    assert ranking.rationale.criterion == "avg_risk"
    assert ranking.rationale.text == "Route B: lower average risk (0.42 vs 0.80 on Route A)"


def test_travel_time_breaks_a_risk_tie():
    ranking = rank_routes([route("A", minutes=618), route("B", minutes=600)])

    assert ranking.recommended.key == "B"
    assert ranking.rationale.criterion == "travel_time"
    assert ranking.rationale.text == "Same risk as Route A; Route B is 18 min faster"
    assert ranking.extra_time_vs_fastest_s == 0


def test_float_noise_does_not_override_a_later_criterion():
    # 0.04 mi of severe weather and 0.004 avg risk are float noise, not a reason to pick a
    # route that is an hour slower.
    noisy = route("A", sev=0.04, avg=0.502, minutes=600)
    slow = route("B", sev=0.0, avg=0.498, minutes=660)

    ranking = rank_routes([slow, noisy])

    assert ranking.recommended.key == "A"
    assert ranking.rationale.criterion == "travel_time"


def test_exact_tie_keeps_provider_order():
    ranking = rank_routes([route("A"), route("B")])

    assert [s.key for s in ranking.ranked] == ["A", "B"]
    assert ranking.rationale.criterion == "tie"


def test_sub_minute_time_win_is_not_reported_as_zero_minutes():
    ranking = rank_routes([route("A", minutes=600), route("B", minutes=600 - 20 / MIN)])

    assert ranking.recommended.key == "B"
    assert ranking.rationale.text == "Same risk as Route A; Route B is slightly faster"


def test_unforecast_miles_outrank_known_severe_miles():
    # A failed forecast batch must not make a route look safe: its gaps would otherwise add no
    # Severe miles and beat a route whose Severe miles we actually measured.
    ranking = rank_routes([route("C", unknown=50, minutes=500), route("A", sev=12, avg=1.2)])

    assert ranking.recommended.key == "A"
    assert ranking.rationale.criterion == "unknown"
    assert ranking.rationale.text == "Route A: 0 unforecast miles vs 50 on Route C"


def test_no_travel_miles_still_outrank_unforecast_miles():
    ranking = rank_routes([route("A", nt=3), route("B", unknown=50)])

    assert ranking.recommended.key == "B"
    assert ranking.rationale.criterion == "no_travel"


def test_route_without_any_forecast_ranks_after_known_routes():
    ranking = rank_routes([route("A", avg=None, minutes=300), route("B", avg=3.9)])

    assert ranking.recommended.key == "B"
    assert ranking.rationale.text == "Route B: lower average risk (3.90 vs no data on Route A)"


def test_safer_route_reports_its_time_cost():
    ranking = rank_routes(
        [route("A", sev=10, minutes=600), route("B", minutes=618), route("C", minutes=700)]
    )

    assert ranking.recommended.key == "B"
    assert ranking.fastest_key == "A"
    assert ranking.extra_time_vs_fastest_s == 18 * MIN


def test_every_loser_gets_its_own_reason():
    ranking = rank_routes([route("A", sev=10), route("B"), route("C", minutes=700)])

    assert ranking.versus == {
        "C": ranking.versus["C"],
        "A": ranking.versus["A"],
    }
    assert ranking.versus["A"].criterion == "severe"
    assert ranking.versus["C"].criterion == "travel_time"
    assert ranking.versus["C"].text == "Same risk as Route C; Route B is 1 h 40 min faster"


def test_all_routes_with_no_travel_still_rank_but_flag_no_safe_route():
    ranking = rank_routes([route("A", nt=40), route("B", nt=12)])

    assert ranking.no_safe_route is True
    assert ranking.recommended.key == "B"


def test_one_safe_route_clears_the_banner():
    assert rank_routes([route("A", nt=40), route("B")]).no_safe_route is False


def test_single_route():
    ranking = rank_routes([route("A")])

    assert ranking.rationale.criterion == "only_route"
    assert ranking.rationale.text == "Route A is the only route found"
    assert ranking.versus == {}


def test_empty_input_is_rejected():
    with pytest.raises(ValueError, match="at least one"):
        rank_routes([])


@pytest.mark.parametrize(
    ("miles", "text"), [(0, "0"), (34, "34"), (12.25, "12.3"), (12.24, "12.2"), (0.05, "0.1")]
)
def test_format_miles(miles, text):
    assert format_miles(miles) == text


@pytest.mark.parametrize(
    ("seconds", "text"), [(0, "0 min"), (18 * MIN, "18 min"), (65 * MIN, "1 h 05 min")]
)
def test_format_duration(seconds, text):
    assert format_duration(seconds) == text


def test_risk_totals_weight_levels_by_owned_miles():
    levels = [RiskLevel.LOW, RiskLevel.HIGH, RiskLevel.SEVERE, None, RiskLevel.NO_TRAVEL]
    owned = [12.5, 25.0, 25.0, 25.0, 12.5]

    totals = risk_totals(levels, owned)

    assert (totals.no_travel_mi, totals.severe_mi, totals.high_mi) == (12.5, 25.0, 25.0)
    assert totals.unknown_mi == 25.0
    # (0*12.5 + 2*25 + 3*25 + 4*12.5) / 75 known miles
    assert totals.avg_risk == pytest.approx(175 / 75)
    assert totals.max_level is RiskLevel.NO_TRAVEL


def test_risk_totals_without_any_data():
    totals = risk_totals([None, None], [10.0, 10.0])

    assert totals.avg_risk is None
    assert totals.max_level is None
    assert totals.unknown_mi == 20.0


def test_risk_totals_require_matching_lengths():
    with pytest.raises(ValueError, match="zip"):
        risk_totals([RiskLevel.LOW], [1.0, 2.0])
