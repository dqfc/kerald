import sharp from 'sharp';

const SIZE = 512;
/** Blocks per side at each step; the round starts at the first. */
export const PIXEL_STEPS = [8, 12, 18, 28, 44, 72];

/** Downloads a Last.fm cover, preferring a larger rendition than the API's 300px one. */
export async function fetchCover(url, { fetch = globalThis.fetch } = {}) {
  let failure;
  for (const candidate of new Set([url.replace('/300x300/', '/770x0/'), url])) {
    try {
      const response = await fetch(candidate, { signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error(`Cover HTTP ${response.status}`);
      const image = Buffer.from(await response.arrayBuffer());
      return await sharp(image).resize(SIZE, SIZE, { fit: 'cover' }).flatten().jpeg({ quality: 90 }).toBuffer();
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

export async function pixelate(cover, blocks) {
  const tiny = await sharp(cover).resize(blocks, blocks, { kernel: 'cubic' }).png().toBuffer();
  return sharp(tiny).resize(SIZE, SIZE, { kernel: 'nearest' }).png().toBuffer();
}
