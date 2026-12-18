/// <reference types="@webgpu/types" />

declare module '*.wgsl?raw' {
  const source: string;
  export default source;
}

// world-atlas ships top-level JSON without TypeScript declarations. Our
// land.ts module validates and narrows the structure itself.
declare module 'world-atlas/land-110m.json' {
  const value: unknown;
  export default value;
}
declare module 'world-atlas/countries-110m.json' {
  const value: unknown;
  export default value;
}
