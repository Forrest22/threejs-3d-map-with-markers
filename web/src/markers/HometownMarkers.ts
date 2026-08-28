import * as THREE from 'three';
import { latLngToVec3, GLOBE_RADIUS } from '../lib/geo';
import type { Location } from '../roster';

// Sized against the terrain itself, not picked by eye: the icosphere terrain
// (web/src/globe/IcosphereGlobe.ts, level 6) has a measured mean facet edge of
// 0.0188 in unit-sphere chord units (119.8km / Earth's 6371km radius — see
// worldgen/build_terrain.py's FACET_EDGE_KM for where that 235km subdivision
// threshold comes from and why the *realized* mean edge lands near half of
// it). A spike whose base diameter roughly matches one facet's edge reads as
// "sized to a polygon on the map" rather than dominating several of them.
const SPIKE_RADIUS = 0.008;
const SPIKE_HEIGHT = 0.05;
// Five sides, not the usual cone smoothness — a faceted spike echoes the
// icosphere the terrain itself is built from, rather than the smooth curved
// surface every other object in the scene stopped using.
const SPIKE_SIDES = 5;
const MARKER_COLOR = 0xfce200; // --vg-gold

// The spike's base sinks slightly into its facet instead of hovering above it
// with a visible gap — a faceted landmark growing out of the terrain, not an
// object resting on top of it. Small relative to SPIKE_HEIGHT so it reads as
// "planted," not "buried."
const SPIKE_EMBED = 0.004;

const SELECTED_SCALE = 1.9;
const SELECTED_EMISSIVE = 0x554400;

const UP = new THREE.Vector3(0, 1, 0);

/** Terrain radius lookup, e.g. IcosphereGlobe#terrainRadiusAt. Defaults to a
 * flat GLOBE_RADIUS so this module stays independently testable without a
 * globe instance. */
export type TerrainRadiusAt = (lat: number, lng: number) => number;

export class HometownMarkers {
  private group = new THREE.Group();
  private meshes: THREE.Mesh[] = [];
  private locations: Location[] = [];
  private selectedIndex: number | null = null;

  /** (Re)build markers for the given (already-filtered) locations — see
   * roster.ts's RosterView, whose `locations` is this method's intended
   * input. Safe to call repeatedly — disposes the previous geometries/
   * materials so filter changes don't leak GPU memory, and clears any prior
   * selection since a rebuilt mesh list invalidates old indices. Returns the
   * same THREE.Group instance every time, so callers only need
   * `scene.add()` once. */
  build(locations: Location[], terrainRadiusAt: TerrainRadiusAt = () => GLOBE_RADIUS): THREE.Group {
    for (const mesh of this.meshes) {
      this.group.remove(mesh);
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    this.meshes = [];
    this.locations = [];
    this.selectedIndex = null;

    for (const loc of locations) {
      // Scale marker size logarithmically with player count.
      const scale = 1 + Math.log(loc.count) * 0.4;
      const radius = SPIKE_RADIUS * scale;
      const height = SPIKE_HEIGHT * scale;
      const geometry = new THREE.ConeGeometry(radius, height, SPIKE_SIDES, 1);
      const material = new THREE.MeshLambertMaterial({ color: MARKER_COLOR, flatShading: true });
      const marker = new THREE.Mesh(geometry, material);

      // ConeGeometry's axis is +Y with the apex at +height/2; rotate that
      // axis onto the outward surface normal so the spike points straight
      // out of the globe at its hometown, rather than all pointing the same
      // world-up direction.
      const dir = latLngToVec3(loc.lat, loc.lng, 1).normalize();
      marker.quaternion.setFromUnitVectors(UP, dir);

      const terrainRadius = terrainRadiusAt(loc.lat, loc.lng);
      const centerRadius = terrainRadius + height / 2 - SPIKE_EMBED;
      marker.position.copy(latLngToVec3(loc.lat, loc.lng, centerRadius));

      this.group.add(marker);
      this.meshes.push(marker);
      this.locations.push(loc);
    }

    return this.group;
  }

  getMeshes(): THREE.Mesh[] {
    return this.meshes;
  }

  getLocation(mesh: THREE.Mesh): Location | null {
    const idx = this.meshes.indexOf(mesh);
    return idx >= 0 ? this.locations[idx] : null;
  }

  getIndexOf(mesh: THREE.Mesh): number | null {
    const idx = this.meshes.indexOf(mesh);
    return idx >= 0 ? idx : null;
  }

  getLocationAt(index: number): Location | null {
    return this.locations[index] ?? null;
  }

  /** Enlarge and highlight the marker at `index`, restoring the previously
   * selected one first. `null` clears the selection entirely. */
  setSelected(index: number | null): void {
    if (this.selectedIndex !== null) {
      this.restore(this.selectedIndex);
    }
    if (index !== null && this.meshes[index]) {
      const mesh = this.meshes[index];
      mesh.scale.setScalar(SELECTED_SCALE);
      (mesh.material as THREE.MeshLambertMaterial).emissive.setHex(SELECTED_EMISSIVE);
    }
    this.selectedIndex = index !== null && this.meshes[index] ? index : null;
  }

  private restore(index: number): void {
    const mesh = this.meshes[index];
    if (!mesh) return;
    mesh.scale.setScalar(1);
    (mesh.material as THREE.MeshLambertMaterial).emissive.setHex(0x000000);
  }
}
