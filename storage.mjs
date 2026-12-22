import { statfsSync, statSync, lstatSync, realpathSync, accessSync, constants, mkdirSync } from 'node:fs';
import { isAbsolute, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// Keep the server, admin CLI and backups on the same volume as amvera.yml.
export function dataDirectory(env = process.env) {
  const amvera = env.AMVERA === '1';
  const configured = env.KADR_DATA_DIR || (amvera ? '/data' : '');
  if ((amvera || env.NODE_ENV === 'production') && !isAbsolute(configured)) {
    throw new Error('Укажите абсолютный путь в KADR_DATA_DIR.');
  }
  const dir = resolve(configured || fileURLToPath(new URL('./data', import.meta.url)));
  if (amvera) {
    const mount = resolve('/data');
    if (dir !== mount && !dir.startsWith(mount + sep)) {
      throw new Error('На Amvera укажите в KADR_DATA_DIR каталог /data или его подкаталог.');
    }
  }
  return dir;
}

// Keep space for WAL, ordinary writes and recovery. The host can impose a smaller quota.
export function hasSpace(dir, bytes, stats = statfsSync(dir)) {
  const reserve = Math.max(64 * 1024 ** 2, Math.ceil(stats.blocks * stats.bsize * 0.05));
  return stats.bavail * stats.bsize >= reserve + bytes;
}

export function storagePath(env = process.env, createLocal = false) {
  const dir = dataDirectory(env);
  const amvera = env.AMVERA === '1';
  if (createLocal && !amvera && env.NODE_ENV !== 'production') {
    mkdirSync(dir, { recursive:true, mode:0o700 });
  }
  if (!statSync(dir, { throwIfNoEntry:false })?.isDirectory()) {
    throw new Error('Проверьте подключение постоянного диска и каталог KADR_DATA_DIR.');
  }
  const file = resolve(dir, 'kadr.sqlite');
  if (amvera) {
    if (realpathSync(dir) !== dir || ['', '-wal', '-shm', '-journal'].some(
      suffix => lstatSync(file + suffix, { throwIfNoEntry:false })?.isSymbolicLink()
    )) throw new Error('Ссылки в пути SQLite запрещены. Проверьте KADR_DATA_DIR.');
  }
  accessSync(dir, constants.W_OK | constants.X_OK);
  return file;
}

export function hasApplicationTables(db) {
  return db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table' AND name IN ('users','orders','photos')").get().n === 3;
}
