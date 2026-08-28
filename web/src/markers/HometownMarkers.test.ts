import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { latLngToVec3 } from '../lib/geo';
import type { Location, Player } from '../roster';
import { HometownMarkers } from './HometownMarkers';

const SPIKE_HEIGHT = 0.05;
const SPIKE_EMBED = 0.004;

function scaleForCount(count: number): number {
  return 1 + Math.log(count) * 0.4;
}

function heightForCount(count: number): number {
  return SPIKE_HEIGHT * scaleForCount(count);
}

function makePlayer(overrides: Partial<Player> = {}): Player {
  return {
    name: 'Alex Player',
    number: '10',
    position: 'MF',
    college: 'UVM',
    photo_url: null,
    team: 'men',
    photo: null,
    ...overrides,
  };
}

function makeLocation(overrides: Partial<Location> = {}): Location {
  return {
    hometown: 'Burlington, VT',
    lat: 44.48,
    lng: -73.21,
    count: 1,
    players: [makePlayer()],
    ...overrides,
  };
}

describe('HometownMarkers.build', () => {
  it('produces one 5-sided cone spike per location, addressable via getLocation/getIndexOf', () => {
    const locs = [makeLocation(), makeLocation({ hometown: 'Boston, MA', lat: 42.36, lng: -71.06 })];
    const markers = new HometownMarkers();
    markers.build(locs, () => 1.0);

    const meshes = markers.getMeshes();
    expect(meshes).toHaveLength(2);
    expect(markers.getLocation(meshes[0])?.hometown).toBe(locs[0].hometown);
    expect(markers.getLocation(meshes[1])?.hometown).toBe(locs[1].hometown);
    expect(markers.getIndexOf(meshes[0])).toBe(0);
    expect(markers.getIndexOf(meshes[1])).toBe(1);
    expect(markers.getLocationAt(1)?.hometown).toBe(locs[1].hometown);
  });

  it('uses a flat-shaded gold 5-sided cone, not the old icosahedron gem', () => {
    const markers = new HometownMarkers();
    markers.build([makeLocation()], () => 1.0);

    const [mesh] = markers.getMeshes();
    const material = mesh.material as THREE.MeshLambertMaterial;
    expect(material.flatShading).toBe(true);
    expect(material.color.getHex()).toBe(0xfce200);
    // ConeGeometry(r, h, 5, 1): verified directly against three.js — 23
    // unique positions (side + cap), 30 indices (10 triangles: 5 side + 5 cap).
    expect(mesh.geometry.attributes.position.count).toBe(23);
    expect(mesh.geometry.index?.count).toBe(30);
  });

  it('orients each spike along the outward surface normal at its hometown', () => {
    const loc = makeLocation({ lat: 20, lng: 130 });
    const markers = new HometownMarkers();
    markers.build([loc], () => 1.0);

    const [mesh] = markers.getMeshes();
    const dir = latLngToVec3(loc.lat, loc.lng, 1).normalize();

    // The mesh's own +Y axis, rotated by its quaternion, should point along dir.
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(mesh.quaternion);
    expect(up.x).toBeCloseTo(dir.x, 9);
    expect(up.y).toBeCloseTo(dir.y, 9);
    expect(up.z).toBeCloseTo(dir.z, 9);

    // And the marker sits out along that same direction from the globe center.
    const posDir = mesh.position.clone().normalize();
    expect(posDir.x).toBeCloseTo(dir.x, 9);
    expect(posDir.y).toBeCloseTo(dir.y, 9);
    expect(posDir.z).toBeCloseTo(dir.z, 9);
  });

  it('seats the spike at terrainRadiusAt(...) + height/2 - SPIKE_EMBED', () => {
    const terrainRadius = 1.02;
    const markers = new HometownMarkers();
    markers.build([makeLocation({ count: 1 })], () => terrainRadius);

    const [mesh] = markers.getMeshes();
    const expectedRadius = terrainRadius + heightForCount(1) / 2 - SPIKE_EMBED;
    expect(mesh.position.length()).toBeCloseTo(expectedRadius, 9);
  });

  it('makes a count=2 spike taller (and its base wider) than a count=1 spike', () => {
    const markers = new HometownMarkers();
    markers.build(
      [
        makeLocation({ hometown: 'A', count: 1 }),
        makeLocation({ hometown: 'B', count: 2, players: [makePlayer(), makePlayer({ name: 'B' })] }),
      ],
      () => 1.0,
    );
    const [meshA, meshB] = markers.getMeshes();
    expect(meshB.position.length()).toBeGreaterThan(meshA.position.length());

    const geomA = (meshA.geometry as THREE.ConeGeometry).parameters;
    const geomB = (meshB.geometry as THREE.ConeGeometry).parameters;
    expect(geomB.height).toBeGreaterThan(geomA.height);
    expect(geomB.radius).toBeGreaterThan(geomA.radius);
  });

  it('disposes previous meshes and does not leak them on rebuild', () => {
    const markers = new HometownMarkers();
    markers.build([makeLocation(), makeLocation({ hometown: 'Boston, MA' })], () => 1.0);
    const firstRound = markers.getMeshes();
    const disposeGeomSpy = vi.spyOn(firstRound[0].geometry, 'dispose');
    const disposeMatSpy = vi.spyOn(firstRound[0].material as THREE.Material, 'dispose');

    markers.build([makeLocation()], () => 1.0);

    expect(disposeGeomSpy).toHaveBeenCalledOnce();
    expect(disposeMatSpy).toHaveBeenCalledOnce();
    expect(markers.getMeshes()).toHaveLength(1);
    expect(markers.getMeshes()).not.toContain(firstRound[0]);
    expect(markers.getMeshes()).not.toContain(firstRound[1]);
  });

  it('falls back to flat GLOBE_RADIUS positioning when no terrainRadiusAt is given', () => {
    const markers = new HometownMarkers();
    markers.build([makeLocation({ count: 1 })]);

    const [mesh] = markers.getMeshes();
    const expectedRadius = 1.0 + heightForCount(1) / 2 - SPIKE_EMBED;
    expect(mesh.position.length()).toBeCloseTo(expectedRadius, 9);
  });
});

describe('HometownMarkers.setSelected', () => {
  it('enlarges the selected mesh and restores the previously selected one', () => {
    const markers = new HometownMarkers();
    markers.build([makeLocation(), makeLocation({ hometown: 'Boston, MA' })], () => 1.0);
    const [meshA, meshB] = markers.getMeshes();

    markers.setSelected(0);
    expect(meshA.scale.x).toBeGreaterThan(1);
    expect(meshB.scale.x).toBe(1);

    markers.setSelected(1);
    expect(meshA.scale.x).toBe(1);
    expect(meshB.scale.x).toBeGreaterThan(1);
  });

  it('clears the selection entirely when passed null', () => {
    const markers = new HometownMarkers();
    markers.build([makeLocation()], () => 1.0);
    const [mesh] = markers.getMeshes();

    markers.setSelected(0);
    markers.setSelected(null);
    expect(mesh.scale.x).toBe(1);
  });

  it('leaves nothing selected after a rebuild', () => {
    const markers = new HometownMarkers();
    markers.build([makeLocation(), makeLocation({ hometown: 'Boston, MA' })], () => 1.0);
    markers.setSelected(0);

    markers.build([makeLocation()], () => 1.0);
    const [mesh] = markers.getMeshes();
    expect(mesh.scale.x).toBe(1);
  });
});
