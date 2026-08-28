import type * as THREE from 'three';
import type { TerrainData } from './terrain';

/** The seam between the baked terrain asset and the renderer. `IcosphereGlobe`
 * is the only implementation today, but keeping this interface separate is
 * what lets an alternative globe style be swapped in later without touching
 * markers or the scene — see CLAUDE.md's architecture section. */
export interface GlobeBuilder {
  build(terrain: TerrainData): THREE.Group;
}
