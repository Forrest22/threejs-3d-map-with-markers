// Elevation -> color ramp. Mechanism ported from mdiller/lowpoly-earth's
// ColorGradient (sorted stops, linear interpolation, clamped at both ends) —
// our visual reference for this whole feature — but with the palette
// re-tuned: GMT_globe's 2000-4000m band is a mustard gold (#D9A627) that would
// visually compete with this site's #fce200 markers on every mountain range,
// and its bright-cyan ocean fights the #050a14 background. These stops stay
// dark at sea level, brightest just above it (where hometown markers cluster),
// and desaturate toward pale on the way up — never yellow — so the markers
// stay the only saturated color in the scene.
//
// Two ramps, selected by the baked land flag (not by the sign of the
// elevation) — see build_terrain.py's mask/elevation reconciliation, which
// guarantees every land vertex is >=10m and every ocean vertex is <=-10m.

import * as THREE from 'three';

/** [elevationMetres, sRGBHex] pairs, strictly descending by elevation. */
export const TERRAIN_STOPS: ReadonlyArray<readonly [number, number]> = [
  [6000, 0xeef4ef], // snow / ice
  [4000, 0xc6cfc4], // bare rock
  [2500, 0x8aa07f], // alpine
  [1200, 0x4d8752], // highland
  [600, 0x2a8f47],
  [200, 0x00ba42], // --vg-green — populated lowlands, where markers live
  [10, 0x1e6b40], // coastal lowland
  [-10, 0x1d5a63], // continental shelf — the waterline, a hard step from land
  [-200, 0x17485c],
  [-1000, 0x123a52],
  [-3000, 0x0e2c42],
  [-6000, 0x0a2033],
  [-11000, 0x071829], // trench
];

function assertDescending(stops: ReadonlyArray<readonly [number, number]>): void {
  for (let i = 1; i < stops.length; i++) {
    if (stops[i][0] >= stops[i - 1][0]) {
      throw new Error(`TERRAIN_STOPS must be strictly descending by elevation (index ${i})`);
    }
  }
}
assertDescending(TERRAIN_STOPS);

function hexToSRGB01(hex: number): [number, number, number] {
  return [((hex >> 16) & 0xff) / 255, ((hex >> 8) & 0xff) / 255, (hex & 0xff) / 255];
}

// Memoized on integer metres — 81,920 face lookups draw from at most ~20k
// distinct int16 elevations baked into globe-terrain.bin, so the hit rate is
// high and this avoids repeating THREE.Color's sRGB->linear conversion.
const cache = new Map<number, [number, number, number]>();

/** Interpolated color for `metres` of elevation, written into `out` (linear
 * color space, ready to assign to a vertex-color BufferAttribute). Stops are
 * defined and interpolated in sRGB (so the hex literals above mean what a
 * color picker shows); the sRGB->linear conversion happens exactly once, on
 * the interpolated result — three.js's ColorManagement treats raw values
 * written into a `color` BufferAttribute as already-linear, so skipping this
 * conversion (or doing it before interpolating) produces a washed-out,
 * milky-looking globe. */
export function sampleTerrainColor(metres: number, out: THREE.Color): THREE.Color {
  const key = Math.round(metres);
  let linear = cache.get(key);
  if (!linear) {
    const rgb = interpolateSRGB(key);
    const c = new THREE.Color();
    c.setRGB(rgb[0], rgb[1], rgb[2], THREE.SRGBColorSpace);
    linear = [c.r, c.g, c.b];
    cache.set(key, linear);
  }
  out.r = linear[0];
  out.g = linear[1];
  out.b = linear[2];
  return out;
}

function interpolateSRGB(metres: number): [number, number, number] {
  const stops = TERRAIN_STOPS;
  if (metres >= stops[0][0]) return hexToSRGB01(stops[0][1]);
  const last = stops.length - 1;
  if (metres <= stops[last][0]) return hexToSRGB01(stops[last][1]);

  for (let i = 1; i <= last; i++) {
    if (metres >= stops[i][0]) {
      const hi = stops[i - 1]; // higher elevation, earlier in the descending array
      const lo = stops[i];
      const span = hi[0] - lo[0];
      const t = span === 0 ? 0 : (metres - lo[0]) / span;
      const hiRGB = hexToSRGB01(hi[1]);
      const loRGB = hexToSRGB01(lo[1]);
      return [
        loRGB[0] + (hiRGB[0] - loRGB[0]) * t,
        loRGB[1] + (hiRGB[1] - loRGB[1]) * t,
        loRGB[2] + (hiRGB[2] - loRGB[2]) * t,
      ];
    }
  }
  // Unreachable given the bounds checks above, but keeps the return type total.
  return hexToSRGB01(stops[last][1]);
}
