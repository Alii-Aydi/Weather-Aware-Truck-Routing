interface ImportMetaEnv {
  /** Django API base URL, e.g. https://<service>.run.app/api */
  readonly VITE_API_BASE_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
