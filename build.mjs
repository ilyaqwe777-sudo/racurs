import sharp from 'sharp';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
new DatabaseSync(':memory:').close();
await sharp('public/images/family.webp').resize(16).png().toBuffer();
JSON.parse(readFileSync('public/vision/net.json', 'utf8'));
if (!readFileSync('public/vision/weights.bin').length) throw new Error('Нет весов модели');
console.log('SQLite, Sharp и файлы модели доступны', process.version, process.platform, process.arch);
