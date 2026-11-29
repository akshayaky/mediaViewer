import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(extRoot, '..');
const distDir = path.join(extRoot, 'dist');
const checkOnly = process.argv.includes('--check-only');

const requireFromLocal = createRequire(import.meta.url);
function resolvePkg(pkgName) {
  for (const base of [extRoot, repoRoot]) {
    const candidate = path.join(base, 'node_modules', pkgName);
    if (fs.existsSync(candidate)) {
      return requireFromLocal(candidate);
    }
  }
  return requireFromLocal(pkgName);
}

const ts = resolvePkg('typescript');

function runTypecheck() {
  const tsconfigPath = path.join(extRoot, 'tsconfig.json');
  const configFile = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
  if (configFile.error) {
    throw new Error(ts.formatDiagnostic(configFile.error, {
      getCurrentDirectory: () => extRoot,
      getCanonicalFileName: f => f,
      getNewLine: () => '\n',
    }));
  }

  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, extRoot);
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  const diagnostics = ts.getPreEmitDiagnostics(program);

  if (diagnostics.length > 0) {
    const formatted = ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCurrentDirectory: () => extRoot,
      getCanonicalFileName: f => f,
      getNewLine: () => '\n',
    });
    console.error(formatted);
    process.exit(1);
  }
  console.log('[veyview-ext] TypeScript check passed.');
}

async function bundle() {
  const { rolldown } = resolvePkg('rolldown');

  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(distDir, 'popup'), { recursive: true });
  fs.mkdirSync(path.join(distDir, 'background'), { recursive: true });
  fs.mkdirSync(path.join(distDir, 'content'), { recursive: true });
  fs.mkdirSync(path.join(distDir, 'icons'), { recursive: true });

  const entries = [
    {
      input: path.join(extRoot, 'src', 'content', 'detector.ts'),
      output: path.join(distDir, 'content', 'detector.js'),
      format: 'iife',
    },
    {
      input: path.join(extRoot, 'src', 'background', 'serviceWorker.ts'),
      output: path.join(distDir, 'background', 'serviceWorker.js'),
      format: 'esm',
    },
    {
      input: path.join(extRoot, 'src', 'popup', 'popup.ts'),
      output: path.join(distDir, 'popup', 'popup.js'),
      format: 'esm',
    },
  ];

  for (const entry of entries) {
    const build = await rolldown({ input: entry.input });
    await build.write({
      file: entry.output,
      format: entry.format,
      minify: true,
    });
    await build.close();
  }

  fs.copyFileSync(path.join(extRoot, 'manifest.json'), path.join(distDir, 'manifest.json'));
  fs.copyFileSync(path.join(extRoot, 'src', 'popup', 'popup.html'), path.join(distDir, 'popup', 'popup.html'));
  fs.copyFileSync(path.join(extRoot, 'src', 'popup', 'popup.css'), path.join(distDir, 'popup', 'popup.css'));

  const iconsSrc = path.join(extRoot, 'public', 'icons');
  if (fs.existsSync(iconsSrc)) {
    for (const file of fs.readdirSync(iconsSrc)) {
      fs.copyFileSync(path.join(iconsSrc, file), path.join(distDir, 'icons', file));
    }
  }

  console.log(`[veyview-ext] Built Chrome MV3 extension to ${distDir}`);
}

runTypecheck();
if (!checkOnly) {
  await bundle();
}
