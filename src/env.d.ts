interface ImportMetaEnv {
  readonly MAIN_VITE_ANTHROPIC_API_KEY?: string
  readonly MAIN_VITE_DEEPGRAM_API_KEY?: string
}
interface Window { ice: import('./preload/index').IceApi; iceToggleListen?: () => void }
