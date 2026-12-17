/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_GATEWAY_BASE?: string;
  readonly VITE_GATEWAY_WS?: string;
  readonly VITE_WEBTRANSPORT_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
