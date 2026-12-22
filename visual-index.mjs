import { Worker } from 'node:worker_threads';
import { galleryLimit } from './public/pricing.js';
import samples from './sample-vectors.json' with { type: 'json' };

// Only photos still in a published, unmoderated portfolio are eligible.
// An old cached vector never grants access to a hidden work or a private gallery.
export function visualIndex(db, demoEnabled) {
  db.exec(`CREATE TABLE IF NOT EXISTS visual_vectors (
    photo_id TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
    vector TEXT NOT NULL, version INTEGER NOT NULL
  )`);
  const version = 1;
  const visible = `FROM profiles p
    JOIN json_each(p.data,'$.portfolio') link
    JOIN photos f ON f.id = substr(link.value,length('/api/photos/')+1) AND f.owner = p.owner
    WHERE p.is_public=1 AND p.owner IS NOT NULL AND f.stage='portfolio'
    AND f.order_id IS NULL AND link.value='/api/photos/' || f.id
    AND NOT EXISTS (SELECT 1 FROM hidden_profiles h WHERE h.profile_id=p.id)
    AND EXISTS (SELECT 1 FROM json_each(p.data,'$.packages') pkg WHERE json_extract(pkg.value,'$.photos')<=${galleryLimit})`;
  const publishedSamples = db.prepare(`SELECT DISTINCT link.value AS url
    FROM profiles p JOIN json_each(p.data,'$.portfolio') link
    WHERE p.is_public=1 AND p.owner IS NULL
    AND NOT EXISTS (SELECT 1 FROM hidden_profiles h WHERE h.profile_id=p.id)`);
  const missing = db.prepare(`SELECT f.id ${visible}
    AND NOT EXISTS (SELECT 1 FROM visual_vectors v WHERE v.photo_id=f.id AND v.version=?)`);
  const list = db.prepare(`SELECT f.id, link.value AS url,
    (SELECT vector FROM visual_vectors v WHERE v.photo_id=f.id AND version=?) AS vector ${visible}`);
  const source = db.prepare(`SELECT f.data ${visible} AND f.id=?`);
  const write = db.prepare(`INSERT OR REPLACE INTO visual_vectors(photo_id,vector,version)
    SELECT id,?,? FROM photos WHERE id=? AND stage='portfolio' AND order_id IS NULL`);
  let worker, current, idle, watchdog, failedUntil = 0;
  const queue = new Set();

  function stop() {
    clearTimeout(idle);
    clearTimeout(watchdog);
    worker?.terminate();
    worker = current = null;
  }
  function failed() {
    stop();
    queue.clear();
    failedUntil = Date.now() + 30000;
    console.error('Индекс портфолио недоступен. Проверьте установку sharp и файлов модели.');
  }
  function advance() {
    if (current || Date.now() < failedUntil) return;
    clearTimeout(idle);
    try {
      for (const id of queue) {
        queue.delete(id);
        const row = source.get(id);
        if (!row) continue;
        if (!worker) {
          const thread = new Worker(new URL('./vision-worker.mjs', import.meta.url));
          worker = thread;
          thread.on('error', () => { if (worker === thread) failed(); });
          thread.on('message', vector => {
            if (worker !== thread) return;
            clearTimeout(watchdog);
            try { write.run(vector, version, current); }
            catch { failed(); return; }
            current = null;
            advance();
          });
        }
        current = id;
        watchdog = setTimeout(failed, 30000);
        // SQLite returns an independent Uint8Array. Only transfer a complete backing store.
        const bytes = row.data;
        const transfer = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength;
        worker.postMessage(bytes, transfer ? [bytes.buffer] : []);
        return;
      }
      if (worker) idle = setTimeout(stop, 1500);
    } catch { failed(); }
  }

  function prepare() {
    const rows = missing.all(version);
    for (const { id } of rows) if (id !== current) queue.add(id);
    if (rows.length) advance();
    return rows.length;
  }

  function read(wait) {
    const pending = prepare();
    const unavailable = pending > 0 && failedUntil > Date.now();
    // Progress polling must not retransmit all vectors on each tick.
    if (pending && wait && !unavailable) return { pending };
    const vectors = {};
    let skipped = 0;
    if (demoEnabled) {
      for (const { url } of publishedSamples.all()) if (samples[url]) vectors[url] = samples[url];
    }
    for (const { url, vector } of list.all(version)) {
      if (vector) vectors[url] = vector;
      else if (vector === '') skipped++;
    }
    return { vectors, pending, skipped, unavailable };
  }
  return { prepare, read, stop };
}
