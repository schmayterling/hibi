import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { app } from 'electron'
import type { WorkspacePreferences } from '../shared/workspace-settings'
import { writeText } from './files'

const defaults: WorkspacePreferences = {
  enabled: false,
  showAllFiles: false,
  path: null,
  startup: 'empty',
  startupFolder: null,
}
const location = () => join(app.getPath('userData'), 'workspace-settings.json')
export async function readWorkspacePreferences(): Promise<WorkspacePreferences> {
  try {
    const value = JSON.parse(
      await readFile(location(), 'utf8'),
    ) as WorkspacePreferences
    if (
      typeof value.enabled !== 'boolean' ||
      (value.showAllFiles !== undefined &&
        typeof value.showAllFiles !== 'boolean') ||
      !['empty', 'managed', 'folder'].includes(value.startup) ||
      ![value.path, value.startupFolder].every(
        (path) =>
          path === null ||
          (typeof path === 'string' &&
            isAbsolute(path) &&
            !path.includes('\0')),
      )
    )
      throw new Error('Invalid workspace settings.')
    return {
      enabled: value.enabled,
      showAllFiles: value.showAllFiles ?? defaults.showAllFiles,
      path: value.path,
      startup: value.startup,
      startupFolder: value.startupFolder,
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      console.error('Could not read workspace settings:', error)
    return { ...defaults }
  }
}
export async function showAllWorkspaceFiles() {
  return (await readWorkspacePreferences()).showAllFiles
}
export async function saveWorkspacePreferences(value: WorkspacePreferences) {
  await writeText(location(), JSON.stringify(value))
}
