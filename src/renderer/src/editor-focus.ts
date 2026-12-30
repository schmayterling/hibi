import { focusEditor as focusEditorNow } from './editor-focus-restore'

/** Let the current layout finish before restoring focus to the editor. */
export function focusEditor(options?: FocusOptions) {
  const active = document.activeElement
  queueMicrotask(() => {
    if (
      document.activeElement === active ||
      document.activeElement === document.body
    )
      focusEditorNow(options)
  })
}
