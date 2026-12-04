// graphology-layout-forceatlas2 ships types for its main entry only; fa2.ts uses its matrix iteration directly.
declare module 'graphology-layout-forceatlas2/iterate.js' {
  export default function iterate(settings: Record<string, unknown>, nodes: Float32Array, edges: Float32Array): void;
}
