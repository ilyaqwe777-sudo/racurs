import { DatabaseSync, backup } from 'node:sqlite';
import { mkdirSync, mkdtempSync, realpathSync, chmodSync, renameSync, existsSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const dir = resolve(process.env.KADR_DATA_DIR || resolve(root, 'data'));
const source = resolve(dir, 'kadr.sqlite');
if (!existsSync(source)) throw new Error('База не найдена. Проверьте KADR_DATA_DIR.');
const folder = resolve(process.env.KADR_BACKUP_DIR || resolve(dir, 'backups'));
const publicDir = realpathSync(resolve(root, 'public'));
function checkPath(path) {
  if (path === publicDir || path.startsWith(publicDir + sep)) throw new Error('Выберите папку вне public.');
}
checkPath(folder);
mkdirSync(folder, { recursive: true, mode: 0o700 });
checkPath(realpathSync(folder));
const destination = mkdtempSync(resolve(folder, new Date().toISOString().replaceAll(':','-') + '-'));
const pending = resolve(destination, 'incomplete.sqlite');
const db = new DatabaseSync(source, { readOnly: true });
try {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='orders'").get()) throw new Error('Проверьте базу заказов.');
  await backup(db, pending);
} finally { db.close(); }
chmodSync(pending, 0o600);
const snapshot = new DatabaseSync(pending, { readOnly: true });
try {
  if (snapshot.prepare('PRAGMA quick_check').get().quick_check !== 'ok' || snapshot.prepare('PRAGMA foreign_key_check').get()) {
    throw new Error('Проверка резервной копии не пройдена.');
  }
} finally { snapshot.close(); }
const path = resolve(destination, 'kadr.sqlite');
renameSync(pending, path);
console.log('Копия создана и проверена', path);
