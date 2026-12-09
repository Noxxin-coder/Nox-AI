const { chmodSync, copyFileSync, mkdirSync, existsSync, readdirSync, statSync, readFileSync, writeFileSync, rmSync } = require('node:fs');
const { join, resolve } = require('node:path');

const ROOT = resolve(__dirname, '..');
const DIST_SRC = join(ROOT, 'dist', 'src');
const SKILLS_SRC = join(ROOT, 'skills');
const TARGET_DIR = join(ROOT, 'desktop', 'src-tauri', 'resources', 'sidecar');
const TARGET_DIST = join(TARGET_DIR, 'dist', 'src');
const TARGET_SKILLS = join(TARGET_DIR, 'skills');
const TARGET_RUNTIME = join(TARGET_DIR, 'runtime');

const FORBIDDEN_PATTERNS = [
  /^\.env/,
  /\.nox-data/,
  /\.vercel/,
  /^tests$/,
  /^node_modules$/,
  /\.pem$/,
  /\.key$/,
  /\.db$/,
  /\.db-wal$/,
  /\.db-shm$/,
];

function isForbidden(name, fullPath) {
  // Check basename against patterns
  for (const pattern of FORBIDDEN_PATTERNS) {
    if (pattern.test(name)) return true;
  }
  // Check for secret-like files anywhere in path
  const lower = fullPath.toLowerCase();
  if (lower.includes('.env') || lower.includes('.key') || lower.includes('.pem') || lower.includes('secret') || lower.includes('.nox-data')) {
    return true;
  }
  return false;
}

function copyDirRecursive(src, dest, filter) {
  if (!existsSync(src)) {
    console.warn(`Source does not exist, skipping: ${src}`);
    return 0;
  }
  mkdirSync(dest, { recursive: true });
  let count = 0;
  for (const entry of readdirSync(src)) {
    const srcPath = join(src, entry);
    const destPath = join(dest, entry);
    const st = statSync(srcPath);
    if (st.isDirectory()) {
      count += copyDirRecursive(srcPath, destPath, filter);
    } else if (st.isFile()) {
      if (filter && filter(entry, srcPath)) {
        continue;
      }
      copyFileSync(srcPath, destPath);
      count++;
    }
  }
  return count;
}

function parseCliOptions(argv) {
  let bundleNode = process.env.NOX_STAGE_BUNDLE_NODE === '1' || argv.includes('--bundle-node');
  let nodeBin = process.execPath;
  const idx = argv.indexOf('--node-bin');
  if (idx >= 0 && argv[idx + 1]) {
    nodeBin = resolve(argv[idx + 1]);
    bundleNode = true;
  }
  return { bundleNode, nodeBin };
}

function main() {
  const { bundleNode, nodeBin } = parseCliOptions(process.argv.slice(2));
  console.log('Staging desktop sidecar resources...');
  console.log(`Source dist: ${DIST_SRC}`);
  console.log(`Source skills: ${SKILLS_SRC}`);
  console.log(`Target: ${TARGET_DIR}`);
  if (bundleNode) {
    console.log(`Bundling standalone Node runtime: ${nodeBin}`);
  }

  // Verify required sources exist
  const sidecarEntry = join(DIST_SRC, 'sidecar.js');
  if (!existsSync(sidecarEntry)) {
    console.error(`ERROR: Required sidecar entry not found: ${sidecarEntry}`);
    console.error('Run "npm run build" first to compile the TypeScript core.');
    process.exitCode = 1;
    return;
  }

  // Clean target directory
  if (existsSync(TARGET_DIR)) {
    rmSync(TARGET_DIR, { recursive: true, force: true });
  }

  // Stage dist/src (excluding forbidden)
  console.log('Staging dist/src...');
  const distCount = copyDirRecursive(DIST_SRC, TARGET_DIST, (name, fullPath) => {
    // Allow sidecar.js and other essential files, filter secrets
    return isForbidden(name, fullPath);
  });
  console.log(`  Copied ${distCount} files from dist/src`);

  // Stage skills
  console.log('Staging skills...');
  const skillsCount = copyDirRecursive(SKILLS_SRC, TARGET_SKILLS, (name, fullPath) => {
    return isForbidden(name, fullPath);
  });
  console.log(`  Copied ${skillsCount} files from skills`);

  // Count skill manifests
  let manifestCount = 0;
  if (existsSync(TARGET_SKILLS)) {
    for (const entry of readdirSync(TARGET_SKILLS)) {
      const manifestPath = join(TARGET_SKILLS, entry, 'manifest.json');
      if (existsSync(manifestPath)) manifestCount++;
    }
  }
  console.log(`  Found ${manifestCount} skill manifests`);

  // Optionally bundle portable Node runtime so Windows/Linux/macOS installers are 100% self-contained
  let bundledNodeRuntime = null;
  if (bundleNode) {
    if (!existsSync(nodeBin) || !statSync(nodeBin).isFile()) {
      console.error(`ERROR: Node binary not found for --bundle-node: ${nodeBin}`);
      process.exitCode = 1;
      return;
    }
    mkdirSync(TARGET_RUNTIME, { recursive: true });
    const exeName = process.platform === 'win32' ? 'node.exe' : 'node';
    const destNode = join(TARGET_RUNTIME, exeName);
    copyFileSync(nodeBin, destNode);
    if (process.platform !== 'win32') {
      chmodSync(destNode, 0o755);
    }
    bundledNodeRuntime = `runtime/${exeName}`;
    console.log(`  Bundled Node runtime at: ${bundledNodeRuntime}`);
  }

  // Generate sidecar-manifest.json and minimal CommonJS package scope (zero node_modules)
  const packageJson = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const sidecarPkg = {
    name: 'noxxin-sidecar',
    version: packageJson.version || '2.1.2',
    private: true,
  };
  writeFileSync(join(TARGET_DIR, 'package.json'), JSON.stringify(sidecarPkg, null, 2));

  const manifest = {
    appVersion: packageJson.version || '2.1.2',
    minNodeMajor: 22,
    stagedAt: new Date().toISOString(),
    sidecarEntry: 'dist/src/sidecar.js',
    skillsDir: 'skills',
    bundledNode: Boolean(bundledNodeRuntime),
    bundledNodeRuntime,
    distFileCount: distCount,
    skillsFileCount: skillsCount,
    skillManifestCount: manifestCount,
  };
  writeFileSync(join(TARGET_DIR, 'sidecar-manifest.json'), JSON.stringify(manifest, null, 2));
  console.log('Generated sidecar-manifest.json and isolated package.json');

  // Verify critical files exist
  const criticalFiles = [
    join(TARGET_DIST, 'sidecar.js'),
    join(TARGET_DIR, 'package.json'),
    join(TARGET_DIR, 'sidecar-manifest.json'),
  ];
  for (const f of criticalFiles) {
    if (!existsSync(f)) {
      console.error(`ERROR: Critical file missing after staging: ${f}`);
      process.exitCode = 1;
      return;
    }
  }

  // Verify no forbidden files leaked
  function checkForbidden(dir) {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (isForbidden(entry.name, full)) {
          console.error(`ERROR: Forbidden directory leaked into staging: ${full}`);
          process.exitCode = 1;
          return;
        }
        checkForbidden(full);
      } else if (isForbidden(entry.name, full)) {
        console.error(`ERROR: Forbidden file leaked into staging: ${full}`);
        process.exitCode = 1;
        return;
      }
    }
  }
  checkForbidden(TARGET_DIR);

  if (process.exitCode === 1) return;

  console.log('Sidecar resource staging completed successfully!');
  console.log(`Staged at: ${TARGET_DIR}`);
}

main();