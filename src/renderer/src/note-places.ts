import type { NotePlace } from '../../shared/note-place.ts'
import { editorPreferences } from './editor-preferences.ts'

// A place settles while a note is read: it is kept after a short pause.
const PAUSE_MS = 500
/** Each tab's place waiting for its pause, read from its view when it is sent. */
const waiting = new Map<
  string,
  { timer: ReturnType<typeof setTimeout>; place: () => NotePlace | null }
>()

/** Keeps where a tab's note is once it has stayed there for a moment. */
export function reportNotePlace(tabId: string, place: () => NotePlace | null) {
  if (!editorPreferences.reopenPlace.get()) return
  clearTimeout(waiting.get(tabId)?.timer)
  const timer = setTimeout(() => void sendNotePlace(tabId), PAUSE_MS)
  waiting.set(tabId, { timer, place })
}

/** Sends a tab's place now, as before its view goes or its tab closes. */
export async function sendNotePlace(tabId: string) {
  const pending = waiting.get(tabId)
  if (!pending) return
  clearTimeout(pending.timer)
  waiting.delete(tabId)
  const place = pending.place()
  if (!place) return
  await window.hibi
    .rememberNotePlace(tabId, place)
    .catch((error: unknown) =>
      console.error('Could not keep where the note was left:', error),
    )
}

/** Sends every place still waiting, as before tabs close or Hibi quits. */
export const sendNotePlaces = () =>
  Promise.all([...waiting.keys()].map(sendNotePlace))
