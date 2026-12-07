import itertools
import math

import pytest

from domain.geo import (
    METERS_PER_MILE,
    bbox,
    cumulative_distances_m,
    decode_polyline,
    encode_polyline,
    haversine_m,
    interpolate_along,
    lat_to_mercator_y,
    mercator_y_to_lat,
    miles_to_m,
    overlap_fraction,
    owned_lengths_m,
    perpendicular_points,
    rescale,
    sample_offsets_m,
    simplify,
)

DALLAS = (32.7767, -96.7970)
DENVER = (39.7392, -104.9903)


def test_haversine_known_distance():
    # Dallas -> Denver great-circle distance is ~1,065 km.
    assert haversine_m(DALLAS, DENVER) == pytest.approx(1_065_000, rel=0.005)


def test_haversine_one_degree_of_latitude():
    assert haversine_m((0, 0), (1, 0)) == pytest.approx(111_195, rel=1e-4)


def test_haversine_is_zero_for_same_point():
    assert haversine_m(DENVER, DENVER) == 0


def test_cumulative_distances_and_rescale():
    points = [(0, 0), (0, 1), (0, 2)]
    cumulative = cumulative_distances_m(points)

    assert cumulative[0] == 0
    assert cumulative[1] == pytest.approx(cumulative[2] / 2)

    scaled = rescale(cumulative, 250_000)
    assert scaled[-1] == pytest.approx(250_000)
    assert scaled[1] == pytest.approx(125_000)


def test_rescale_degenerate_polyline():
    assert rescale([0.0, 0.0], 100) == [0.0, 0.0]


def test_interpolate_along_midpoint_and_clamping():
    points = [(0.0, 0.0), (0.0, 1.0), (1.0, 1.0)]
    cumulative = [0.0, 100.0, 200.0]

    assert interpolate_along(points, cumulative, 50) == (0.0, 0.5)
    assert interpolate_along(points, cumulative, 100) == (0.0, 1.0)
    assert interpolate_along(points, cumulative, 150) == (0.5, 1.0)
    assert interpolate_along(points, cumulative, -10) == points[0]
    assert interpolate_along(points, cumulative, 999) == points[-1]


def test_interpolate_along_skips_zero_length_segments():
    points = [(0.0, 0.0), (0.0, 0.0), (0.0, 1.0)]
    assert interpolate_along(points, [0.0, 0.0, 10.0], 5) == (0.0, 0.5)


@pytest.mark.parametrize("interval_mi", [10, 25, 50])
def test_sample_offsets_include_both_ends(interval_mi):
    total = miles_to_m(123.4)
    offsets = sample_offsets_m(total, miles_to_m(interval_mi))

    assert offsets[0] == 0
    assert offsets[-1] == total
    gaps = [b - a for a, b in itertools.pairwise(offsets)]
    assert all(g == pytest.approx(miles_to_m(interval_mi)) for g in gaps[:-1])
    assert 0 < gaps[-1] <= miles_to_m(interval_mi)
    assert len(offsets) == math.floor(123.4 / interval_mi) + 2


def test_sample_offsets_exact_multiple_has_no_duplicate_destination():
    offsets = sample_offsets_m(miles_to_m(100), miles_to_m(25))

    assert [round(o / METERS_PER_MILE, 6) for o in offsets] == [0, 25, 50, 75, 100]


def test_sample_offsets_short_route_is_origin_and_destination():
    assert sample_offsets_m(5_000, miles_to_m(25)) == [0, 5_000]


def test_sample_offsets_zero_length_and_bad_interval():
    assert sample_offsets_m(0, 100) == [0.0]
    with pytest.raises(ValueError, match="positive"):
        sample_offsets_m(1_000, 0)


@pytest.mark.parametrize(
    ("total_mi", "interval_mi"), [(123.4, 10), (987.65, 25), (51, 50), (3, 50)]
)
def test_owned_lengths_sum_to_route_length(total_mi, interval_mi):
    total = miles_to_m(total_mi)
    offsets = sample_offsets_m(total, miles_to_m(interval_mi))
    owned = owned_lengths_m(offsets, total)

    assert len(owned) == len(offsets)
    assert math.fsum(owned) == pytest.approx(total, rel=1e-12)
    assert all(o >= 0 for o in owned)


