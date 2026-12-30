import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const destDir = resolve(root, 'apps/mix/public/ffmpeg');
const source = resolve(
  root,
  'node_modules/@ffmpeg/core/dist/esm/ffmpeg-core.wasm',
);
const dest = resolve(destDir, 'ffmpeg-core.wasm');

mkdirSync(destDir, { recursive: true });
copyFileSync(source, dest);
