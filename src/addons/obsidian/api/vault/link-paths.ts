import { noteBasenames } from '../../../../shared/note-links'
import { validMetadataPath } from '../metadata/path'
import type { Vault } from './index'

class LinkPaths {
  #basenames?: ReadonlyMap<string, readonly string[]>
  #metadata?: LinkPaths

  constructor(readonly paths: ReadonlySet<string>) {}

  get basenames() {
    this.#basenames ??= noteBasenames(this.paths)
    return this.#basenames
  }

  get metadata(): LinkPaths {
    if (this.#metadata) return this.#metadata
    // FileManager counts every listed path. Metadata excludes invalid ones.
    let valid: Set<string> | undefined
    for (const path of this.paths) {
      if (validMetadataPath(path)) continue
      valid ??= new Set(this.paths)
      valid.delete(path)
    }
    this.#metadata = valid ? new LinkPaths(valid) : this
    return this.#metadata
  }

  // Every matching suffix must end with the same NFC, case-folded filename.
  candidates(path: string): ReadonlySet<string> {
    const name = path.slice(path.lastIndexOf('/') + 1)
    return new Set(this.basenames.get(name.normalize('NFC').toLowerCase()))
  }
}

const snapshots = new WeakMap<Vault, LinkPaths | null>()

export function resetLinkPaths(vault: Vault) {
  snapshots.set(vault, null)
}

export function releaseLinkPaths(vault: Vault) {
  snapshots.delete(vault)
}

export function vaultLinkPaths(vault: Vault): LinkPaths {
  const cached = snapshots.get(vault)
  if (cached) return cached
  const snapshot = new LinkPaths(
    new Set(vault.getFiles().map((file) => file.path)),
  )
  // Only a reconciled, live Vault can guarantee invalidation.
  if (cached === null) snapshots.set(vault, snapshot)
  return snapshot
}
