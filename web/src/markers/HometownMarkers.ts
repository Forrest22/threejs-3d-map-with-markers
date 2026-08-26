import * as THREE from 'three';
import { latLngToVec3, GLOBE_RADIUS } from '../lib/geo';

// Above the highest possible land top (flat baseline + max elevation bump,
// see ExtrudedPolygonGlobe.ts) with clearance for the marker sphere's own radius.
const MARKER_ABOVE = 0.12;
const MARKER_BASE_SIZE = 0.045;
const MARKER_COLOR = 0xfce200; // --vg-gold

export type TeamFilter = 'all' | 'men' | 'women';

export interface Player {
  name: string;
  number: string;
  position: string;
  college: string;
  photo_url: string | null;
  team: string | null;
  photo: string | null;
}

export interface Location {
  hometown: string;
  lat: number;
  lng: number;
  count: number;
  players: Player[];
}

export interface PlayersData {
  locations: Location[];
  unresolved: { name: string; hometown: string }[];
}

/** Apply a team filter, dropping locations that end up with no players and
 * recomputing count so marker size reflects the filtered roster, not the full one.
 * Exported so the UI can compute matching summary counts without duplicating this logic. */
export function filterLocations(data: PlayersData, team: TeamFilter): Location[] {
  if (team === 'all') return data.locations;

  const filtered: Location[] = [];
  for (const loc of data.locations) {
    const players = loc.players.filter((p) => p.team === team);
    if (players.length === 0) continue;
    filtered.push({ ...loc, players, count: players.length });
  }
  return filtered;
}

export class HometownMarkers {
  private group = new THREE.Group();
  private meshes: THREE.Mesh[] = [];
  private locations: Location[] = [];

  /** (Re)build markers for the given team filter. Safe to call repeatedly —
   * disposes the previous geometries/materials so filter changes don't leak
   * GPU memory. Returns the same THREE.Group instance every time, so callers
   * only need `scene.add()` once. */
  build(data: PlayersData, team: TeamFilter = 'all'): THREE.Group {
    for (const mesh of this.meshes) {
      this.group.remove(mesh);
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    this.meshes = [];
    this.locations = [];

    for (const loc of filterLocations(data, team)) {
      // Scale marker size logarithmically with player count
      const size = MARKER_BASE_SIZE * (1 + Math.log(loc.count) * 0.4);
      const geometry = new THREE.SphereGeometry(size, 16, 16);
      const material = new THREE.MeshLambertMaterial({ color: MARKER_COLOR });
      const marker = new THREE.Mesh(geometry, material);

      const pos = latLngToVec3(loc.lat, loc.lng, GLOBE_RADIUS + MARKER_ABOVE);
      marker.position.copy(pos);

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
}
