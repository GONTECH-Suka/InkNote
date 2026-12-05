const fs = require('node:fs');
const path = require('node:path');
const asar = require('@electron/asar');

function bytes(file) {
  const stat = fs.lstatSync(file);
  if (stat.isSymbolicLink()) throw Error(`Unexpected package link: ${file}`);
  return stat.isDirectory() ? fs.readdirSync(file).reduce((sum, name) => sum + bytes(path.join(file, name)), 0) : stat.size;
}
function inspect(folder) {
  const archive = path.join(folder, 'resources/app.asar'), groups = {};
  function walk(tree, parent = '') {
    for (const [name, entry] of Object.entries(tree.files || {})) {
      const ref = `${parent}/${name}`;
      if (entry.files) walk(entry, ref);
      else if (entry.size) {
        const parts = ref.slice(1).split('/');
        const group = parts[0] === 'node_modules' ? parts.slice(0, parts[1].startsWith('@') ? 3 : 2).join('/') : parts[0];
        groups[group] = (groups[group] || 0) + entry.size;
      }
    }
  }
  walk(asar.getRawHeader(archive).header);
  return { installedBytes: bytes(folder), archiveBytes: fs.statSync(archive).size,
    groups: Object.fromEntries(Object.entries(groups).sort((a, b) => b[1] - a[1])) };
}
function check(report) {
  if (report.archiveBytes > 64 * 1024 ** 2 || report.installedBytes > 450 * 1024 ** 2) throw Error('Package size budget exceeded: app.asar <= 64 MiB, installed files <= 450 MiB');
  for (const dependency of ['react', 'react-dom', 'react-konva', 'konva', '@codemirror/view', '@xterm/xterm', '@xterm/addon-fit', 'playwright', 'electron-vite']) {
    if (report.groups[`node_modules/${dependency}`]) throw Error(`Build-only dependency shipped: ${dependency}`);
  }
}
if (require.main === module) {
  const folder = path.resolve(process.argv[2] || 'release/win-unpacked');
  const report = inspect(folder); console.log(JSON.stringify(report, null, 2));
  if (process.argv.includes('--check')) check(report);
}
module.exports = { inspect, check };
