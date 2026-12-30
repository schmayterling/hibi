import { useSyncExternalStore } from 'react'
import { stored } from '../../ui/stored-preference'
import { type CursorSettings, loadCursor } from './EditorCursor'

export const defaultLineHeight = 1.75
export const defaultParagraphSpacing = 8

/** A saved number a slider with this range could have set, or the default. */
function storedNumber(
  key: string,
  { min, max, step }: { min: number; max: number; step: number },
  initial: number,
) {
  const saved = localStorage.getItem(key)
  const value = Number(saved)
  const valid =
    saved?.trim() && value >= min && value <= max && value % step === 0
  return valid ? value : initial
}

export const lineHeightRange = { min: 1.25, max: 2.25, step: 0.125 }
export const paragraphSpacingRange = { min: 0, max: 32, step: 4 }

/** Editor preferences shared by the main window and addon editor windows. */
export const editorPreferences = {
  syncPreviewScroll: stored(
    'sync-preview-scroll',
    () => localStorage.getItem('sync-preview-scroll') !== 'false',
    String,
  ),
  cursor: stored<CursorSettings>('cursor-settings', loadCursor, (value) =>
    JSON.stringify(value),
  ),
  lineNumbers: stored(
    'line-numbers',
    () => localStorage.getItem('line-numbers') === 'true',
    String,
  ),
  spellCheck: stored(
    'spell-check',
    () => localStorage.getItem('spell-check') !== 'false',
    String,
  ),
  reopenPlace: stored(
    'reopen-place',
    () => localStorage.getItem('reopen-place') !== 'false',
    String,
  ),
  markers: stored(
    'markdown-markers',
    () => localStorage.getItem('markdown-markers') !== 'false',
    String,
  ),
  lineHeight: stored(
    'line-height',
    () => storedNumber('line-height', lineHeightRange, defaultLineHeight),
    String,
  ),
  paragraphSpacing: stored(
    'paragraph-spacing',
    () =>
      storedNumber(
        'paragraph-spacing',
        paragraphSpacingRange,
        defaultParagraphSpacing,
      ),
    String,
  ),
}

export function useEditorPreference<T>(
  preference: ReturnType<typeof stored<T>>,
) {
  return [
    useSyncExternalStore(preference.subscribe, preference.get),
    preference.set,
  ] as const
}
