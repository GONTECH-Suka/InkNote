import { SaxesParser } from 'saxes';
import { tokenizer, TokenType } from '@csstools/css-tokenizer';
import sharp from 'sharp';
import { BusinessError } from '../errors';
import { maxImagePixels } from '../../shared/images';

const svgNamespace = 'http://www.w3.org/2000/svg';
const activeMetadataNamespaces = new Set([svgNamespace, 'http://www.w3.org/1999/xhtml', 'http://www.w3.org/1998/Math/MathML',
  'http://www.w3.org/1999/XSL/Transform', 'http://www.w3.org/2001/XInclude']);
const svgElements = new Set(`
  svg g defs title desc metadata symbol use switch a view
  path rect circle ellipse line polyline polygon text tspan textPath
  linearGradient radialGradient stop pattern clipPath mask marker style image
  filter feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix
  feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood
  feFuncA feFuncB feFuncG feFuncR feGaussianBlur feImage feMerge feMergeNode
  feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence
`.trim().split(/\s+/));
const localReference = /^#(?:[^\s"'\\<>%\p{Cc}]|%[\da-f]{2})+$/iu;
const allowedAtRules = new Set(['keyframes', '-webkit-keyframes', 'media', 'supports', 'layer', 'container', 'font-face']);
const unsupportedFunctions = new Set(['image', 'image-set', '-webkit-image-set', 'expression']);
const referenceAttributes = new Set(`
  clip-path color-profile cursor fill filter marker marker-end marker-mid marker-start
  mask mask-image mask-border mask-border-source offset-path stroke
`.trim().split(/\s+/));

function unsupported(): never {
  throw new BusinessError('SVG_CONTENT_UNSUPPORTED');
}

function externalResource(): never {
  throw new BusinessError('SVG_EXTERNAL_RESOURCE');
}

function checkStyleUrl(reference: string) {
  if (localReference.test(reference)) return;
  if (/^data:/i.test(reference)) unsupported();
  externalResource();
}

function checkStyle(css: string, kind: 'declaration' | 'stylesheet' = 'declaration') {
  // Token values distinguish real rules and URLs from quoted text and comments.
  const stream = tokenizer({ css }, { onParseError: unsupported });
  function next() {
    let token = stream.nextToken();
    while (token[0] === TokenType.Comment || token[0] === TokenType.Whitespace) token = stream.nextToken();
    return token;
  }
  for (let token = next(); token[0] !== TokenType.EOF; token = next()) {
    if (token[0] === TokenType.AtKeyword) {
      const name = token[4].value.toLowerCase();
      if (name === 'import') externalResource();
      if (kind !== 'stylesheet' || !allowedAtRules.has(name)) unsupported();
    }
    if (token[0] === TokenType.URL) checkStyleUrl(token[4].value);
    if (token[0] === TokenType.Function) {
      const name = token[4].value.toLowerCase();
      if (unsupportedFunctions.has(name)) unsupported();
      if (name === 'url' || name === 'src') {
        const value = next();
        if (value[0] !== TokenType.String || next()[0] !== TokenType.CloseParen) unsupported();
        checkStyleUrl(value[4].value);
      }
    }
  }
}

function embeddedRaster(reference: string) {
  const payload = /^data:image\/(png|jpeg);base64,([a-z0-9+/\t\n\r ]+={0,2})$/i.exec(reference);
  if (!payload) {
    if (/^data:/i.test(reference)) throw new BusinessError('SVG_EMBEDDED_IMAGE_UNSUPPORTED');
    return externalResource();
  }
  return { format: payload[1].toLowerCase(), bytes: Buffer.from(payload[2], 'base64') };
}

async function checkEmbeddedImages(images: ReturnType<typeof embeddedRaster>[]) {
  let pixels = 0;
  for (const image of images) {
    const metadata = await sharp(image.bytes, { limitInputPixels: maxImagePixels }).metadata().catch(() => unsupported());
    if (metadata.format !== image.format || !metadata.width || !metadata.height || (metadata.pages ?? 1) > 1) unsupported();
    pixels += metadata.width * metadata.height;
    if (pixels > maxImagePixels) unsupported();
  }
}

