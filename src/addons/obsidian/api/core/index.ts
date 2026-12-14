import { acquireMoment } from '../moment'
import type { App, PluginManifest } from '../types'
import { Component } from './component'
import { acquireDomHelpers } from './dom'
import { Events } from './events'
import { acquireGlobals } from './globals'
import { addIcon, getIcon, setIcon } from './icons'
import { Keymap, Scope } from './keymap'
import { createRequestUrl } from './network'
import { Platform } from './platform'
import { Plugin, type PluginEnvironment } from './plugin'
import * as settings from './settings'
import { createUiApi } from './ui'
import {
  arrayBufferToBase64,
  arrayBufferToHex,
  base64ToArrayBuffer,
  debounce,
  hexToArrayBuffer,
  normalizePath,
  parseYaml,
  stringifyYaml,
} from './utilities'

export function createCoreApi(
  host: PluginEnvironment,
  app: App,
  manifest: PluginManifest,
  capability: () => string | undefined = () => undefined,
) {
  host.owner.register(acquireDomHelpers())
  const requestOwner = host.owner.addChild(new Component())
  const plugins = acquireGlobals(app, host.owner)
  const moment = acquireMoment(requestOwner)
  const requestUrl = createRequestUrl(
    requestOwner,
    manifest.id,
    undefined,
    capability,
  )
  class BoundPlugin extends Plugin {
    constructor(pluginApp = app, pluginManifest = manifest) {
      super(pluginApp, pluginManifest, host)
      plugins.set(manifest.id, this)
      this.register(() => plugins.delete(manifest.id))
      this.register(() => requestOwner.unload())
    }
  }
  return {
    ...settings,
    ...createUiApi({
      hibi: host.hibi,
      owner: host.owner,
      app,
      name: manifest.name,
    }),
    Plugin: BoundPlugin,
    Component,
    Events,
    Platform,
    // Hibi offers a subset of the API and cannot promise a complete Obsidian release.
    requireApiVersion: (_version: string) => false,
    Keymap,
    Scope,
    arrayBufferToBase64,
    arrayBufferToHex,
    base64ToArrayBuffer,
    hexToArrayBuffer,
    normalizePath,
    parseYaml,
    stringifyYaml,
    getIcon,
    setIcon,
    addIcon: (id: string, svg: string) => {
      host.owner.register(addIcon(id, svg))
    },
    debounce: <T extends unknown[], V>(
      callback: (...args: T) => V,
      timeout?: number,
      resetTimer?: boolean,
    ) => {
      const debounced = debounce(callback, timeout, resetTimer)
      host.owner.register(() => debounced.cancel())
      return debounced
    },
    moment,
    requestUrl,
    request: (input: Parameters<typeof requestUrl>[0]) =>
      requestUrl(input).text,
  }
}
