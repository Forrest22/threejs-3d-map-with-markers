"""worldgen/landmask.py: land/ocean classification against Natural Earth
polygons. Synthetic-polygon tests run everywhere; real-data checks are skipped
unless the source download is already cached (worldgen/sources/ is gitignored)."""

import numpy as np
import pytest
from shapely.geometry import Polygon

from worldgen import landmask, sources


def test_square_with_hole():
    # A 2x2 square land mass (x,y in [0,2]) with a 1x1 hole in the middle.
    outer = [(0, 0), (2, 0), (2, 2), (0, 2)]
    hole = [(0.5, 0.5), (1.5, 0.5), (1.5, 1.5), (0.5, 1.5)]
    square = Polygon(outer, holes=[hole])

    lats = np.array([0.2, 1.0, 5.0])  # on land, in the hole, far away
    lngs = np.array([1.0, 1.0, 5.0])

    mask = landmask.land_mask([square], lats, lngs)
    assert list(mask) == [True, False, False]


@pytest.mark.skipif(not sources.NE_LAND_FILE.exists(), reason="ne_110m_land.geojson not downloaded")
class TestRealData:
    @pytest.fixture(scope="class")
    def polygons(self):
        return landmask.load_land_polygons(sources.NE_LAND_FILE)

    def test_known_points(self, polygons):
        lats = np.array([39.74, 0.0, -80.0, 42.0])
        lngs = np.array([-104.99, -140.0, 0.0, 50.0])
        # Denver (land), mid-Pacific (ocean), Antarctica (land), Caspian Sea (ocean — the hole)
        expected = [True, False, True, False]
        mask = landmask.land_mask(polygons, lats, lngs)
        assert list(mask) == expected
