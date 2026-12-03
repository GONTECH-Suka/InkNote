import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';

test('the Windows installer uses current-user mode, keeps data by default and has a real installer build command', async () => {
  const config = await readFile('electron-builder.yml', 'utf8');
  expect(config).toContain('allowElevation: false');
  expect(config).toContain('deleteAppDataOnUninstall: false');
  expect(config).toContain('include: build/installer.nsh');
  const installer = await readFile('build/installer.nsh', 'utf8');
  expect(installer).toContain('StrCpy $isForceCurrentInstall "1"');
  expect(installer).not.toMatch(/RMDir|Delete\s/);
  const manifest = JSON.parse(await readFile('package.json', 'utf8'));
  expect(manifest).not.toHaveProperty('directories');
  expect(manifest.scripts['dist:win']).toContain('electron-builder --win nsis');
});

test('renderer libraries are build dependencies and are not copied into the installed Node runtime', async () => {
  const manifest = JSON.parse(await readFile('package.json', 'utf8'));
  for (const name of ['react', 'react-dom', 'react-konva', 'react-markdown', 'konva', '@codemirror/commands', '@codemirror/lang-markdown', '@codemirror/state', '@codemirror/view']) {
    expect(manifest.dependencies).not.toHaveProperty(name);
    expect(manifest.devDependencies).toHaveProperty(name);
  }
});

test('the Windows application and both installers use the InkNote multi-resolution icon', async () => {
  const config = await readFile('electron-builder.yml', 'utf8');
  expect(config).toContain('icon: resources/inknote.ico');
  expect(config).toContain('installerIcon: resources/inknote.ico');
  expect(config).toContain('uninstallerIcon: resources/inknote.ico');
  const icon = await readFile('resources/inknote.ico');
  expect(icon.readUInt16LE(0)).toBe(0); expect(icon.readUInt16LE(2)).toBe(1);
  const sizes: number[] = [];
  for (let i = 0; i < icon.readUInt16LE(4); i++) {
    const entry = 6 + i * 16, size = icon[entry] || 256;
    expect(icon[entry + 1] || 256).toBe(size); sizes.push(size);
    expect(icon.readUInt16LE(entry + 6)).toBe(32);
    const length = icon.readUInt32LE(entry + 8), offset = icon.readUInt32LE(entry + 12);
    expect(offset + length).toBeLessThanOrEqual(icon.length);
    expect(icon.readUInt32LE(offset)).toBe(40);
    expect(icon.readInt32LE(offset + 4)).toBe(size);
    expect(icon.readInt32LE(offset + 8)).toBe(size * 2);
  }
  expect(sizes).toEqual([16, 24, 32, 48, 64, 128, 256]);
});
