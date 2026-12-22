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
