import { lazyEngine } from '../_shared/lazy-engine'
import { defineAddon } from '../api'
import manifest from './manifest'

export default defineAddon({
  manifest,
  ...lazyEngine(async () => (await import('./host')).startObsidianHost),
})
