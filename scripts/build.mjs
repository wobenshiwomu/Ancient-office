// Separate graphs keep each entry self-contained when exported for file:// use.
// Disable modulepreload tags/polyfill and inline dynamic imports so offline.mjs
// can inline each entry into a single standalone HTML file with zero asset URLs.
import { build } from 'vite'
await build({
  build: {
    modulePreload: false,
    rolldownOptions: { output: { inlineDynamicImports: true } },
  },
})
await build({
  build: {
    modulePreload: false,
    emptyOutDir: false,
    rolldownOptions: { input: 'studio.html', output: { inlineDynamicImports: true } },
  },
})
