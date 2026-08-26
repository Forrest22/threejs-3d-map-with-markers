import { defineConfig } from 'vite';

// Project Pages site — served from /<repo>/, not the domain root.
// Must match the GitHub repo name. Change to '/' if a custom domain is added.
export default defineConfig({
  base: '/threejs-3d-map-with-markers/',
});
