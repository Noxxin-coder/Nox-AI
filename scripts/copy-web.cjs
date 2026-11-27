const { copyFile, mkdir } = require('node:fs/promises');
const { join } = require('node:path');

async function main() {
  const root = join(__dirname, '..');
  const webSource = join(root, 'src', 'web');
  const distWeb = join(root, 'dist', 'src', 'web');
  await mkdir(distWeb, { recursive: true });
  await copyFile(join(webSource, 'index.html'), join(distWeb, 'index.html'));
  await copyFile(join(webSource, 'landing.html'), join(distWeb, 'landing.html'));

  const publicDir = join(root, 'public');
  const publicApp = join(publicDir, 'app');
  await mkdir(publicApp, { recursive: true });
  await copyFile(join(webSource, 'landing.html'), join(publicDir, 'index.html'));
  await copyFile(join(webSource, 'index.html'), join(publicApp, 'index.html'));
}

main().catch((error) => {
  console.error(`Could not package Nox AI web UI: ${error.message}`);
  process.exitCode = 1;
});