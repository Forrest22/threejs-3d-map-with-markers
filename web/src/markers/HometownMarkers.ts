import * as THREE from 'three';
import { latLngToVec3, GLOBE_RADIUS } from '../lib/geo';

const MARKER_ABOVE = 0.07; // above the land top (EXTRUDE=0.02) with clearance
const MARKER_BASE_SIZE = 0.028;

export interface Player {
  name: string;
  number: string;
  position: string;
  college: string;
  photo_url: string | null;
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

export class HometownMarkers {
  private meshes: THREE.Mesh[] = [];
  private locations: Location[] = [];

  build(data: PlayersData): THREE.Group {
    const group = new THREE.Group();
    this.meshes = [];
    this.locations = [];

    for (const loc of data.locations) {
      // Scale marker size logarithmically with player count
      const size = MARKER_BASE_SIZE * (1 + Math.log(loc.count) * 0.4);
      const geometry = new THREE.SphereGeometry(size, 10, 10);
      const material = new THREE.MeshLambertMaterial({ color: 0xff2020 });
      const marker = new THREE.Mesh(geometry, material);

      const pos = latLngToVec3(loc.lat, loc.lng, GLOBE_RADIUS + MARKER_ABOVE);
      marker.position.copy(pos);

      group.add(marker);
      this.meshes.push(marker);
      this.locations.push(loc);
    }

    return group;
  }

  getMeshes(): THREE.Mesh[] {
    return this.meshes;
  }

  getLocation(mesh: THREE.Mesh): Location | null {
    const idx = this.meshes.indexOf(mesh);
    return idx >= 0 ? this.locations[idx] : null;
  }
}
