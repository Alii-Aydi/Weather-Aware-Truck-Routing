import itertools

import pytest

from domain.corridor import NO_DATA, Grid, corridor_grid, quantize, resample
from domain.geo import haversine_m, miles_to_m

BUFFER = miles_to_m(30)
# A straight-ish 500 km east-west route at 35 N.
ROUTE = [(35.0, -100.0 + i * 0.05) for i in range(111)]


def test_resample_spacing_and_ends():
    points = resample(ROUTE, 10_000)

    assert points[0] == ROUTE[0]
    assert points[-1] == ROUTE[-1]
    gaps = [haversine_m(a, b) for a, b in itertools.pairwise(points)]
    assert max(gaps) <= 10_000 + 1


def test_grid_respects_the_budget_and_masks_far_cells():
    grid = corridor_grid([ROUTE], BUFFER, max_inside=300)

    inside = grid.inside
    assert 0 < len(inside) <= 300
    assert len(grid.mask) == grid.nx * grid.ny
    for i in range(len(grid.mask)):
        center = grid.center(i)
        nearest = min(haversine_m(center, p) for p in resample(ROUTE, 2_000))
        if grid.mask[i]:
            assert nearest <= BUFFER + 2_000  # inside: within the buffer of the route
        else:
            assert nearest > BUFFER - 2_000  # masked: outside it


def test_tighter_budget_picks_a_coarser_step():
    fine = corridor_grid([ROUTE], BUFFER, max_inside=1_000)
    coarse = corridor_grid([ROUTE], BUFFER, max_inside=50)

    assert coarse.step > fine.step
    assert len(coarse.inside) <= 50


def test_grid_lines_sit_on_multiples_of_the_step():
    grid = corridor_grid([ROUTE], BUFFER)

    assert grid.west / grid.step == pytest.approx(round(grid.west / grid.step))
    assert grid.north / grid.step == pytest.approx(round(grid.north / grid.step))


def test_grid_covers_the_buffered_route():
    grid = corridor_grid([ROUTE], BUFFER)

    assert grid.north >= 35.0 + BUFFER / 111_195 - grid.step
    assert grid.south <= 35.0 - BUFFER / 111_195 + grid.step
    assert grid.west <= -100.0
    assert grid.east >= ROUTE[-1][1]


def test_rows_run_north_to_south():
    grid = Grid(west=-100.0, north=40.0, step=0.5, nx=3, ny=2, mask=(True,) * 6)

    assert grid.center(0) == (40.0, -100.0)
    assert grid.center(2) == (40.0, -99.0)
    assert grid.center(3) == (39.5, -100.0)
    assert (grid.east, grid.south) == (-99.0, 39.5)


def test_multiple_routes_share_one_grid():
    north_route = [(36.0, lon) for _, lon in ROUTE]
    grid = corridor_grid([ROUTE, north_route], BUFFER, max_inside=10_000, steps=(0.25,))

    def inside_at(lat):
        row = round((grid.north - lat) / grid.step)
        return any(grid.mask[row * grid.nx : (row + 1) * grid.nx])

    assert inside_at(35.0)
    assert inside_at(36.0)


@pytest.mark.parametrize(
    ("value", "scale", "encoded"),
    [
        (None, 1, NO_DATA),
        (0.0, 100, 0),
        (0.123, 100, 12),
        (3.0, 100, 254),
        (37.6, 1, 38),
        (-1, 1, 0),
    ],
)
def test_quantize(value, scale, encoded):
    assert quantize(value, scale) == encoded
