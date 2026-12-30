import { randomUUID } from 'node:crypto'
import type { InstalledPlugin } from './package'

type WorkspaceAccess = {
  readonly trusted: boolean
  readonly status: { revoking: boolean }
  changed(id?: string, fullAccess?: boolean): void
}

const workspaces = new Set<WorkspaceAccess>()
const challenges = new Map<
  string,
  { id: string; hash: string; expires: number; check: () => void }
>()

/** Native consent is single-use and names the exact verified package, never a replacement. */
export function fullAccessChallenge(
  plugin: InstalledPlugin,
  check: () => void,
) {
  for (const [token, challenge] of challenges)
    if (challenge.expires < Date.now()) challenges.delete(token)
  if (challenges.size >= 32)
    throw new Error('Finish the open plugin confirmations first.')
  const token = randomUUID()
  challenges.set(token, {
    id: plugin.manifest.id,
    hash: plugin.hash,
    expires: Date.now() + 120000,
    check,
  })
  return { token, plugin }
}
export function consumeFullAccessChallenge(
  token: unknown,
  plugin: InstalledPlugin,
) {
  if (typeof token !== 'string')
    throw new Error('Confirm full computer access for this plugin first.')
  const challenge = challenges.get(token)
  challenges.delete(token)
  if (
    !challenge ||
    challenge.expires < Date.now() ||
    challenge.id !== plugin.manifest.id ||
    challenge.hash !== plugin.hash
  )
    throw new Error('This plugin changed. Review full computer access again.')
  challenge.check()
}
export function registerDesktopWorkspace(workspace: WorkspaceAccess) {
  workspaces.add(workspace)
}

export function desktopAccessChanged(id?: string, fullAccess = false) {
  for (const workspace of workspaces) workspace.changed(id, fullAccess)
}

export function desktopWorkspaceState() {
  return {
    trusted: [...workspaces].some((workspace) => workspace.trusted),
    revoking: [...workspaces].some((workspace) => workspace.status.revoking),
  }
}
