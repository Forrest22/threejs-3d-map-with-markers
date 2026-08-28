"""Index math and windowed sampling for worldgen/etopo5.py. The pure index math
runs everywhere; the real-file checks are skipped unless the ETOPO5 download is
already cached (worldgen/sources/ is gitignored, so CI won't have it) — those
are the tests that actually pin the format if NOAA ever changes it upstream."""

import pytest

from worldgen import etopo5, sources


def test_rc_corners():
    assert etopo5.rc(90, 0) == (0, 0)
    assert etopo5.rc(-90, 0) == (2159, 0)


def test_rc_longitude_wrap():
    # 359.99...deg and -0.01deg should land in the same column near the seam.
    row_a, col_a = etopo5.rc(0, -1)
    assert (row_a, col_a) == (1080, 4308)
    row_b, col_b = etopo5.rc(0, 359)
    assert col_b == 4308
    row_c, col_c = etopo5.rc(0, 360)
    assert col_c == 0


def test_rc_pole_clamping():
    # Latitudes past +/-90 (shouldn't occur from real vertices, but must not
    # index out of bounds) clamp to the first/last row rather than raising.
    assert etopo5.rc(95, 0)[0] == 0
    assert etopo5.rc(-95, 0)[0] == etopo5.ROWS - 1


@pytest.mark.skipif(not sources.ETOPO5_FILE.exists(), reason="ETOPO5.DAT not downloaded")
class TestRealData:
    @pytest.fixture(scope="class")
    def grid(self):
        return etopo5.load_grid(sources.ETOPO5_FILE)

    # Verified live against the real file before this pipeline was built.
    @pytest.mark.parametrize(
        "lat,lng,expected",
        [
            (27.99, 86.925, 6096),  # Everest
            (39.74, -104.99, 1658),  # Denver
            (-75.0, 0.0, 2652),  # Antarctica
            (25.0, -40.0, -4969),  # Mid-Atlantic ridge
            (44.26, -72.58, 282),  # Vermont
        ],
    )
    def test_known_samples(self, grid, lat, lng, expected):
        row, col = etopo5.rc(lat, lng)
        assert int(grid[row, col]) == expected

    def test_sample_window_saturates_near_poles(self, grid):
        mean, peak = etopo5.sample_window(grid, 89.5, 0.0, 0.54)
        # Should not raise and should return a finite, sane elevation.
        assert -12000 < mean < 9000
        assert -12000 < peak < 9000
