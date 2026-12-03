const { readFile, writeFile } = require('node:fs/promises');
const { resolve } = require('node:path');
const sharp = require('sharp');

// Standard 32-bit Windows ICO: bottom-up BGRA DIB plus padded transparency mask.
function bitmap(rgba, size) {
  const maskStride = Math.ceil(size / 32) * 4, pixels = size * size * 4;
  const output = Buffer.alloc(40 + pixels + maskStride * size);
  output.writeUInt32LE(40, 0); output.writeInt32LE(size, 4); output.writeInt32LE(size * 2, 8);
  output.writeUInt16LE(1, 12); output.writeUInt16LE(32, 14); output.writeUInt32LE(pixels, 20);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const source = (y * size + x) * 4, target = 40 + ((size - y - 1) * size + x) * 4;
    output[target] = rgba[source + 2]; output[target + 1] = rgba[source + 1];
    output[target + 2] = rgba[source]; output[target + 3] = rgba[source + 3];
    if (!rgba[source + 3]) output[40 + pixels + (size - y - 1) * maskStride + Math.floor(x / 8)] |= 128 >> (x % 8);
  }
  return output;
}

(async () => {
  const svg = await readFile(resolve('resources/inknote.svg')), sizes = [16, 24, 32, 48, 64, 128, 256];
  const images = await Promise.all(sizes.map(async size => bitmap(await sharp(svg).resize(size, size).ensureAlpha().raw().toBuffer(), size)));
  const directory = Buffer.alloc(6 + sizes.length * 16); directory.writeUInt16LE(1, 2); directory.writeUInt16LE(sizes.length, 4);
  let offset = directory.length;
  for (let i = 0; i < sizes.length; i++) {
    const entry = 6 + i * 16;
    directory[entry] = sizes[i] === 256 ? 0 : sizes[i]; directory[entry + 1] = directory[entry];
    directory.writeUInt16LE(1, entry + 4); directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(images[i].length, entry + 8); directory.writeUInt32LE(offset, entry + 12); offset += images[i].length;
  }
  await writeFile(resolve('resources/inknote.ico'), Buffer.concat([directory, ...images]));
  await sharp(svg).resize(256, 256).png().toFile(resolve('resources/inknote.png'));
  console.log('Generated InkNote window PNG and Windows ICO (16–256 px).');
})().catch(error => { console.error(error.message); process.exitCode = 1; });
