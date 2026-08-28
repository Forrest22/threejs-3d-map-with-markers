import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { latLngToVec3 } from '../lib/geo';
import type { Cluster } from '../lib/cluster';
import { HometownMarkers } from './HometownMarkers';

const POLE_HEIGHT = 0.016;
const MARKER_EMBED = 0.002;
const POLE_TILT_RAD = THREE.MathUtils.degToRad(22);

function scaleForCount(count: number): number {
  return 1 + Math.log(count) * 0.4;
}

function poleHeightForCount(count: number): number {
  return POLE_HEIGHT * scaleForCount(count);
}

function makeCluster(overrides: Partial<Cluster> = {}): Cluster {
  return {
    lat: 44.48,
    lng: -73.21,
    title: 'Burlington, VT',
    slug: 'burlington-vt',
    count: 1,
    locations: [],
    ...overrides,
  };
}

/** Local-space (pre-quaternion) height of a pole mesh, via its bounding box. */
function localHeight(mesh: THREE.Mesh): number {
  mesh.geometry.computeBoundingBox();
  const box = mesh.geometry.boundingBox!;
  return box.max.y - box.min.y;
}

function worldPositionOf(object: THREE.Object3D): THREE.Vector3 {
  object.updateWorldMatrix(true, false);
  const out = new THREE.Vector3();
  object.getWorldPosition(out);
  return out;
}

/** Every marker contributes two raycastable objects (pole + flag), in the
 * order build() pushes them — see getMeshes()'s doc comment. */
function polesAndFlags(markers: HometownMarkers): { poles: THREE.Mesh[]; flags: THREE.Mesh[] } {
  const meshes = markers.getMeshes();
  const half = meshes.length / 2;
  return {
    poles: meshes.slice(0, half) as THREE.Mesh[],
    flags: meshes.slice(half) as THREE.Mesh[],
  };
}

