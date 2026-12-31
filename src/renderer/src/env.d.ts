import type { EmbedApi } from '../../shared/api'

declare global {
  interface Window {
    embed: EmbedApi
  }
}
