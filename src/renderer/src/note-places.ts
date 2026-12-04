import type { NotePlace } from '../../shared/note-place.ts'
import { editorPreferences } from './editor-preferences.ts'

// A place settles while a note is read: it is kept after a short pause.
const PAUSE_MS = 500
const waiting = new Map<string, ReturnType<typeof setTimeout>>()

/** Keeps where a tab's note is once it has stayed there for a moment. */
export function reportNotePlace(tabId: string, place: NotePlace | null) {
  if (!place || !editorPreferences.reopenPlace.get()) return
  clearTimeout(waiting.get(tabId))
  const send = () => {
    waiting.delete(tabId)
    window.hibi
      .rememberNotePlace(tabId, place)
      .catch((error: unknown) =>
        console.error('Could not keep where the note was left:', error),
      )
  }
  waiting.set(tabId, setTimeout(send, PAUSE_MS))
}