describe('HometownMarkers.build', () => {
  it('produces a pole and a flag per cluster, both addressable via getCluster/getIndexOf', () => {
    const clusters = [makeCluster(), makeCluster({ title: 'Boston, MA', lat: 42.36, lng: -71.06 })];
    const markers = new HometownMarkers();
    markers.build(clusters, () => 1.0);

    const meshes = markers.getMeshes();
    expect(meshes).toHaveLength(4); // 2 poles + 2 flags
    const { poles, flags } = polesAndFlags(markers);
    expect(markers.getCluster(poles[0])?.title).toBe(clusters[0].title);
    expect(markers.getCluster(flags[0])?.title).toBe(clusters[0].title);
    expect(markers.getCluster(poles[1])?.title).toBe(clusters[1].title);
    expect(markers.getIndexOf(poles[0])).toBe(0);
    expect(markers.getIndexOf(flags[0])).toBe(0);
    expect(markers.getIndexOf(poles[1])).toBe(1);
    expect(markers.getClusterAt(1)?.title).toBe(clusters[1].title);
  });

  it('parents the flag to its pole, not to the group directly', () => {
    const markers = new HometownMarkers();
    markers.build([makeCluster()], () => 1.0);

    const { poles, flags } = polesAndFlags(markers);
    expect(flags[0].parent).toBe(poles[0]);
  });

  it('uses a flat-shaded white pole by default, not a saturated color', () => {
    const markers = new HometownMarkers();
    markers.build([makeCluster()], () => 1.0);

    const { poles } = polesAndFlags(markers);
    const material = poles[0].material as THREE.MeshLambertMaterial;
    expect(material.flatShading).toBe(true);
    expect(material.color.getHex()).toBe(0xffffff);
    expect(material.color.getHex()).not.toBe(0x2ea8ff); // not the selected blue either
  });

  it('gives the flag a real box geometry (not a paper-thin plane)', () => {
    const markers = new HometownMarkers();
    markers.build([makeCluster()], () => 1.0);

    const { flags } = polesAndFlags(markers);
    // THREE.BoxGeometry: 4 vertices per face × 6 faces, 6 indices per face.
    expect(flags[0].geometry.attributes.position.count).toBe(24);
    expect(flags[0].geometry.index?.count).toBe(36);
  });

  it('gives only the front/back (crest) faces a texture, on both map and emissiveMap', () => {
    const markers = new HometownMarkers();
    markers.build([makeCluster()], () => 1.0);

    const { flags } = polesAndFlags(markers);
    const materials = flags[0].material as THREE.MeshLambertMaterial[];
    expect(materials).toHaveLength(6); // BoxGeometry's 6 default face groups
    // Groups 0-3 are the plain edges; 4 and 5 (front, back) carry the crest.
    for (const edge of materials.slice(0, 4)) {
      expect(edge.map).toBeNull();
    }
    for (const crest of materials.slice(4)) {
      expect(crest.map).not.toBeNull();
      expect(crest.emissiveMap).not.toBeNull();
    }
  });

  it("gives the flag's edges a constant fabric color, not white or the crest texture", () => {
    const markers = new HometownMarkers();
    markers.build([makeCluster()], () => 1.0);

    const { flags } = polesAndFlags(markers);
    const materials = flags[0].material as THREE.MeshLambertMaterial[];
    expect(materials[0].color.getHexString()).toBe('fff8eb');
  });

  it("orients each pole's local +X east, leaning local +Y toward true north by POLE_TILT_RAD", () => {
    const cluster = makeCluster({ lat: 0, lng: 0 });
    const markers = new HometownMarkers();
    markers.build([cluster], () => 1.0);

    const { poles } = polesAndFlags(markers);
    const pole = poles[0];
    const n = latLngToVec3(cluster.lat, cluster.lng, 1).normalize();

    // East at lat 0/lng 0, under latLngToVec3's convention, is -Z (verified
    // by nudging lng and observing which way n moves — see the comment in
    // HometownMarkers.ts). rotateX(-POLE_TILT_RAD) rotates about this same
    // axis, so it's untouched by the tilt.
    const east = new THREE.Vector3(1, 0, 0).applyQuaternion(pole.quaternion);
    expect(east.x).toBeCloseTo(0, 9);
    expect(east.y).toBeCloseTo(0, 9);
    expect(east.z).toBeCloseTo(-1, 9);

    // Local +Y is no longer exactly n — it's n leaned toward true north
    // (world +Y, since the north pole sits at world +Y under latLngToVec3's
    // convention) by POLE_TILT_RAD. HometownMarkers.ts leans north via
    // rotateX(-POLE_TILT_RAD), i.e. toward -southish where
    // southish = cross(east, n) = (0,-1,0) here — so toward (0,1,0).
    const north = new THREE.Vector3(0, 1, 0);
    const expectedUp = n.clone().multiplyScalar(Math.cos(POLE_TILT_RAD)).addScaledVector(
      north,
      Math.sin(POLE_TILT_RAD),
    );
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(pole.quaternion);
    expect(up.x).toBeCloseTo(expectedUp.x, 9);
    expect(up.y).toBeCloseTo(expectedUp.y, 9);
    expect(up.z).toBeCloseTo(expectedUp.z, 9);
    // And confirm it really did move off the untilted normal, i.e. the
    // tilt is actually being applied (not a no-op), toward north (+Y).
    expect(up.y).toBeGreaterThan(n.y);

    // Position (the pole's planted base point) is unaffected by rotation —
    // still anchored radially, only the pole's lean comes off that point.
    const posDir = pole.position.clone().normalize();
    expect(posDir.x).toBeCloseTo(n.x, 9);
    expect(posDir.y).toBeCloseTo(n.y, 9);
    expect(posDir.z).toBeCloseTo(n.z, 9);
  });

  it('produces an orthonormal (non-degenerate) pole basis at the exact pole (fallback east)', () => {
    // At lat=90, n is exactly (0,1,0) — cross(WORLD_UP, n) is exactly zero,
    // which is the fallback branch (east.set(1, 0, 0)) in HometownMarkers.ts.
    const cluster = makeCluster({ lat: 90, lng: 12 });
    const markers = new HometownMarkers();
    markers.build([cluster], () => 1.0);

    const { poles } = polesAndFlags(markers);
    const m = new THREE.Matrix4().makeRotationFromQuaternion(poles[0].quaternion);
    const det = m.determinant();
    expect(det).toBeCloseTo(1, 6); // a proper rotation, not a mirrored/degenerate basis
  });

  it('produces an orthonormal pole basis near (but not at) the pole too', () => {
    const cluster = makeCluster({ lat: 89.9, lng: 12 });
    const markers = new HometownMarkers();
    markers.build([cluster], () => 1.0);

    const { poles } = polesAndFlags(markers);
    const m = new THREE.Matrix4().makeRotationFromQuaternion(poles[0].quaternion);
    expect(m.determinant()).toBeCloseTo(1, 6);
  });

  it('seats the pole base at terrainRadiusAt(...) - MARKER_EMBED', () => {
    const terrainRadius = 1.02;
    const markers = new HometownMarkers();
    markers.build([makeCluster({ count: 1 })], () => terrainRadius);

    const { poles } = polesAndFlags(markers);
    const expectedRadius = terrainRadius - MARKER_EMBED;
    expect(poles[0].position.length()).toBeCloseTo(expectedRadius, 9);
  });

  it('makes a count=2 pole taller (and standing farther out) than a count=1 pole', () => {
    const markers = new HometownMarkers();
    markers.build(
      [makeCluster({ title: 'A', count: 1 }), makeCluster({ title: 'B', count: 2 })],
      () => 1.0,
    );
    const { poles } = polesAndFlags(markers);
    expect(localHeight(poles[1])).toBeGreaterThan(localHeight(poles[0]));
    expect(poleHeightForCount(2)).toBeGreaterThan(poleHeightForCount(1));
  });

  it('makes a count=2 flag bigger than a count=1 flag', () => {
    const markers = new HometownMarkers();
    markers.build(
      [makeCluster({ title: 'A', count: 1 }), makeCluster({ title: 'B', count: 2 })],
      () => 1.0,
    );
    const { flags } = polesAndFlags(markers);
    flags[0].geometry.computeBoundingBox();
    flags[1].geometry.computeBoundingBox();
    const widthA = flags[0].geometry.boundingBox!.max.x - flags[0].geometry.boundingBox!.min.x;
    const widthB = flags[1].geometry.boundingBox!.max.x - flags[1].geometry.boundingBox!.min.x;
    expect(widthB).toBeGreaterThan(widthA);
  });

  it('disposes previous poles/flags (both flag materials) and does not leak them on rebuild', () => {
    const markers = new HometownMarkers();
    markers.build([makeCluster(), makeCluster({ title: 'Boston, MA' })], () => 1.0);
    const { poles: firstPoles, flags: firstFlags } = polesAndFlags(markers);
    const flagMaterials = firstFlags[0].material as THREE.MeshLambertMaterial[];
    const disposeGeomSpy = vi.spyOn(firstPoles[0].geometry, 'dispose');
    const disposeMatSpy = vi.spyOn(firstPoles[0].material as THREE.Material, 'dispose');
    const disposeFlagGeomSpy = vi.spyOn(firstFlags[0].geometry, 'dispose');
    // index 0 is an edge material, index 4 the crest material — distinct
    // instances (see materialsOf's dedup), both must be disposed.
    const disposeEdgeMatSpy = vi.spyOn(flagMaterials[0], 'dispose');
    const disposeCrestMatSpy = vi.spyOn(flagMaterials[4], 'dispose');

    markers.build([makeCluster()], () => 1.0);

    expect(disposeGeomSpy).toHaveBeenCalledOnce();
    expect(disposeMatSpy).toHaveBeenCalledOnce();
    expect(disposeFlagGeomSpy).toHaveBeenCalledOnce();
    expect(disposeEdgeMatSpy).toHaveBeenCalledOnce();
    expect(disposeCrestMatSpy).toHaveBeenCalledOnce();
    expect(markers.getMeshes()).toHaveLength(2); // 1 pole + 1 flag
    expect(markers.getMeshes()).not.toContain(firstPoles[0]);
    expect(markers.getMeshes()).not.toContain(firstPoles[1]);
  });

  it('falls back to flat GLOBE_RADIUS positioning when no terrainRadiusAt is given', () => {
    const markers = new HometownMarkers();
    markers.build([makeCluster({ count: 1 })]);

    const { poles } = polesAndFlags(markers);
    const expectedRadius = 1.0 - MARKER_EMBED;
    expect(poles[0].position.length()).toBeCloseTo(expectedRadius, 9);
  });
});

