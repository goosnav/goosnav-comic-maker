// Add a standard uncompressed UTF-8 iTXt record without decoding or recompressing the artwork.
const encoder = new TextEncoder();
const signature = [137, 80, 78, 71, 13, 10, 26, 10];
const crcTable = Uint32Array.from({length: 256}, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n >>> 0;
});

function chunk(type, data) {
  const result = new Uint8Array(data.length + 12);
  const view = new DataView(result.buffer);
  view.setUint32(0, data.length);
  result.set(encoder.encode(type), 4);
  result.set(data, 8);
  let crc = 0xffffffff;
  for (const value of result.subarray(4, -4)) crc = (crc >>> 8) ^ crcTable[(crc ^ value) & 255];
  view.setUint32(result.length - 4, crc ^ 0xffffffff);
  return result;
}

export const embedCardMetadata = (blob, record, dpi = 600) => embed(blob, record, dpi, 'Goosklerf.Card');
export const embedBoosterMetadata = (blob, record, dpi = 600) => embed(blob, record, dpi, 'Goosklerf.Booster');

async function embed(blob, record, dpi, keyword) {
  if (!(blob instanceof Blob)) throw Error('A PNG Blob is required.');
  const start = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
  if (!signature.every((byte, i) => byte === start[i])) throw Error('Expected a PNG image.');
  if (!Number.isFinite(dpi) || dpi < 1 || dpi > 100000) throw Error('Invalid print resolution.');
  const phys = new Uint8Array(9);
  const ppm = Math.round(dpi / 0.0254);
  const dimensions = new DataView(phys.buffer);
  dimensions.setUint32(0, ppm);
  dimensions.setUint32(4, ppm);
  phys[8] = 1;

  const data = encoder.encode(keyword + '\0\0\0\0\0' + JSON.stringify(record));
  const replacement = [chunk('pHYs', phys), chunk('iTXt', data)];
  const parts = [start];
  let offset = 8, foundImage = false;
  while (offset + 12 <= blob.size) {
    const header = new Uint8Array(await blob.slice(offset, offset + 8).arrayBuffer());
    const length = new DataView(header.buffer).getUint32(0);
    const type = String.fromCharCode(...header.subarray(4));
    const end = offset + length + 12;
    if (end > blob.size || (offset === 8 && (type !== 'IHDR' || length !== 13))) throw Error('Invalid PNG chunk.');
    let keep = type !== 'pHYs';
    if (type === 'iTXt' && length > keyword.length) {
      const key = new Uint8Array(await blob.slice(offset + 8, offset + 9 + keyword.length).arrayBuffer());
      keep = String.fromCharCode(...key) !== keyword + '\0';
    }
    if (type === 'IDAT' && !foundImage) {
      parts.push(...replacement);
      foundImage = true;
    }
    if (keep) parts.push(blob.slice(offset, end));
    if (type === 'IEND') {
      if (length !== 0 || !foundImage || end !== blob.size) throw Error('Invalid PNG ending.');
      return new Blob(parts, {type: 'image/png'});
    }
    offset = end;
  }
  throw Error('Truncated PNG image.');
}
