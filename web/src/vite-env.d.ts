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
