const { writeFileSync, mkdirSync, existsSync } = require('node:fs');
const { join } = require('node:path');
const { deflateSync } = require('node:zlib');
const { createHash } = require('node:crypto');

const ICONS_DIR = join(__dirname, '..', 'desktop', 'src-tauri', 'icons');

// Arctic & Steel Blue palette
const BG = 0x101820;       // #101820 - obsidian background
const ACCENT = 0x3A7CA5;   // #3A7CA5 - Steel Blue primary
const ACCENT_LIGHT = 0x5FA8D3; // #5FA8D3 - lighter accent
const FG = 0xF0F2F4;       // #F0F2F4 - near-white text

function rgbToBytes(color) {
  return [(color >> 16) & 0xFF, (color >> 8) & 0xFF, color & 0xFF];
}

function crc32(buf) {
  // Simple CRC32 implementation
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  let crc = 0xFFFFFFFF >>> 0;
  for (let i = 0; i < buf.length; i++) {
    crc = (crc >>> 8) ^ table[(crc ^ buf[i]) & 0xFF];
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function createPNG(width, height, drawFn) {
  const pixels = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const [r, g, b, a] = drawFn(x, y, width, height);
      pixels[idx] = r;
      pixels[idx + 1] = g;
      pixels[idx + 2] = b;
      pixels[idx + 3] = a;
    }
  }

  // PNG signature
  const sig = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);

  // IHDR chunk
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // color type: truecolor with alpha
  ihdrData[10] = 0; // compression
  ihdrData[11] = 0; // filter
  ihdrData[12] = 0; // interlace
  const ihdr = createChunk('IHDR', ihdrData);

  // IDAT chunk (compressed scanlines with filter type 0)
  const scanlines = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    scanlines[y * (width * 4 + 1)] = 0; // filter type 0 (none)
    pixels.copy(scanlines, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const compressed = deflateSync(scanlines, { level: 9 });
  const idat = createChunk('IDAT', compressed);

  // IEND chunk
  const iend = createChunk('IEND', Buffer.alloc(0));

  return Buffer.concat([sig, ihdr, idat, iend]);
}

function createChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type);
  const crc = crc32(Buffer.concat([typeBuf, data]));
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc >>> 0, 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

// Draw the NOXXIN "N" emblem
function drawNEmblem(x, y, w, h) {
  const cx = w / 2;
  const cy = h / 2;
  const size = Math.min(w, h) * 0.55;
  const half = size / 2;
  const stroke = Math.max(2, Math.round(size / 16));
  const r = half;

  // Distance from center
  const dx = x - cx;
  const dy = y - cy;

  // Background
  const [bgr, bgg, bgb] = rgbToBytes(BG);
  let pr = bgr, pg = bgg, pb = bgb, pa = 255;

  // Draw a rounded square background behind the N
  const bgPad = size * 0.15;
  const bgLeft = cx - half - bgPad;
  const bgRight = cx + half + bgPad;
  const bgTop = cy - half - bgPad;
  const bgBottom = cy + half + bgPad;
  const bgRadius = Math.max(4, Math.round(size / 10));

  const inBgRect = x >= bgLeft && x <= bgRight && y >= bgTop && y <= bgBottom;
  const distToCorner = (px, py, cx, cy) => Math.sqrt((px - cx) ** 2 + (py - cy) ** 2);

  let inBg = false;
  if (inBgRect) {
    // Check rounded corners
    const corners = [
      [bgLeft + bgRadius, bgTop + bgRadius],
      [bgRight - bgRadius, bgTop + bgRadius],
      [bgLeft + bgRadius, bgBottom - bgRadius],
      [bgRight - bgRadius, bgBottom - bgRadius],
    ];
    inBg = true;
    for (const [cornerX, cornerY] of corners) {
      const dx = x - cornerX;
      const dy = y - cornerY;
      if ((dx >= 0 || dy >= 0) && dx * dx + dy * dy > bgRadius * bgRadius) {
        // Check which corner quadrant we're in
        const inCornerX = (cornerX < cx) === (x < cx);
        const inCornerY = (cornerY < cy) === (y < cy);
        if (inCornerX && inCornerY) {
          inBg = false;
          break;
        }
      }
    }
  }

  if (inBg) {
    // Subtle gradient background
    const t = (y - bgTop) / (bgBottom - bgTop);
    const [r1, g1, b1] = rgbToBytes(0x18222C); // slightly lighter
    const [r2, g2, b2] = rgbToBytes(BG);
    pr = Math.round(r1 + (r2 - r1) * t);
    pg = Math.round(g1 + (g2 - g1) * t);
    pb = Math.round(b1 + (b2 - b1) * t);
    pa = 255;
  }

  // Draw the "N" - two vertical bars and a diagonal
  const barW = stroke;
  const leftX = cx - half;
  const rightX = cx + half - barW;
  const topY = cy - half;
  const bottomY = cy + half;

  // Left vertical bar
  const onLeftBar = x >= leftX && x < leftX + barW && y >= topY && y <= bottomY;
  // Right vertical bar
  const onRightBar = x >= rightX && x < rightX + barW && y >= topY && y <= bottomY;
  // Diagonal connecting top of left to bottom of right
  const diagW = stroke;
  const diagLeft = cx - half;
  const diagRight = cx + half;
  const diagTop = topY;
  const diagBottom = bottomY;
  const onDiag = x >= Math.min(diagLeft, diagRight) && x <= Math.max(diagLeft, diagRight) &&
    y >= diagTop && y <= diagBottom;
  // Check distance from diagonal line
  if (onDiag) {
    const lineX = diagLeft + (diagRight - diagLeft) * (y - diagTop) / (diagBottom - diagTop);
    if (Math.abs(x - lineX) > diagW / 2) {
      // Not on diagonal
    } else {
      // On diagonal - use accent gradient
      const t = (y - topY) / (bottomY - topY);
      const [ar, ag, ab] = rgbToBytes(t < 0.5 ? ACCENT : ACCENT_LIGHT);
      return [ar, ag, ab, 255];
    }
  }

  if (onLeftBar || onRightBar) {
    const t = (y - topY) / (bottomY - topY);
    const [ar, ag, ab] = rgbToBytes(t < 0.5 ? ACCENT : ACCENT_LIGHT);
    return [ar, ag, ab, 255];
  }

  return [pr, pg, pb, pa];
}