describe('HometownMarkers.setSelected', () => {
  it('enlarges the pole and carries the flag along with it (no detachment)', () => {
    const markers = new HometownMarkers();
    markers.build([makeCluster()], () => 1.0);
    const { poles, flags } = polesAndFlags(markers);
    const restWorldPos = worldPositionOf(flags[0]);

    markers.setSelected(0);
    const selectedWorldPos = worldPositionOf(flags[0]);

    expect(poles[0].scale.x).toBeGreaterThan(1);
    // The flag is a child of the pole, so scaling the pole moves the flag's
    // world position outward with it — this is the "detachment bug" the
    // parenting fix addresses; it would fail if the flag were still
    // world-positioned independently of its pole.
    expect(selectedWorldPos.length()).toBeGreaterThan(restWorldPos.length());
  });

  it('blues the selected pole and its flag crest, restoring the previously selected one to white', () => {
    const markers = new HometownMarkers();
    markers.build([makeCluster(), makeCluster({ title: 'Boston, MA' })], () => 1.0);
    const { poles, flags } = polesAndFlags(markers);
    const poleColor = (mesh: THREE.Mesh) => (mesh.material as THREE.MeshLambertMaterial).color.getHex();
    // Crest faces are groups 4/5; either reflects the same shared crest
    // material instance.
    const flagCrestTint = (mesh: THREE.Mesh) =>
      (mesh.material as THREE.MeshLambertMaterial[])[4].color.getHex();
    const flagEdgeColor = (mesh: THREE.Mesh) =>
      (mesh.material as THREE.MeshLambertMaterial[])[0].color.getHex();

    markers.setSelected(0);
    expect(poleColor(poles[0])).toBe(0x2ea8ff);
    expect(flagCrestTint(flags[0])).toBe(0xcfe9ff);
    expect(flagEdgeColor(flags[0])).toBe(0xfff8eb); // edge trim never tints
    expect(poleColor(poles[1])).toBe(0xffffff);
    expect(flagCrestTint(flags[1])).toBe(0xffffff);

    markers.setSelected(1);
    expect(poleColor(poles[0])).toBe(0xffffff);
    expect(flagCrestTint(flags[0])).toBe(0xffffff);
    expect(poleColor(poles[1])).toBe(0x2ea8ff);
    expect(flagCrestTint(flags[1])).toBe(0xcfe9ff);
  });

  it('clears the selection entirely when passed null, including the color', () => {
    const markers = new HometownMarkers();
    markers.build([makeCluster()], () => 1.0);
    const { poles, flags } = polesAndFlags(markers);

    markers.setSelected(0);
    markers.setSelected(null);
    expect(poles[0].scale.x).toBe(1);
    expect((poles[0].material as THREE.MeshLambertMaterial).color.getHex()).toBe(0xffffff);
    expect((flags[0].material as THREE.MeshLambertMaterial[])[4].color.getHex()).toBe(0xffffff);
  });

  it('leaves nothing selected after a rebuild', () => {
    const markers = new HometownMarkers();
    markers.build([makeCluster(), makeCluster({ title: 'Boston, MA' })], () => 1.0);
    markers.setSelected(0);

    markers.build([makeCluster()], () => 1.0);
    const { poles } = polesAndFlags(markers);
    expect(poles[0].scale.x).toBe(1);
  });
});
