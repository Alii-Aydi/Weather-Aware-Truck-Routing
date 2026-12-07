import pytest

from domain.eta import (
    BREAK_DURATION_S,
    HOUR_S,
    OFF_DUTY_DURATION_S,
    DriveTimeProfile,
    schedule,
)

H = HOUR_S


class TestDriveTimeProfile:
    def test_piecewise_linear_from_guidance(self):
        # 10 km of city in 15 min, then 90 km of highway in 60 min.
        profile = DriveTimeProfile.from_points([(10_000, 900)], total_m=100_000, total_s=4_500)

        assert profile.time_at(0) == 0
        assert profile.time_at(5_000) == pytest.approx(450)
        assert profile.time_at(10_000) == pytest.approx(900)
        assert profile.time_at(55_000) == pytest.approx(2_700)
        assert profile.time_at(100_000) == pytest.approx(4_500)

    def test_inverse_lookup(self):
        profile = DriveTimeProfile.from_points([(10_000, 900)], total_m=100_000, total_s=4_500)

        assert profile.offset_at(450) == pytest.approx(5_000)
        assert profile.offset_at(2_700) == pytest.approx(55_000)
        assert profile.offset_at(99_999) == 100_000

    def test_clamps_outside_the_route(self):
        profile = DriveTimeProfile.linear(1_000, 100)

        assert profile.time_at(-5) == 0
        assert profile.time_at(5_000) == 100

    def test_cleans_noisy_guidance(self):
        points = [
            (50_000, 2_000),
            (20_000, 1_200),
            (20_000, 1_000),  # duplicate offset: keep the later time
            (30_000, 900),  # time going backwards: forced monotonic
            (-5, 10),  # outside the route: dropped
            (200_000, 10),  # outside the route: dropped
        ]
        profile = DriveTimeProfile.from_points(points, total_m=100_000, total_s=4_000)

        assert profile.offsets_m == (0, 20_000, 30_000, 50_000, 100_000)
        assert profile.times_s == (0, 1_200, 1_200, 2_000, 4_000)

    def test_linear_fallback(self):
        profile = DriveTimeProfile.linear(total_m=160_000, total_s=2 * H)

        assert profile.time_at(80_000) == pytest.approx(H)
        assert (profile.total_m, profile.total_s) == (160_000, 2 * H)


def linear_schedule(hours: float, *, hos: bool = True):
    # 100 km/h: offset in km equals driving minutes * 100/60
    return schedule(DriveTimeProfile.linear(hours * 100_000, hours * H), hos=hos)


def test_short_trip_needs_no_breaks():
    plan = linear_schedule(7)

    assert plan.stops == ()
    assert plan.total_elapsed_s == 7 * H


def test_exactly_eight_hours_needs_no_break():
    assert linear_schedule(8).stops == ()


def test_nine_hours_gets_one_30_minute_break_at_eight_hours():
    plan = linear_schedule(9)

    assert [s.kind for s in plan.stops] == ["break_30m"]
    stop = plan.stops[0]
    assert (stop.drive_s, stop.start_s, stop.duration_s) == (8 * H, 8 * H, BREAK_DURATION_S)
    assert stop.offset_m == pytest.approx(800_000)
    assert plan.total_elapsed_s == 9.5 * H


def test_exactly_eleven_hours_gets_a_break_but_no_rest():
    assert [s.kind for s in linear_schedule(11).stops] == ["break_30m"]


def test_twenty_hours_gets_break_rest_break_with_shifted_times():
    plan = linear_schedule(20)

    assert [s.kind for s in plan.stops] == ["break_30m", "off_duty_10h", "break_30m"]
    assert [s.drive_s / H for s in plan.stops] == [8, 11, 19]
    # elapsed start = driving so far + earlier stops
    assert [s.start_s / H for s in plan.stops] == [8, 11.5, 29.5]
    assert plan.stops[1].duration_s == OFF_DUTY_DURATION_S
    assert plan.total_elapsed_s == pytest.approx((20 + 0.5 + 10 + 0.5) * H)


def test_rest_resets_both_counters():
    # 31 h of driving: two full 11 h shifts (break at 8 h, rest at 11 h), then 9 h -> one break.
    plan = linear_schedule(31)

    assert [s.kind for s in plan.stops] == ["break_30m", "off_duty_10h"] * 2 + ["break_30m"]
    assert [s.drive_s / H for s in plan.stops] == [8, 11, 19, 22, 30]


def test_last_shift_ending_exactly_at_eight_hours_needs_no_break():
    kinds = [s.kind for s in linear_schedule(30).stops]
    assert kinds == ["break_30m", "off_duty_10h"] * 2


def test_arrival_eta_at_a_checkpoint_includes_earlier_stops():
    plan = linear_schedule(20)

    assert plan.elapsed_at(500_000) == pytest.approx(5 * H)  # before any stop
    assert plan.elapsed_at(900_000) == pytest.approx(9.5 * H)  # after the first break
    assert plan.elapsed_at(1_500_000) == pytest.approx(25.5 * H)  # after break + rest
    assert plan.elapsed_at(2_000_000) == pytest.approx(31 * H)


def test_eta_at_a_stop_location_is_arrival_before_the_stop():
    plan = linear_schedule(9)

    assert plan.elapsed_at(plan.stops[0].offset_m) == pytest.approx(8 * H)


def test_hos_disabled_means_driving_time_only():
    plan = linear_schedule(20, hos=False)

    assert plan.stops == ()
    assert plan.total_elapsed_s == plan.total_drive_s == 20 * H


def test_knots_hold_position_during_stops():
    plan = linear_schedule(9)

    assert plan.knots() == [
        (0, 0),
        (8 * H, pytest.approx(800_000)),
        (8.5 * H, pytest.approx(800_000)),
        (9.5 * H, 900_000),
    ]