function createICO(png32, png256) {
  // ICO format: 6-byte header + 16-byte dir entries per image + image data
  // Header: 0 (reserved), 1 (type=ICO), 2 (count)
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(2, 4);

  // Directory entry: width, height, colors, reserved, planes, bitcount, size, offset
  // For PNG images in ICO, width/height 0 means 256, bitcount=32
  const entry32 = Buffer.alloc(16);
  entry32.writeUInt8(32, 0);  // width
  entry32.writeUInt8(32, 1);  // height
  entry32.writeUInt8(0, 2);   // color count
  entry32.writeUInt8(0, 3);   // reserved
  entry32.writeUInt16LE(1, 4); // planes
  entry32.writeUInt16LE(32, 6); // bitcount
  entry32.writeUInt32LE(png32.length, 8); // size
  entry32.writeUInt32LE(6 + 16 * 2, 12); // offset (after header + 2 entries)

  const entry256 = Buffer.alloc(16);
  entry256.writeUInt8(0, 0);  // width (0 = 256)
  entry256.writeUInt8(0, 1);  // height (0 = 256)
  entry256.writeUInt8(0, 2);
  entry256.writeUInt8(0, 3);
  entry256.writeUInt16LE(1, 4);
  entry256.writeUInt16LE(32, 6);
  entry256.writeUInt32LE(png256.length, 8);
  entry256.writeUInt32LE(6 + 16 * 2 + png32.length, 12);

  return Buffer.concat([header, entry32, entry256, png32, png256]);
}

function main() {
  if (!existsSync(ICONS_DIR)) {
    mkdirSync(ICONS_DIR, { recursive: true });
  }

  // Generate PNGs at required sizes
  const png32 = createPNG(32, 32, drawNEmblem);
  const png128 = createPNG(128, 128, drawNEmblem);
  const png256 = createPNG(256, 256, drawNEmblem);
  const png128x2 = createPNG(256, 256, drawNEmblem); // @2x is same as 256

  writeFileSync(join(ICONS_DIR, '32x32.png'), png32);
  writeFileSync(join(ICONS_DIR, '128x128.png'), png128);
  writeFileSync(join(ICONS_DIR, '128x128@2x.png'), png128x2);
  writeFileSync(join(ICONS_DIR, 'icon.png'), png256);

  // Generate ICO
  const ico = createICO(png32, png256);
  writeFileSync(join(ICONS_DIR, 'icon.ico'), ico);

  // Verify magic bytes
  console.log('Generated icons:');
  console.log(`  32x32.png: ${png32.length} bytes, magic: ${png32.subarray(0, 4).toString('hex')}`);
  console.log(`  128x128.png: ${png128.length} bytes, magic: ${png128.subarray(0, 4).toString('hex')}`);
  console.log(`  128x128@2x.png: ${png128x2.length} bytes, magic: ${png128x2.subarray(0, 4).toString('hex')}`);
  console.log(`  icon.png: ${png256.length} bytes, magic: ${png256.subarray(0, 4).toString('hex')}`);
  console.log(`  icon.ico: ${ico.length} bytes, magic: ${ico.subarray(0, 4).toString('hex')}`);

  // Verify PNG magic bytes (89 50 4E 47)
  const pngMagic = Buffer.from([0x89, 0x50, 0x4E, 0x47]);
  const icoMagic = Buffer.from([0x00, 0x00, 0x01, 0x00]);

  for (const [name, buf] of [
    ['32x32.png', png32],
    ['128x128.png', png128],
    ['128x128@2x.png', png128x2],
    ['icon.png', png256],
  ]) {
    if (!buf.subarray(0, 4).equals(pngMagic)) {
      throw new Error(`${name} has invalid PNG magic bytes`);
    }
  }
  if (!ico.subarray(0, 4).equals(icoMagic)) {
    throw new Error('icon.ico has invalid ICO magic bytes');
  }

  console.log('All icons generated and verified successfully!');
}

main();