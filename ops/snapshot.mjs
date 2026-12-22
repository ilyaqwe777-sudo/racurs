// Standalone helper for a verified open database descriptor. Never imports server.mjs.
import { readlinkSync, statSync, realpathSync, readFileSync, mkdtempSync, statfsSync,
  existsSync, chmodSync, renameSync, createReadStream } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import * as sqlite from 'node:sqlite';

const fd = process.argv.at(-1);
if (typeof sqlite.backup !== 'function') throw Error('SQLite backup API unavailable. Ask support.');
if (!/^\/proc\/\d+\/fd\/\d+$/.test(fd)) throw Error('Expected /proc/PID/fd/NUMBER');
const src = readlinkSync(fd);
if (!src.endsWith('/kadr.sqlite')) throw Error('Invalid or deleted database. Stop and ask support.');
const same = () => {
  const a = statSync(fd, { bigint:true }), b = statSync(src, { bigint:true });
  if (a.dev !== b.dev || a.ino !== b.ino || !a.isFile()) throw Error('Descriptor mismatch');
};
same();
if (realpathSync('/data') !== '/data' ||
    !readFileSync('/proc/self/mountinfo','utf8').split('\n').some(line => line.split(' ')[4] === '/data')) {
  throw Error('No confirmed /data mount');
}
const space = statfsSync('/data');
const estimate = statSync(src).size + (existsSync(src+'-wal') ? statSync(src+'-wal').size : 0);
if (space.bavail * space.bsize < estimate * 1.2 + 32 * 1024 ** 2) throw Error('Insufficient disk space');
const dir = mkdtempSync('/data/rescue-');
const pending = join(dir,'pending.sqlite');
const output = join(dir,'kadr.sqlite');
const db = new sqlite.DatabaseSync(src,{readOnly:true});
try {
  same();
  db.exec('PRAGMA query_only=ON; PRAGMA cache_size=-512; PRAGMA busy_timeout=2000');
  db.prepare('SELECT 1 FROM orders LIMIT 1').get();
  await sqlite.backup(db,pending,{rate:32});
  same();
} finally { db.close(); }
chmodSync(pending,0o600);
const copy = new sqlite.DatabaseSync(pending);
try {
  copy.exec('PRAGMA journal_mode=DELETE; PRAGMA cache_size=-512');
  if (copy.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
      copy.prepare('PRAGMA foreign_key_check').get()) throw Error('Verification failed');
  for (const table of ['users','orders','photos']) {
    console.log(table,copy.prepare('SELECT count(*) AS n FROM '+table).get().n);
  }
} finally { copy.close(); }
const hash = createHash('sha256');
for await (const chunk of createReadStream(pending)) hash.update(chunk);
renameSync(pending,output);
console.log('Verified',output,hash.digest('hex'));
