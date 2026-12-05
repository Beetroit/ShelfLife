import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { build } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const ENTRYPOINTS = ['command-tower', 'issue-panel', 'confluence-byline'];

async function buildAll() {
  for (const name of ENTRYPOINTS) {
    const entryDir = path.resolve(__dirname, 'entrypoints', name);
    const outDir = path.resolve(rootDir, 'static', name);

    await build({
      root: entryDir,
      base: './',
      plugins: [react()],
      build: {
        outDir,
        emptyOutDir: true,
        sourcemap: false,
      },
      logLevel: 'info',
    });
  }
}

buildAll().catch((err) => {
  console.error(err);
  process.exit(1);
});
