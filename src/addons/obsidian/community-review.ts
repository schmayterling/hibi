import { BrowserWindow } from 'electron'
import type { CommunityPluginSource, PluginManifest } from './package'

// Keep the trust decision outside the page where installed plugins run.
export async function reviewCommunityPlugin(
  senderId: number,
  { manifest, hash }: { manifest: PluginManifest; hash: string },
  source: CommunityPluginSource,
) {
  const parent = BrowserWindow.getAllWindows().find(
    (window) => window.webContents.id === senderId,
  )
  if (!parent || parent.isDestroyed()) return false
  const review = new BrowserWindow({
    parent,
    modal: true,
    show: false,
    width: 510,
    height: 570,
    useContentSize: true,
    title: 'Review plugin',
    autoHideMenuBar: true,
    minimizable: false,
    maximizable: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  const contents = review.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  const closed = new Promise<false>((resolve) =>
    review.once('closed', () => resolve(false)),
  )
  const text = (value: string) =>
    value
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
  const html = `<!doctype html><html lang="en"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Review plugin</title>
<style>
:root{color-scheme:light dark;--bg:light-dark(#fff,#191919);--ink:light-dark(#232929,#e3e8e8);--muted:light-dark(#586565,#a6b2b2);--line:light-dark(#dce2e2,#383c3c);--accent:light-dark(#146b70,#81cfd1)}
*{box-sizing:border-box}
body{margin:0;height:100vh;display:flex;flex-direction:column;background:var(--bg);color:var(--ink);font:14px/1.45 system-ui;overflow-wrap:anywhere}
main{padding:22px 24px 16px;overflow:auto;flex:1}
header,footer,section{display:flex;align-items:center;gap:12px}
svg{flex:none;color:var(--accent);background:color-mix(in srgb,currentColor 12%,transparent);border-radius:12px;padding:10px}
small{color:var(--accent);font-weight:600}
h1{margin:1px 0 0;font-size:20px;line-height:1.25}
p{margin:10px 0;color:var(--muted)}
dl{border:1px solid var(--line);border-radius:10px;display:grid;grid-template-columns:auto 1fr;gap:6px 18px;padding:12px 14px;margin:14px 0}
dt,summary{color:var(--muted)}
dd{margin:0}
section{align-items:start;font-size:13px;background:light-dark(#fff6e4,#30291f);padding:12px;border-radius:10px}
section svg{color:light-dark(#905900,#edbd77);background:none;padding:0}
section p{color:inherit;margin:3px 0 0}
details{font-size:12px}summary{cursor:pointer;width:fit-content}code{user-select:all}
footer{border-top:1px solid var(--line);justify-content:flex-end;padding:14px 24px;gap:8px}
button{border:1px solid var(--line);border-radius:8px;padding:7px 15px;font:inherit;background:transparent;color:inherit;cursor:pointer}
#trust{background:var(--accent);color:var(--bg);font-weight:600;border-color:transparent}
button:hover{filter:brightness(1.1);box-shadow:inset 0 0 0 1px var(--accent)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
</style></head><body>
<main><header>
<svg aria-hidden="true" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M3 3h6a3 3 0 1 1 6 0h6v6a3 3 0 1 0 0 6v6h-6a3 3 0 1 0-6 0H3v-6a3 3 0 1 0 0-6Z"/></svg>
<div><small>Obsidian community · Plugin</small><h1>Install <bdi>${text(manifest.name)}</bdi>?</h1></div></header>
<p>${text(manifest.description)}</p>
<dl><dt>Author</dt><dd>${text(source.author || manifest.author)}</dd>
<dt>Repository</dt><dd>${text(source.repo)}</dd>
<dt>Release</dt><dd>${text(source.release)}</dd>
<dt>Requires</dt><dd>Obsidian ${text(manifest.minAppVersion)} or later</dd></dl>
<section><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 2 3 6v6q0 6 9 10 9-4 9-10V6Z M12 7v6m0 2v2"/></svg>
<div><strong>Only install plugins you trust</strong><p>With renderer access, this plugin can read and change your notes and Hibi’s interface. Full computer access requires separate approval.</p></div></section>
<p>Starts disabled. Hibi stores the plugin and its settings outside .obsidian. Some Obsidian features may be unavailable.</p>
<details><summary>SHA-256</summary><code>${text(hash)}</code></details></main>
<footer><button id="cancel" autofocus>Cancel</button><button id="trust">Trust and install</button></footer></body></html>`
  try {
    await review.loadURL(
      'data:text/html;charset=utf-8,' + encodeURIComponent(html),
    )
    if (review.isDestroyed()) return false
    const decision = contents.executeJavaScript(`new Promise(resolve => {
      document.getElementById('cancel').focus()
      document.addEventListener('keydown', event => {
        if(event.key === 'Escape') resolve(false)
      })
      document.addEventListener('click', event => {
        if(event.isTrusted && event.target.matches('button')) resolve(event.target.id === 'trust')
      })
    })`)
    review.show()
    return (await Promise.race([decision, closed])) === true
  } finally {
    if (!review.isDestroyed()) review.destroy()
  }
}