function decodeSvg(bytes: Buffer) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  try { return { encoding, xml: new TextDecoder(encoding, { fatal: true }).decode(bytes) }; }
  catch { throw new BusinessError('IMAGE_FORMAT_UNSUPPORTED'); }
}

function utf8Svg(xml: string) {
  return xml.replace(/^<\?xml\s[^?]*\?>/, declaration =>
    declaration.replace(/\bencoding\s*=\s*(['"])[^'"]+\1/, 'encoding="UTF-8"'));
}

export function readSvgSource(bytes: Buffer) {
  const { encoding, xml } = decodeSvg(bytes);
  return encoding === 'utf-8' ? xml : utf8Svg(xml);
}

// The original will also be opened by other Markdown tools. Reject executable
// markup and dependencies on external resources before copying it into a workspace.
export async function validateStaticSvg(bytes: Buffer) {
  const { encoding, xml } = decodeSvg(bytes);
  const parser = new SaxesParser({ xmlns: true });
  let root = false;
  let style: string | undefined;
  let metadataDepth = 0;
  const embeddedImages: ReturnType<typeof embeddedRaster>[] = [];
  parser.on('doctype', declaration => {
    if (!/^svg(?:\s*\[\s*\])?$/.test(declaration.trim())) throw new BusinessError('SVG_DOCTYPE_UNSUPPORTED');
  });
  parser.on('processinginstruction', unsupported);
  parser.on('xmldecl', declaration => {
    const declared = declaration.encoding?.toLowerCase().replace('-', '');
    if (declared && declared !== encoding.replace('-', '') && !(declared === 'utf16' && encoding !== 'utf-8')) unsupported();
  });
  parser.on('opentag', tag => {
    if (!root && (tag.local !== 'svg' || tag.uri !== svgNamespace)) throw new BusinessError('IMAGE_FORMAT_UNSUPPORTED');
    root = true;
    if (metadataDepth) {
      // Foreign XML here is descriptive metadata. Keep browser-active
      // namespaces outside this exception so the original remains static.
      if (!tag.uri || activeMetadataNamespaces.has(tag.uri) || /^(script|style|foreignobject)$/i.test(tag.local)) unsupported();
      metadataDepth++;
    } else {
      if (tag.uri === svgNamespace && tag.local === 'foreignObject') throw new BusinessError('SVG_HTML_LABELS_UNSUPPORTED');
      if (tag.uri !== svgNamespace || !svgElements.has(tag.local) || style !== undefined) unsupported();
      if (tag.local === 'metadata') metadataDepth = 1;
      if (tag.local === 'style') style = '';
    }
    const embeddedReferences = new Set<string>();
    for (const { local, prefix, uri, value } of Object.values(tag.attributes)) {
      const name = local.toLowerCase();
      if (prefix === 'xmlns' || name === 'xmlns') continue;
      if (name.startsWith('on')) unsupported();
      if (prefix === 'xml' && name === 'base' || name === 'ping' || name === 'attributionsrc') externalResource();
      if (name === 'href' || name === 'src') {
        const reference = value.trim();
        if (localReference.test(reference)) continue;
        if (tag.uri !== svgNamespace || name !== 'href' || !['image', 'feImage'].includes(tag.local)) externalResource();
        if (!embeddedReferences.has(reference)) embeddedImages.push(embeddedRaster(reference));
        embeddedReferences.add(reference);
      }
      if (!uri && (name === 'style' || referenceAttributes.has(name))) checkStyle(value);
    }
  });
  const addStyle = (text: string) => { if (style !== undefined) style += text; };
  parser.on('text', addStyle);
  parser.on('cdata', addStyle);
  parser.on('closetag', tag => {
    if (metadataDepth) { metadataDepth--; return; }
    if (tag.local === 'style' && style !== undefined) {
      checkStyle(style, 'stylesheet');
      style = undefined;
    }
  });
  try {
    parser.write(xml).close();
    if (!root) throw new BusinessError('IMAGE_FORMAT_UNSUPPORTED');
  } catch (cause) {
    if (cause instanceof BusinessError) throw cause;
    throw new BusinessError('IMAGE_FORMAT_UNSUPPORTED');
  }
  await checkEmbeddedImages(embeddedImages);
  // Store the original bytes. Give the rasterizer a UTF-8 copy for UTF-16 exports.
  return encoding === 'utf-8' ? bytes : Buffer.from(utf8Svg(xml));
}
