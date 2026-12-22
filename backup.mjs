import { DatabaseSync, backup } from 'node:sqlite';
import { mkdirSync, mkdtempSync, realpathSync, chmodSync, renameSync, existsSync, readdirSync, unlinkSync, rmdirSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataDirectory } from './storage.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const dir = dataDirectory();
const source = resolve(dir, 'kadr.sqlite');
if (!existsSync(source)) throw new Error('База не найдена. Проверьте KADR_DATA_DIR.');
const daily = process.argv[2] === '--daily';
const days = Number(process.env.KADR_BACKUP_DAYS);
if (daily && (!Number.isInteger(days) || days < 1 || days > 3650)) throw new Error('Проверьте KADR_BACKUP_DAYS.');
const folder = resolve(process.env.KADR_BACKUP_DIR || resolve(dir, 'backups'), daily ? 'rakurs-daily' : '.');
const publicDir = realpathSync(resolve(root, 'public'));
function checkPath(path) {
  if (path === publicDir || path.startsWith(publicDir + sep)) throw new Error('Выберите папку вне public.');
}
checkPath(folder);
mkdirSync(folder, { recursive: true, mode: 0o700 });
checkPath(realpathSync(folder));
const today = new Date().toISOString().slice(0,10);
const target = resolve(folder, 'auto-' + today + '.sqlite');
if (daily && existsSync(target)) process.exit(0);
const destination = mkdtempSync(resolve(folder, new Date().toISOString().replaceAll(':','-') + '-'));
const pending = resolve(destination, 'incomplete.sqlite');
const db = new DatabaseSync(source, { readOnly: true });
try {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='orders'").get()) throw new Error('Проверьте базу заказов.');
  await backup(db, pending);
} finally { db.close(); }
chmodSync(pending, 0o600);
const snapshot = new DatabaseSync(pending);
try {
  // Only the isolated copy is switched out of WAL, so it travels as a single file.
  snapshot.exec('PRAGMA journal_mode=DELETE');
  if (snapshot.prepare('PRAGMA quick_check').get().quick_check !== 'ok' || snapshot.prepare('PRAGMA foreign_key_check').get()) {
    throw new Error('Проверка резервной копии не пройдена.');
  }
} finally { snapshot.close(); }
const path = daily ? target : resolve(destination, 'kadr.sqlite');
renameSync(pending, path);
if (daily) {
  rmdirSync(destination);
  const oldest = new Date(Date.parse(today) - (days - 1) * 86400000).toISOString().slice(0,10);
  for (const entry of readdirSync(folder, { withFileTypes:true })) {
    if (entry.isFile() && /^auto-\d{4}-\d{2}-\d{2}\.sqlite$/.test(entry.name) && entry.name.slice(5,15) < oldest) {
      unlinkSync(resolve(folder, entry.name));
    }
  }
}
console.log('Копия создана и проверена', path);
