/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_GATEWAY_BASE?: string;
  readonly VITE_GATEWAY_WS?: string;
  readonly VITE_WEBTRANSPORT_URL?: string;
  readonly VITE_STATIC_DEMO?: string;
  readonly VITE_LIVE_PUBLIC?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module 'three';

declare module 'vanta/dist/vanta.net.min.js' {
  interface VantaNetOptions {
    el: HTMLElement;
    THREE?: unknown;
    mouseControls?: boolean;
    touchControls?: boolean;
    gyroControls?: boolean;
    minHeight?: number;
    minWidth?: number;
    scale?: number;
    scaleMobile?: number;
    color?: number;
    backgroundColor?: number;
    backgroundAlpha?: number;
    points?: number;
    maxDistance?: number;
    spacing?: number;
    showDots?: boolean;
  }
  interface VantaEffect {
    destroy(): void;
    resize(): void;
  }
  type VantaNetFactory = (options: VantaNetOptions) => VantaEffect;
  const VantaNet: VantaNetFactory | { default: VantaNetFactory };
  export default VantaNet;
}
