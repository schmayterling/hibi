import type { AddonContext } from '../api'

type StartEngine = (context: AddonContext) => () => void

/** A late import belongs to the activation that requested it. */
export function lazyEngine(load: () => Promise<StartEngine>) {
  let generation = 0
  let stop: (() => void) | undefined
  return {
    async start(context: AddonContext) {
      const current = ++generation
      const start = await load()
      if (current !== generation) return
      const dispose = start(context)
      if (current === generation) stop = dispose
      else dispose()
    },
    stop() {
      generation++
      const dispose = stop
      stop = undefined
      dispose?.()
    },
  }
}
