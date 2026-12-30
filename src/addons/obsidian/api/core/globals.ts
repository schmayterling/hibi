import { createLegacyModes } from '../editor/modes'
import type { App, PluginInstance } from '../types'
import type { Component } from './component'
import { Platform } from './platform'
import { translations } from './translations'

function createGlobals(app: App) {
  const plugins = new Map<string, PluginInstance>()
  const internal: Record<string, unknown> = Object.create(null)
  const folds = new WeakMap<object, unknown>()
  Object.assign(app, {
    isMobile: Platform.isMobile,
    plugins: { getPlugin: (id: string) => plugins.get(id) ?? null },
    internalPlugins: {
      plugins: internal,
      getPluginById: (id: string) => internal[id] ?? null,
    },
    foldManager: {
      load: (file: object) => folds.get(file) ?? null,
      save: (file: object, state: unknown) => folds.set(file, state),
    },
  })
  return { plugins, CodeMirror: createLegacyModes(), users: 0 }
}

const active = new Map<App, ReturnType<typeof createGlobals>>()
const previous = new Map<string, PropertyDescriptor | undefined>()

function createFragment(build?: (fragment: DocumentFragment) => void) {
  const fragment = document.createDocumentFragment()
  build?.(fragment)
  return fragment
}

function updateWindow(target: Window) {
  const current = [...active].at(-1)
  if (!current) {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(target, name, descriptor)
      else Reflect.deleteProperty(target, name)
    }
    previous.clear()
    return
  }
  const [app, globals] = current
  for (const [name, value] of Object.entries({
    app,
    CodeMirror: globals.CodeMirror,
    i18next: translations,
    createFragment,
    createEl: (...args: Parameters<HTMLElement['createEl']>) =>
      createFragment().createEl(...args),
    createDiv: (...args: Parameters<HTMLElement['createDiv']>) =>
      createFragment().createDiv(...args),
  })) {
    if (!previous.has(name))
      previous.set(name, Object.getOwnPropertyDescriptor(target, name))
    Object.defineProperty(target, name, {
      configurable: true,
      writable: true,
      value,
    })
  }
}

export function acquireGlobals(app: App, owner: Component) {
  const target = window
  const globals = active.get(app) ?? createGlobals(app)
  active.set(app, globals)
  globals.users++
  owner.register(() => {
    if (--globals.users) return
    active.delete(app)
    updateWindow(target)
  })
  if (globals.users === 1) updateWindow(target)
  return globals.plugins
}
