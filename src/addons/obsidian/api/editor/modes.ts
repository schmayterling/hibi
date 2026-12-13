import type { StreamParser } from '@codemirror/language'
import { javascript } from '@codemirror/legacy-modes/mode/javascript'

type Spec = string | { name: string }
type Factory = (config: object, spec: { name: string }) => StreamParser<unknown>

export function createLegacyModes() {
  const modes = new Map<string, Factory>([['javascript', () => javascript]])
  const mime = new Map<string, Spec>()
  const helpers: Record<string, Record<string, unknown>> = Object.create(null)
  const plain: StreamParser<unknown> = {
    name: 'null',
    token(stream) {
      stream.skipToEnd()
      return null
    },
  }
  return {
    helpers,
    registerHelper(type: string, name: string, value: unknown) {
      const group = helpers[type] ?? Object.create(null)
      helpers[type] = group
      group[name] = value
    },
    defineMode(name: string, factory: Factory) {
      modes.set(name, factory)
    },
    defineMIME(type: string, spec: Spec) {
      mime.set(type, spec)
    },
    getMode(config: object, name: Spec) {
      const resolved =
        typeof name === 'string' ? (mime.get(name) ?? name) : name
      const spec = typeof resolved === 'string' ? { name: resolved } : resolved
      const mode = modes.get(spec.name)?.(config, spec)
      if (!mode) return plain
      return { ...mode, name: spec.name }
    },
    startState(mode: StreamParser<unknown>, indent = 0) {
      return mode.startState?.(indent) ?? true
    },
    copyState(mode: StreamParser<unknown>, state: unknown) {
      if (mode.copyState) return mode.copyState(state)
      if (!state || typeof state !== 'object') return state
      return Object.fromEntries(
        Object.entries(state).map(([key, value]) => [
          key,
          Array.isArray(value) ? value.slice() : value,
        ]),
      )
    },
  }
}
