import { createElement } from 'react'
import { FormatSettings, startFormat } from '../_shared/format-renderer'
import { formatSpec } from '../_shared/format-specs'
import { lazyEngine } from '../_shared/lazy-engine'
import { type DependencyApi, defineAddon } from '../api'
import manifest from './manifest'
import { PackageSettings } from './PackageSettings'
import { mathFlavor } from './syntax'

let dependencies: DependencyApi | undefined
const engine = lazyEngine(async () => (await import('./engine')).startMath)
export default defineAddon({
  manifest,
  flavors: [mathFlavor],
  Settings: () =>
    createElement(
      'div',
      null,
      createElement(FormatSettings, {
        spec: formatSpec(manifest),
        dependencies,
      }),
      createElement(PackageSettings),
    ),
  async start(context) {
    dependencies = context.dependencies
    startFormat(context, formatSpec(manifest))
    await engine.start(context)
  },
  stop: () => {
    dependencies = undefined
    engine.stop()
  },
})
