/// <reference types="@webgpu/types" />

declare module '*.wgsl?raw' {
  const source: string;
  export default source;
}

// world-atlas ships top-level JSON without TypeScript declarations. Our
// land.ts and worldMap.ts modules validate and narrow the structure themselves.
declare module 'world-atlas/countries-50m.json' {
  const value: unknown;
  export default value;
}