def test_owned_lengths_split_halfway_between_neighbours():
    # checkpoints at 0, 25, 50, 60 mi -> owned 12.5, 25, 17.5, 5
    owned = owned_lengths_m([0, 25, 50, 60], 60)
    assert owned == [12.5, 25, 17.5, 5]


def test_owned_lengths_single_checkpoint():
    assert owned_lengths_m([0.0], 0.0) == [0.0]


def test_simplify_keeps_ends_and_drops_collinear_points():
    line = [(0.0, i / 100) for i in range(101)]  # straight line along the equator

    assert simplify(line, tolerance_m=1) == [line[0], line[-1]]


def test_simplify_keeps_real_corners():
    corner = [(0.0, 0.0), (0.0, 0.5), (0.0, 1.0), (0.5, 1.0), (1.0, 1.0)]

    assert simplify(corner, tolerance_m=100) == [(0.0, 0.0), (0.0, 1.0), (1.0, 1.0)]


def test_simplify_respects_tolerance_in_meters():
    # A 50 m bump in the middle of a 2 km segment survives a 10 m tolerance but not a 100 m one.
    bump = 50 / 111_195  # degrees of latitude
    line = [(0.0, 0.0), (bump, 0.009), (0.0, 0.018)]

    assert len(simplify(line, tolerance_m=10)) == 3
    assert len(simplify(line, tolerance_m=100)) == 2


def test_simplify_short_input_is_unchanged():
    assert simplify([(1.0, 2.0), (3.0, 4.0)], 10) == [(1.0, 2.0), (3.0, 4.0)]


def test_polyline_reference_vector():
    # Example from Google's encoded polyline algorithm documentation.
    points = [(38.5, -120.2), (40.7, -120.95), (43.252, -126.453)]
    encoded = "_p~iF~ps|U_ulLnnqC_mqNvxq`@"

    assert encode_polyline(points) == encoded
    assert decode_polyline(encoded) == points


def test_polyline_round_trip():
    points = [DALLAS, (35.2220, -101.8313), DENVER, (-33.8688, 151.2093)]
    decoded = decode_polyline(encode_polyline(points))

    for (lat1, lon1), (lat2, lon2) in zip(points, decoded, strict=True):
        assert lat1 == pytest.approx(lat2, abs=1e-5)
        assert lon1 == pytest.approx(lon2, abs=1e-5)


def test_bbox():
    assert bbox([DALLAS, DENVER]) == (32.7767, -104.9903, 39.7392, -96.7970)


@pytest.mark.parametrize("lat", [-60.0, 0.0, 32.7767, 45.0, 70.0])
def test_mercator_round_trip(lat):
    assert mercator_y_to_lat(lat_to_mercator_y(lat)) == pytest.approx(lat)


def test_overlap_fraction_identical_disjoint_and_partial():
    road = [(30.0, -100 + i * 0.001) for i in range(1_000)]  # ~95 km east-west
    parallel_far = [(30.5, lon) for _, lon in road]  # 55 km north
    half = road[:500]

    assert overlap_fraction(road, road) == 1.0
    assert overlap_fraction(road, parallel_far) == 0.0
    assert overlap_fraction(half, road) == 1.0  # all of `half` is on `road`
    assert overlap_fraction(road, half) == pytest.approx(0.5, abs=0.01)  # asymmetric


def test_overlap_tolerates_carriageway_offsets():
    road = [(30.0, -100 + i * 0.001) for i in range(200)]
    other_side = [(30.0003, lon) for _, lon in road]  # ~33 m away: same highway

    assert overlap_fraction(road, other_side) == 1.0


def test_overlap_of_empty_input():
    assert overlap_fraction([], [(0.0, 0.0)]) == 0.0


def test_perpendicular_points_are_symmetric_and_off_the_line():
    left, right = perpendicular_points((30.0, -100.0), (30.0, -90.0), 0.2)  # due east

    assert left[0] > 30 > right[0]  # left of an eastbound line is north
    assert left[1] == pytest.approx(-95.0)
    assert right[1] == pytest.approx(-95.0)
    mid = (30.0, -95.0)
    length = haversine_m((30.0, -100.0), (30.0, -90.0))
    assert haversine_m(mid, left) == pytest.approx(0.2 * length, rel=0.01)
    assert haversine_m(mid, right) == pytest.approx(0.2 * length, rel=0.01)
