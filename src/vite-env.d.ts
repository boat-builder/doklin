/// <reference types="vite/client" />

// Build-time constants parsed out of cloud-worker/src/version.ts by the
// plugin in vite.config.ts: the worker
// version this app was built for, the oldest worker a private library is
// made on, and the runtime date its wrangler.toml pins. Read through
// src/cloud.ts.
declare module "virtual:cloud-worker-version" {
  export const WORKER_VERSION: number;
  export const MANIFEST_VERSION: number;
  export const LIBRARIES_FROM: number;
  export const COMPATIBILITY_DATE: string;
}
