import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { execSync } from 'node:child_process';

// The commit this bundle is built from (the release is a git worktree). The running page shows it and compares it with
// the server's, so a tab left open across a deploy can tell that it is old.
function buildSha(): string {
  if (process.env.RELEASE_SHA) return process.env.RELEASE_SHA.trim();
  try { return execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return 'dev'; }
}

export default defineConfig(({ command, mode }) => {
  const featAll = process.env.FEAT_ALL || '1';

  return {
    plugins: [react()],
    define: {
      '__BUILD_SHA__': JSON.stringify(buildSha()),
      // Pass feature flags to the browser bundle. Production builds default to
      // full parity unless explicitly overridden by the deploy environment.
      'import.meta.env.FEAT_ALL': JSON.stringify(featAll),
      'import.meta.env.FEAT_INLINE_COMMENTS': JSON.stringify(process.env.FEAT_INLINE_COMMENTS || ''),
      'import.meta.env.FEAT_RICH_TOOLBAR': JSON.stringify(process.env.FEAT_RICH_TOOLBAR || ''),
      'import.meta.env.FEAT_MENTIONS': JSON.stringify(process.env.FEAT_MENTIONS || ''),
      'import.meta.env.FEAT_TASK_LISTS': JSON.stringify(process.env.FEAT_TASK_LISTS || ''),
      'import.meta.env.FEAT_FOLLOW_GREEN': JSON.stringify(process.env.FEAT_FOLLOW_GREEN || ''),
      'import.meta.env.FEAT_VISUAL_DIFF': JSON.stringify(process.env.FEAT_VISUAL_DIFF || ''),
      'import.meta.env.FEAT_LIVE_CURSORS': JSON.stringify(process.env.FEAT_LIVE_CURSORS || ''),
      'import.meta.env.FEAT_TYPING_INDICATORS': JSON.stringify(process.env.FEAT_TYPING_INDICATORS || ''),
      'import.meta.env.FEAT_REALTIME_COLLAB': JSON.stringify(process.env.FEAT_REALTIME_COLLAB || ''),
      'import.meta.env.FEAT_WAVE_PLAYBACK': JSON.stringify(process.env.FEAT_WAVE_PLAYBACK || ''),
      'import.meta.env.FEAT_TASKS': JSON.stringify(process.env.FEAT_TASKS || ''),
      'import.meta.env.BUSINESS_ACCOUNT': JSON.stringify(process.env.BUSINESS_ACCOUNT || ''),
      // Track F: visual parity with original rizzoma.com (B1 reskin + B2 inline render).
      // Enabled by default for authentic visual parity.
      'import.meta.env.FEAT_RIZZOMA_PARITY_RENDER': JSON.stringify(process.env.FEAT_RIZZOMA_PARITY_RENDER || '1'),
      // Track G: native fractal-render port. Same trap-avoidance comment as above —
      // without this define, the client's flag stays undefined no matter what the
      // server-side env says. See docs/NATIVE_RENDER_PORT_PLAN.md and GH #50–#56.
      'import.meta.env.FEAT_RIZZOMA_NATIVE_RENDER': JSON.stringify(process.env.FEAT_RIZZOMA_NATIVE_RENDER || '1'),
    },
  root: './src/client',
  publicDir: '../../public',
  build: {
    outDir: '../../dist/client',
    emptyOutDir: true,
    sourcemap: true,
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'src/client/index.html'),
        settings: path.resolve(__dirname, 'src/client/settings.html'),
      },
    },
  },
  resolve: {
    alias: {
      '@client': path.resolve(__dirname, './src/client'),
      '@shared': path.resolve(__dirname, './src/shared'),
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    host: true,
    // Overridable so a staging instance can run beside live on its own ports.
    port: Number(process.env.VITE_PORT || 3000),
    strictPort: !!process.env.VITE_PORT,
    allowedHosts: true,
    headers: {
      // Sandboxed srcdoc gadget iframes run with opaque origin `null` and load /gadgets/apps/app-shell.js
      'Access-Control-Allow-Origin': '*',
    },
    proxy: {
      '/api': {
        target: process.env.VITE_API_TARGET || 'http://localhost:8788',
        changeOrigin: true,
      },
      // uploaded files are served by the app server (session-guarded); the dev server must forward them like production does
      '/uploads': {
        target: process.env.VITE_API_TARGET || 'http://localhost:8788',
        changeOrigin: true,
      },
      '/socket.io': {
        target: process.env.VITE_API_TARGET || 'http://localhost:8788',
        ws: true,
      },
    },
  },
  };
});
