import { lstat, realpath } from 'node:fs/promises'
import type { BrowserWindow } from 'electron'
import type { DocumentMedia } from '../shared/media'
import { getDocument, getDocumentPath, loadDocument } from './document'
import { DocumentMediaServer } from './document-media'
import { isDocumentName } from './document-types'
import { filePath } from './media'
import { loadWorkspace, workspaceRoot } from './workspace'

export const documentMedia = new DocumentMediaServer(() => ({
  note: getDocumentPath(),
  revision: getDocument().revision,
  workspace: workspaceRoot(),
}))

export async function openDroppedFile(
  window: BrowserWindow,
  value: unknown,
  includeEntries = false,
) {
  const path = await realpath(filePath(value))
  if ((await lstat(path)).isDirectory())
    return {
      workspace: await loadWorkspace(path, false, includeEntries),
      document: getDocument(),
    }
  if (!isDocumentName(path))
    throw new Error(
      'Drop a supported document or folder to open it. Drop an image or video onto the editor to attach it.',
    )
  // Dropping the open note reopens it too, which checks for outside changes.
  return { document: await loadDocument(window, path) }
}

export async function readDocumentMedia(
  source: string,
  revision: number,
): Promise<DocumentMedia | null> {
  return (
    (await documentMedia.resolve(source, revision, `legacy:${source}`))
      ?.media ?? null
  )
}

export function serveDocumentMedia(request: Request): Promise<Response> {
  return documentMedia.serve(request)
}
