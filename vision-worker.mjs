import { parentPort } from 'node:worker_threads';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import tf from './public/vision/tf.min.cjs';
import { extractor, side } from './public/vision/features.js';

const read = name => readFile(new URL('./public/vision/' + name, import.meta.url));
sharp.cache(false);
const weights = await read('weights.bin');
const describe = await extractor(tf, JSON.parse(await read('net.json')), Uint8Array.from(weights).buffer);
export async function signature(bytes) {
  const rgb = await sharp(bytes, { limitInputPixels: 64000000 })
    .rotate().resize(side, side, { fit: 'fill' }).flatten({ background: '#ffffff' })
    .toColourspace('srgb').raw().toBuffer();
  return Buffer.from(describe(new Uint8Array(rgb))).toString('base64');
}

parentPort?.on('message', async bytes => {
  try { parentPort.postMessage(await signature(bytes)); }
  catch { parentPort.postMessage(''); }
});
