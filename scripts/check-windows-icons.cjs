const { existsSync, readFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const asar = require('@electron/asar');
const { NtExecutable, NtExecutableResource } = require('pe-library');
const assert = require('node:assert/strict');

const folder = resolve(process.argv[2] || 'release');
const archive = join(folder, 'win-unpacked', 'resources', 'app.asar');
const { version } = JSON.parse(asar.extractFile(archive, 'package.json').toString('utf8'));
const installers = [`InkNote Setup ${version}.exe`, `InkNote-${version}-Windows-x64-Setup.exe`]
  .filter(name => existsSync(join(folder, name)));
assert.ok(installers.length > 0, `Could not find an InkNote ${version} installer in ${folder}`);

const ico = readFileSync('resources/inknote.ico'), frames = [];
for (let i = 0; i < ico.readUInt16LE(4); i++) {
  const entry = 6 + i * 16, length = ico.readUInt32LE(entry + 8), offset = ico.readUInt32LE(entry + 12);
  frames.push(ico.subarray(offset, offset + length));
}
for (const relative of ['win-unpacked/InkNote.exe', ...installers]) {
  const executable = NtExecutable.from(readFileSync(join(folder, relative)), { ignoreCert: true });
  const resources = NtExecutableResource.from(executable);
  const icons = resources.entries.filter(entry => entry.type === 3).map(entry => Buffer.from(entry.bin));
  assert.ok(frames.every(frame => icons.some(icon => icon.equals(frame))), `${relative} does not embed every InkNote icon size`);
  console.log(`INKNOTE_ICON_PASS: ${relative}, ${frames.length} sizes matched.`);
}
