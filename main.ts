// Token Launch Radar entrypoint (Node 22, standard library only, deterministic).
// Reads /input/snapshot.json (or --input <path>), calibrates empirical sector multiples from
// live-token peers, ranks all watchlist + clean early pre-token protocols by implied value,
// writes /output/board.json, /output/data.js, /output/dashboard/, /output/screenshots/,
// and /output/dossier.json via vendor/makefun-board.ts.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRadar, parseSnapshot, validateBoard } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const ROOT_DIR = fileURLToPath(new URL('.', import.meta.url));
const DOSSIER_TEXT_MAX = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const DASHBOARD_CAPS = { max_files: 400, max_bytes: 4_194_304 };
const VALID_IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function readFlag(name: string, fallback: string): string {
  const flag = `--${name}`;
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1]!;
  const pref = `${flag}=`;
  const hit = process.argv.find((a) => a.startsWith(pref));
  return hit !== undefined ? hit.slice(pref.length) : fallback;
}

function copyFlatDir(srcDir: string, dstDir: string): string[] {
  if (!existsSync(srcDir)) return [];
  mkdirSync(dstDir, { recursive: true });
  const names = readdirSync(srcDir).sort();
  const copied: string[] = [];
  for (const name of names) {
    if (name.startsWith('.')) continue;
    const src = join(srcDir, name);
    if (!statSync(src).isFile()) continue;
    copyFileSync(src, join(dstDir, name));
    copied.push(name);
  }
  return copied;
}

const inputArg = readFlag('input', '/input');
const inputPath = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputPath)) {
  process.stderr.write(`token-radar: missing snapshot at ${inputPath}\n`);
  process.exit(2);
}

const outDir = readFlag('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
const snapshot = parseSnapshot(readFileSync(inputPath, 'utf8'));
const { board, payload } = buildRadar(snapshot);
const boardErr = validateBoard(board, snapshot);
if (boardErr !== null) {
  process.stderr.write(`token-radar: board validation failed: ${boardErr}\n`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(outDir, 'data.js'), `window.RADAR_DATA=${JSON.stringify(payload)};\n`);

const dashFiles = copyFlatDir(join(ROOT_DIR, 'dashboard'), join(outDir, 'dashboard'));
const shotFiles = copyFlatDir(join(ROOT_DIR, 'screenshots'), join(outDir, 'screenshots'));

if (shotFiles.length >= 3) {
  for (const name of shotFiles) {
    if (!VALID_IMAGE_NAME.test(name)) {
      process.stderr.write(`token-radar: invalid screenshot filename ${name}\n`);
      process.exit(1);
    }
  }
  const dossierBytes = buildDossier(outDir, {
    text_max_bytes: DOSSIER_TEXT_MAX,
    screenshots: SCREENSHOT_CAPS,
    dashboard: DASHBOARD_CAPS,
  });
  writeFileSync(join(outDir, 'dossier.json'), dossierBytes);
  process.stdout.write(`token-radar: wrote dossier.json (${dossierBytes.length} bytes)\n`);
} else if (!process.argv.includes('--allow-no-screenshots')) {
  process.stderr.write(`token-radar: expected 3..4 screenshots in screenshots/, found ${shotFiles.length}\n`);
  process.exit(1);
}

process.stdout.write(
  `token-radar: ${snapshot.protocols.length} protocols -> ${board.length} ranked pre-token rows (${payload.watchlist_size} watchlist, ${payload.early_size} early, ${payload.live_size} live comps), ${dashFiles.length} dashboard files, ${shotFiles.length} screenshots\n`,
);
