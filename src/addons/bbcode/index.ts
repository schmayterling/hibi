import { embedFormatImages } from '../_shared/format-images'
import css from '../_shared/format-style.css?inline'
import { formatToolbar } from '../_shared/format-toolbar'
import { localPreview, localRender } from '../_shared/local-preview'
import { defineAddon } from '../api'
import { bbcodeLanguage } from './language'
import manifest from './manifest'
import { renderBBCode } from './render'

export default defineAddon({
  manifest,
  start(context) {
    // Exported HTML has no theme colors, so each one falls back to the light theme's.
    const styles = `${css}
.bbcode-content{white-space:pre-wrap}
.bbcode-content pre{white-space:pre-wrap;padding:var(--space-3,12px);
  background:var(--code-background,oklch(0.97 0 0));color:var(--code-ink);
  border-radius:var(--radius-control,6px)}
.bbcode-content code{padding:0 var(--space-1,4px);border-radius:var(--space-1,4px);
  background:var(--code-background,oklch(0.97 0 0));color:var(--code-ink);
  font-family:var(--font-mono,monospace)}
.bbcode-notice{padding:var(--space-3,12px) var(--space-4,16px);
  border:1px solid var(--border,oklch(0.9 0 0));
  border-radius:var(--radius-control,6px);background:var(--surface,oklch(0.97 0 0))}
.bbcode-content cite{display:block;font-style:normal;font-weight:600}
.bbcode-content table{border-collapse:collapse}
.bbcode-content :is(th,td){padding:var(--space-1,4px) var(--space-2,8px);
  border:1px solid var(--border,oklch(0.9 0 0))}
.bbcode-spoiler{background:currentColor}
.bbcode-spoiler:hover{background:none}`
    context.styles.register('preview', styles)
    context.editor.registerCodeLanguage({
      id: 'bbcode',
      aliases: manifest.fileExtensions,
      language: bbcodeLanguage,
    })
    context.editor.registerDocumentSyntax({
      id: 'preview',
      label: 'BBCode preview',
      group: 'BBCode',
      level: 'block',
    })
    const render = localRender(
      context,
      async (source, id) => {
        const document = new DOMParser().parseFromString(
          renderBBCode(source),
          'text/html',
        )
        await embedFormatImages(context, document, id)
        return document.body.innerHTML
      },
      styles,
    )
    const formatting = formatToolbar('bbcode')
    if (formatting !== 'markdown')
      formatting.actions = formatting.actions.filter(
        (action) => !['divider', 'table'].includes(action),
      )
    context.editor.registerDocumentFormat({
      id: 'bbcode',
      name: 'BBCode',
      extensions: manifest.fileExtensions,
      language: bbcodeLanguage,
      codeLanguage: 'bbcode',
      views: ['side-by-side', 'markdown'],
      formatting,
      Preview: localPreview(context, render),
      render,
    })
    context.commands.register({
      id: 'new',
      label: 'New BBCode document',
      run: async () => {
        if (await context.native.invoke('create'))
          context.app.runAction('side-by-side')
      },
    })
  },
})
