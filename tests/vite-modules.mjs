import { createServer } from 'vite'

/** Load modules in the test process. Vite still binds a port with HMR off alone. */
export function createModuleServer(options = {}) {
  return createServer({
    configFile: false,
    appType: 'custom',
    ...options,
    server: { ...options.server, middlewareMode: true, hmr: false, ws: false },
  })
}
