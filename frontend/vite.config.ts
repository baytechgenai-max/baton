import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// Each entry is built separately into one self-contained HTML file:
//   index.html        -> the hub's web UI          (vite build --mode index)
//   mcp-app.html      -> the MCP App in the chat   (vite build --mode mcp-app)
//   e2e/host.html     -> the test host             (vite build --mode e2e-host)
//   e2e/gallery-dom.html -> Gallery with fake ports (vite build --mode gallery-dom)
//   demo.html         -> the static read-only demo (vite build --mode demo; data from infra/export-demo.mjs)
// The entry comes from `--mode` so the scripts run unchanged on Windows shells
// (no POSIX `VAR=value cmd` prefixes). BATON_ENTRY / BATON_OUT still override.
const ENTRIES: Record<string, { entry: string; outDir: string }> = {
  index: { entry: 'index', outDir: 'dist' },
  'mcp-app': { entry: 'mcp-app', outDir: 'dist' },
  'e2e-host': { entry: 'e2e/host', outDir: 'dist-e2e' },
  'gallery-dom': { entry: 'e2e/gallery-dom', outDir: 'dist-e2e' },
  demo: { entry: 'demo', outDir: 'dist-demo/build' },
};

export default defineConfig(({ mode }) => {
  const preset = ENTRIES[mode] ?? ENTRIES.index!;
  return {
    plugins: [viteSingleFile()],
    build: {
      outDir: process.env.BATON_OUT ?? preset.outDir,
      emptyOutDir: false,
      target: 'es2022',
      rollupOptions: {
        input: `${process.env.BATON_ENTRY ?? preset.entry}.html`,
        // ext-apps imports only `Protocol` from @modelcontextprotocol/client, but the
        // client's entry also loads its Client/OAuth chunk and the browser JSON Schema
        // validator, whose module-level setup (Sets, regexes, a `location` read) the
        // bundler must otherwise keep. The package declares no `sideEffects`; none of
        // those modules registers anything global. Modules that are used keep their
        // statements. Measured: MCP App -6.9 KB raw / -1.9 KB gzip (logs/2026-12-12-optimize.md).
        treeshake: {
          moduleSideEffects: [{ test: /node_modules[\\/]@modelcontextprotocol[\\/]client[\\/]dist[\\/]/, sideEffects: false }],
        },
      },
    },
  };
});
