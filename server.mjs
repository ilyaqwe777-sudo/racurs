import manifest from './package.json' with { type: 'json' };
import { visualIndex } from './visual-index.mjs';
import { rescheduling } from './moves.mjs';
import { accounts } from './accounts.mjs';
import { emailPattern, mailEnabled } from './mail.mjs';
import { createServer } from 'node:http';
import { documents } from './legal.mjs';
import { hasSpace, storagePath, hasApplicationTables } from './storage.mjs';
import sharp from 'sharp';
import { execFile } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startingPackage, extraLimit, galleryLimit, minimumMinutes } from './public/pricing.js';
import { categories, seedProfiles, sampleReviews } from './catalog.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
sharp.cache(false);
sharp.concurrency(1);
const production = process.env.NODE_ENV === 'production';
const origin = process.env.KADR_ORIGIN ? new URL(process.env.KADR_ORIGIN).origin : '';
const amvera = process.env.AMVERA === '1';
if (production && !origin.startsWith('https://')) {
  throw new Error('В production укажите KADR_ORIGIN с HTTPS.');
}
const demoEnabled = !amvera && (process.env.KADR_DEMO === '1' || (!production && process.env.KADR_DEMO !== '0'));
const publicDir = resolve(root, 'public');
const demoImages = new Set(seedProfiles.flatMap(profile => profile.portfolio)
  .map(url => resolve(publicDir, '.' + url).toLowerCase()));
const legalPages = documents(publicDir);
const databasePath = storagePath(process.env, true);
const dataDir = dirname(databasePath);
const requireDb = process.env.KADR_REQUIRE_DB ?? (production || amvera ? '1' : '0');
if (!['0','1'].includes(requireDb)) throw new Error('KADR_REQUIRE_DB должен быть 0 или 1.');
if (requireDb === '1') {
  if (!existsSync(databasePath) || !statSync(databasePath).isFile() || !statSync(databasePath).size) {
    throw new Error('Не найдена действующая база. Проверьте KADR_DATA_DIR.');
  }
  const check = new DatabaseSync(databasePath, { readOnly:true });
  try {
    if (!hasApplicationTables(check)) throw new Error('Не найдены таблицы Ракурса. Проверьте KADR_DATA_DIR.');
  } finally { check.close(); }
}
const db = new DatabaseSync(databasePath);
if (amvera && !process.argv.includes('--create-admin')) console.log('SQLite:', JSON.stringify(databasePath));
db.exec(`
  PRAGMA busy_timeout = 5000;
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE, password TEXT, role TEXT NOT NULL, demo_group TEXT,
    UNIQUE (demo_group, role)
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS profiles (
    id TEXT PRIMARY KEY, owner TEXT UNIQUE REFERENCES users(id), data TEXT NOT NULL, is_public INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS slots (
    id TEXT PRIMARY KEY, profile_id TEXT NOT NULL REFERENCES profiles(id), city TEXT NOT NULL, local_time TEXT NOT NULL,
    timezone TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY, client TEXT NOT NULL REFERENCES users(id), profile_id TEXT NOT NULL REFERENCES profiles(id),
    slot_id TEXT NOT NULL REFERENCES slots(id), scope TEXT NOT NULL, status TEXT NOT NULL, quote INTEGER,
    data TEXT NOT NULL, created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS order_updates (
    order_id TEXT NOT NULL REFERENCES orders(id), recipient TEXT NOT NULL,
    token TEXT NOT NULL, label TEXT NOT NULL, created INTEGER NOT NULL,
    PRIMARY KEY (order_id, recipient)
  );
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), author TEXT NOT NULL REFERENCES users(id),
    body TEXT NOT NULL, created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS photos (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id), order_id TEXT REFERENCES orders(id),
    stage TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, data BLOB NOT NULL, selected INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS reviews (
    order_id TEXT PRIMARY KEY REFERENCES orders(id), rating INTEGER NOT NULL, body TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS admin_actions (
    id INTEGER PRIMARY KEY, actor TEXT NOT NULL REFERENCES users(id), profile_id TEXT NOT NULL REFERENCES profiles(id),
    profile_name TEXT NOT NULL, action TEXT NOT NULL CHECK (action IN ('hide', 'restore')),
    reason TEXT NOT NULL, created INTEGER NOT NULL
  );
`);

const get = (sql, ...args) => db.prepare(sql).get(...args);
const all = (sql, ...args) => db.prepare(sql).all(...args);
const run = (sql, ...args) => db.prepare(sql).run(...args);
if (!all('PRAGMA table_info(slots)').some(column => column.name === 'archived')) {
  db.exec('ALTER TABLE slots ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
}

db.exec(`
  CREATE INDEX IF NOT EXISTS slots_future ON slots(profile_id, start) WHERE archived = 0;
  CREATE INDEX IF NOT EXISTS orders_profile ON orders(profile_id, created DESC);
  CREATE INDEX IF NOT EXISTS messages_order ON messages(order_id);
  CREATE INDEX IF NOT EXISTS photos_order ON photos(order_id, stage, owner);
  CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);
`);

function migrateHiddenProfiles() {
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!get("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'hidden_profiles'")) {
      db.exec(`
        CREATE TABLE hidden_profiles (
          profile_id TEXT PRIMARY KEY REFERENCES profiles(id), reason TEXT NOT NULL
        )
      `);
      // Import once, leaving any additional columns in the old table intact.
      const columns = all('PRAGMA table_info(profile_moderation)').map(column => column.name);
      if (columns.includes('profile_id')) {
        const reason = columns.includes('reason') ? "COALESCE(m.reason, '')" : "''";
        db.exec(`
          INSERT OR IGNORE INTO hidden_profiles (profile_id, reason)
          SELECT p.id, ${reason} FROM profile_moderation m JOIN profiles p ON p.id = m.profile_id
        `);
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
migrateHiddenProfiles();

const photoUrl = id => '/api/photos/' + id;
const day = 86_400_000;
const sessionAge = 30 * day;
const clockFormats = new Map();

function transaction(action) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// Upgrade the old index and the affected rows in one transaction. A pending
// booking from 1.1 gets a grace period only once, even across restarts.
transaction(() => {
  if (!all('PRAGMA table_info(orders)').some(column => column.name === 'expires_at')) {
    db.exec('ALTER TABLE orders ADD COLUMN expires_at INTEGER; DROP INDEX IF EXISTS active_slot;');
    run(`UPDATE orders SET expires_at = min(?, (SELECT start FROM slots WHERE id = orders.slot_id))
         WHERE status IN ('pending', 'quoted')`, Date.now() + day);
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS active_slot ON orders(slot_id, scope)
      WHERE status NOT IN ('cancelled', 'expired');
    CREATE INDEX IF NOT EXISTS orders_deadline ON orders(expires_at)
      WHERE status IN ('pending', 'quoted');
  `);
  if (!all('PRAGMA table_info(photos)').some(column => column.name === 'released')) {
    db.exec(`
      ALTER TABLE photos ADD COLUMN released INTEGER NOT NULL DEFAULT 0;
      UPDATE photos SET released = 1 WHERE stage = 'final'
        AND order_id IN (SELECT id FROM orders WHERE status = 'completed');
    `);
  }
});

function expireHolds() {
  const now = Date.now();
  const due = "status IN ('pending', 'quoted') AND expires_at <= ?";
  if (get('SELECT 1 FROM orders WHERE ' + due + ' LIMIT 1', now)) {
    run("UPDATE orders SET status = 'expired' WHERE " + due, now);
  }
}
expireHolds();

function localTimestamp(local, timezone) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) throw fault(400, 'Укажите дату и время съёмки.');
  if (!clockFormats.has(timezone)) {
    try {
      clockFormats.set(timezone, new Intl.DateTimeFormat('sv-SE', {
        timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }));
    } catch { throw fault(400, 'Выберите часовой пояс.'); }
  }
  const exact = Date.parse(local + ':00Z');
  if (!Number.isFinite(exact)) throw fault(400, 'Укажите корректные дату и время.');
  const formatter = clockFormats.get(timezone);
  let candidate = exact;
  for (let i = 0; i < 3; i++) {
    const displayed = formatter.format(candidate).replace(' ', 'T');
    if (displayed === local) return candidate;
    candidate += exact - Date.parse(displayed + ':00Z');
  }
  throw fault(400, 'Укажите существующие дату и время.');
}

let demoDate;
function refreshDemoSchedule() {
  const dateKey = new Date().toISOString().slice(0, 10);
  if (!demoEnabled || dateKey === demoDate) return;
  for (const [index, profile] of seedProfiles.entries()) {
    run('INSERT OR IGNORE INTO profiles (id, owner, data, is_public) VALUES (?, NULL, ?, 1)', profile.id, JSON.stringify(profile));
    const today = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone: profile.timezone }).format();
    for (let offset = 1 + index % 3; offset <= 28; offset += 2) {
      const date = new Date(Date.parse(today + 'T00:00:00Z') + offset * day).toISOString().slice(0, 10);
      for (const hour of ['11:00', '16:00']) {
        const local = date + 'T' + hour;
        const start = localTimestamp(local, profile.timezone);
        run(`
          INSERT OR IGNORE INTO slots (id, profile_id, city, local_time, timezone, start, end) VALUES (?, ?, ?, ?, ?, ?, ?)
        `, profile.id + '-' + local, profile.id, profile.city, local, profile.timezone, start, start + 2 * 3_600_000);
      }
    }
  }
  demoDate = dateKey;
}
function fault(status, message) {
  return Object.assign(new Error(message), { status });
}
const clean = (value, max = 200) => typeof value === 'string' ? value.trim().slice(0, max) : '';
function integer(value, minimum, maximum, message = 'Проверьте числовые поля.') {
  if ((typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === '') throw fault(400, message);
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < minimum || number > maximum) throw fault(400, message);
  return number;
}
function required(value, max, message) {
  const result = clean(value, max);
  if (!result) throw fault(400, message);
  return result;
}
const encode = value => JSON.stringify(value);
const hash = value => createHash('sha256').update(value).digest('hex');
const random = () => randomBytes(32).toString('hex');
const deriveKey = promisify(scrypt);
async function passwordRecord(password, salt = randomBytes(16).toString('hex')) {
  return salt + ':' + (await deriveKey(password, salt, 64)).toString('hex');
}
async function goodPassword(password, record) {
  if (!record || typeof password !== 'string' || password.length > 200) return false;
  const actual = await passwordRecord(password, record.split(':')[0]);
  const stored = Buffer.from(record);
  const candidate = Buffer.from(actual);
  return stored.length === candidate.length && timingSafeEqual(candidate, stored);
}

function cookie(req, res, name, value, maxAge) {
  const secure = production || req.socket.encrypted || req.headers['x-forwarded-proto']?.split(',')[0].trim() === 'https';
  res.appendHeader('Set-Cookie', `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
}
function requestContext(req, res) {
  const cookies = Object.fromEntries((req.headers.cookie || '').split(';').map(part => part.trim().split(/=(.*)/s)));
  let group = cookies.kadr_demo;
  if (demoEnabled && !/^[a-f0-9]{64}$/.test(group || '')) {
    group = random();
    cookie(req, res, 'kadr_demo', group, sessionAge / 1000);
  }
  const token = cookies.kadr_session ? hash(cookies.kadr_session) : '';
  const user = token ? get(
    'SELECT users.* FROM sessions JOIN users ON sessions.user_id = users.id WHERE token = ? AND expires > ?', token, Date.now(),
  ) : null;
  if (!demoEnabled && user?.demo_group) return { req, res, user: null, group, token };
  return { req, res, user, group: user?.demo_group || group, token };
}
function signIn(ctx, user, secondStep = false) {
  if (ctx.token) run('DELETE FROM sessions WHERE token = ?', ctx.token);
  const token = random();
  const maxAge = user.role === 'admin' ? day / 3 : sessionAge;
  run('DELETE FROM sessions WHERE expires <= ?', Date.now());
  run('INSERT INTO sessions (token, user_id, expires, second_step) VALUES (?, ?, ?, ?)',
    hash(token), user.id, Date.now() + maxAge, Number(secondStep));
  cookie(ctx.req, ctx.res, 'kadr_session', token, maxAge / 1000);
  return publicUser(user);
}
function publicUser(user) {
  if (!user) return null;
  const result = { id: user.id, name: user.name, role: user.role, demo: Boolean(user.demo_group) };
  if (!user.demo_group) Object.assign(result, { email: user.email, emailVerified: Boolean(user.email_verified) });
  return result;
}
function authenticated(ctx, role) {
  if (!ctx.user) throw fault(401, 'Войдите в аккаунт, чтобы продолжить.');
  if (role && ctx.user.role !== role) throw fault(403, 'Это действие доступно в другой роли.');
  return ctx.user;
}
function emailAddress(value, legacyLogin = false) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const valid = legacyLogin ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) : emailPattern.test(email);
  if (email.length > 254 || !valid) throw fault(400, 'Укажите корректный адрес почты.');
  return email;
}

async function body(req, limit = 128 * 1024) {
  if (req.headers['sec-fetch-site'] === 'cross-site') throw fault(403, 'Действие доступно на сайте «Ракурс».');
  if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] || '')) throw fault(415, 'Требуется JSON.');
  if (Number(req.headers['content-length']) > limit) {
    req.resume();
    throw fault(413, 'Файл слишком большой.');
  }
  let size = 0;
  let tooLarge = false;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) tooLarge = true;
    if (!tooLarge) chunks.push(chunk);
  }
  if (tooLarge) throw fault(413, 'Файл слишком большой.');
  try {
    const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error();
    return result;
  } catch { throw fault(400, 'Не удалось прочитать данные формы.'); }
}

function profileRecord(id, publicOnly = true) {
  const row = get(`
    SELECT p.*, m.profile_id IS NOT NULL AS moderated
    FROM profiles p LEFT JOIN hidden_profiles m ON m.profile_id = p.id
    WHERE p.id = ? AND (? = 0 OR (p.is_public = 1 AND m.profile_id IS NULL))
  `, id, Number(publicOnly));
  if (!row || (!demoEnabled && row.owner === null)) throw fault(404, 'Профиль фотографа не найден.');
  return {
    ...JSON.parse(row.data), id: row.id, owner: row.owner,
    published: Boolean(row.is_public), moderated: Boolean(row.moderated),
  };
}
function availableSlots(id, scope) {
  return all(`
    SELECT id, city, local_time AS localTime, timezone, start, (end - start) / 60000 AS minutes
    FROM slots
    WHERE profile_id = ? AND archived = 0 AND start > ? AND NOT EXISTS (
      SELECT 1 FROM orders WHERE orders.slot_id = slots.id AND orders.status NOT IN ('cancelled', 'expired') AND scope = ?
    ) ORDER BY start
  `, id, Date.now(), scope);
}
function withPublicDetails(profile, group, detail = false) {
  const { owner, published, moderated, ...safe } = profile;
  if (detail) {
    safe.reviews = safe.demo ? sampleReviews : all(`
      SELECT users.name, reviews.rating, reviews.body AS text FROM orders
      JOIN reviews ON reviews.order_id = orders.id JOIN users ON orders.client = users.id
      WHERE orders.profile_id = ? ORDER BY orders.created DESC
    `, profile.id);
  }
  if (!safe.demo) {
    const stats = get(`
      SELECT avg(r.rating) AS rating, count(*) AS reviewCount FROM orders o
      JOIN reviews r ON r.order_id = o.id WHERE o.profile_id = ?
    `, profile.id);
    Object.assign(safe, stats);
  }
  // Preserve oversized legacy packages in the studio, but stop offering them for new bookings.
  safe.packages = safe.packages.filter(item => item.photos <= galleryLimit);
  if (!safe.packages.length) return null;
  if (detail) safe.packages = safe.packages.map(item => ({ ...item, version: offerVersion(profile, item) }));
  const minDuration = minimumMinutes(safe);
  const slots = availableSlots(profile.id, safe.demo ? group : '').filter(slot => slot.minutes >= minDuration && safe.cities.includes(slot.city));
  safe.next = slots[0] || null;
  // Keep the first slot and later increases in capacity per city and day.
  // A longer slot may fit a less expensive package.
  const longest = new Map();
  safe.availability = slots.filter(slot => {
    const key = slot.city + ' ' + slot.localTime.slice(0, 10);
    if ((longest.get(key) || 0) >= slot.minutes) return false;
    longest.set(key, slot.minutes);
    return true;
  });
  safe.price = startingPackage(safe, safe.next).price;
  if (detail) safe.slots = slots;
  return safe;
}

function offerVersion(profile, item) {
  return hash(encode([profile.id, profile.name, profile.terms, profile.types, item]));
}

function savedProfile(user, input) {
  const cities = Array.isArray(input.cities) ? [...new Set(input.cities.map(city => clean(city, 100)).filter(Boolean))] : [];
  const types = Array.isArray(input.types) ? [...new Set(input.types.map(type => clean(type, 70)).filter(Boolean))] : [];
  if (!cities.length || cities.length > 20 || !types.length || types.length > 20) {
    throw fault(400, 'Укажите от одного до 20 городов и видов съёмок.');
  }
  const photoIds = Array.isArray(input.portfolio) ? [...new Set(input.portfolio)] : [];
  if (photoIds.length > 12) throw fault(400, 'В портфолио можно добавить до 12 работ.');
  const portfolio = photoIds.map(id => {
    if (typeof id !== 'string' || !get("SELECT id FROM photos WHERE id = ? AND owner = ? AND stage = 'portfolio'", id, user.id)) {
      throw fault(400, 'В портфолио можно добавить свои загруженные работы.');
    }
    return photoUrl(id);
  });
  const existing = get('SELECT id FROM profiles WHERE owner = ?', user.id);
  let packages = [];
  if (Array.isArray(input.packages)) {
    packages = input.packages.slice(0, 8).map((item, index) => {
      if (!item || typeof item !== 'object') throw fault(400, 'Заполните условия пакета.');
      return {
        id: 'package-' + index,
        name: required(item.name, 80, 'Введите название пакета.'),
        price: integer(item.price, 1, 10_000_000),
        photos: integer(item.photos, 1, galleryLimit, 'В пакете должно быть от 1 до 250 готовых фото.'),
        duration: integer(item.duration, 15, 720),
        extra: integer(item.extra, 0, 10_000_000),
      };
    });
  }
  if (!packages.length) throw fault(400, 'Добавьте хотя бы один пакет съёмки.');
  const profile = {
    id: existing?.id || user.id,
    name: required(input.name, 90, 'Укажите имя в профиле.'),
    city: cities[0], cities, types, portfolio, packages,
    about: clean(input.about, 1800), terms: clean(input.terms, 1500),
    timezone: clean(input.timezone, 70) || 'Europe/Moscow',
  };
  localTimestamp('2030-01-15T12:00', profile.timezone);
  if (input.published && !portfolio.length) throw fault(400, 'Добавьте хотя бы одну работу перед публикацией.');
  run(`
    INSERT INTO profiles (id, owner, data, is_public) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, is_public = excluded.is_public
  `, profile.id, user.id, encode(profile), Number(Boolean(input.published)));
  return profileRecord(profile.id, false);
}

// Only the latest unread event per side is needed. A stale acknowledgement
// must never clear a more recent event from another browser.
function notifyOrder(id, recipient, label) {
  run(`INSERT INTO order_updates(order_id,recipient,token,label,created) VALUES(?,?,?,?,?)
    ON CONFLICT(order_id,recipient) DO UPDATE SET
      token=excluded.token, label=excluded.label, created=excluded.created`,
    id, recipient, randomUUID(), label, Date.now());
}
function updates(user) {
  return all(`SELECT n.order_id AS id, n.token, n.label, n.created FROM order_updates n
    JOIN orders o ON o.id=n.order_id JOIN profiles p ON p.id=o.profile_id
    WHERE n.recipient=? AND (o.client=? OR p.owner=? OR
      (p.owner IS NULL AND o.scope=? AND ?='photographer'))
    ORDER BY n.created DESC`, user.role, user.id, user.id, user.demo_group, user.role);
}

function getOrder(ctx, id) {
  const user = authenticated(ctx);
  const order = get(`
    SELECT orders.*, users.name AS client_name, users.demo_group AS client_group,
      profiles.owner, profiles.data AS profile_data, slots.start AS slot_start
    FROM orders JOIN slots ON orders.slot_id = slots.id
    JOIN users ON orders.client = users.id JOIN profiles ON orders.profile_id = profiles.id WHERE orders.id = ?
  `, id);
  const profile = order && JSON.parse(order.profile_data);
  const ownsProfile = order && (order.owner === user.id ||
    (profile.demo && user.role === 'photographer' && user.demo_group && user.demo_group === order.scope && order.client_group === order.scope));
  if (!order || (order.client !== user.id && !ownsProfile)) throw fault(404, 'Заказ не найден.');
  return { order, profile, ownsProfile };
}
function orderView(row) {
  const data = JSON.parse(row.data);
  const profile = JSON.parse(row.profile_data);
  return {
    ...data, id: row.id, profileId: row.profile_id, photographer: profile.name, client: row.client_name,
    status: row.status, quote: row.quote, created: row.created, start: row.slot_start,
    expiresAt: ['pending', 'quoted'].includes(row.status) ? row.expires_at : null,
  };
}
const moves = rescheduling({ get, run, getOrder, availableSlots, orderDetail, notifyOrder, fault, randomUUID });
function orderDetail(ctx, id, after = 0, knownGallery = null) {
  const { order, ownsProfile } = getOrder(ctx, id);
  const messages = all(`
    SELECT messages.id, users.name, messages.author, messages.body, messages.created
    FROM messages JOIN users ON messages.author = users.id WHERE messages.order_id = ? AND messages.id > ? ORDER BY messages.id
  `, id, after).map(({ author, ...message }) => ({ ...message, mine: author === ctx.user.id }));
  const gallery = order.status === 'cancelled' && !ownsProfile ? [] : all(`
    SELECT id, stage, name, selected, released FROM photos
    WHERE order_id = ? AND (stage = 'proof' OR released = 1 OR ? = 1) ORDER BY rowid
  `, id, Number(ownsProfile)).map(photo => ({ ...photo, url: photoUrl(photo.id) }));
  const galleryVersion = hash(encode(gallery));
  return {
    notice: get('SELECT token FROM order_updates WHERE order_id=? AND recipient=?', id, ctx.user.role)?.token || null,
    ...orderView(order), ...moves.details(order), photographerSide: ownsProfile, messages, galleryVersion,
    gallery: galleryVersion === knownGallery ? undefined : gallery,
    review: get('SELECT rating, body FROM reviews WHERE order_id = ?', id) || null,
  };
}

function createOrder(ctx, input) {
  expireHolds();
  const user = authenticated(ctx, 'client');
  const profile = profileRecord(required(input.profileId, 120, 'Выберите фотографа.'));
  if (profile.demo && !user.demo_group) throw fault(403, 'Для пробной заявки войдите как демо-клиент.');
  if (user.demo_group && !profile.demo) throw fault(403, 'Для заказа у зарегистрированного фотографа войдите в свой аккаунт.');
  const item = profile.packages.find(candidate => candidate.id === input.packageId);
  if (!item || item.photos > galleryLimit || input.offerVersion !== offerVersion(profile, item)) {
    throw fault(409, 'Пакет или условия изменились. Проверьте обновлённые условия и подтвердите заявку ещё раз.');
  }
  const slot = get('SELECT * FROM slots WHERE id = ? AND profile_id = ? AND archived = 0 AND start > ?',
    clean(input.slotId, 120), profile.id, Date.now());
  if (!slot || slot.end - slot.start < item.duration * 60000 || !profile.cities.includes(slot.city)) {
    throw fault(409, 'Это время уже недоступно для выбранного пакета.');
  }
  const type = clean(input.type, 70);
  if (!profile.types.includes(type)) throw fault(409, 'Выберите вид съёмки фотографа.');
  const extra = integer(input.extra, 0, extraLimit(item), 'С учётом доплат можно заказать до 250 готовых фото.');
  const total = item.price + extra * item.extra;
  if (input.expectedPrice !== total || input.expectedDuration !== item.duration || input.expectedPhotos !== item.photos) {
    throw fault(409, 'Пакет обновился. Проверьте стоимость и условия перед отправкой.');
  }
  const scope = user.demo_group || '';
  const id = randomUUID();
  const data = {
    city: slot.city, localTime: slot.local_time, timezone: slot.timezone, type, package: item, terms: profile.terms || '',
    location: clean(input.location, 300), notes: clean(input.notes, 2000),
    extra, total,
  };
  const now = Date.now();
  if (slot.start <= now) throw fault(409, 'Съёмка уже началась. Выберите другое время.');
  const result = run(`
    INSERT INTO orders (id, client, profile_id, slot_id, scope, status, quote, data, created, expires_at)
    VALUES (?, ?, ?, ?, ?, 'pending', NULL, ?, ?, ?)
    ON CONFLICT(slot_id, scope) WHERE status NOT IN ('cancelled', 'expired') DO NOTHING
  `, id, user.id, profile.id, slot.id, scope, encode(data), now, Math.min(slot.start, now + day));
  if (!result.changes) throw fault(409, 'Это время занято. Выберите другое свободное время.');
  notifyOrder(id, 'photographer', 'Новая заявка');
  return orderDetail(ctx, id);
}

function promisedPhotos(order) {
  const data = JSON.parse(order.data);
  return data.package.photos + data.extra;
}

// Old versions could finish after just one photo. Keep those downloads and
// reviews, and allow the remaining finals to be delivered without reopening.
function canDeliver(order) {
  if (order.status === 'confirmed') return true;
  if (order.status !== 'completed') return false;
  const { count } = get("SELECT count(*) AS count FROM photos WHERE order_id = ? AND stage = 'final' AND released = 1", order.id);
  return count < promisedPhotos(order);
}

function transition(ctx, id, action, input) {
  expireHolds();
  const { order, ownsProfile } = getOrder(ctx, id);
  const { status } = order;
  if (status === 'expired' || (['pending', 'quoted'].includes(status) &&
      Math.min(order.slot_start, order.expires_at) <= Date.now())) {
    throw fault(409, 'Срок заявки истёк. Выберите новое время.');
  }
  if (ownsProfile && action === 'confirm' && status === 'pending') {
    run("UPDATE orders SET status = 'confirmed' WHERE id = ?", id);
  } else if (ownsProfile && action === 'quote' && ['pending', 'quoted'].includes(status)) {
    const deadline = status === 'pending' ? Math.min(order.slot_start, Date.now() + day) : order.expires_at;
    run("UPDATE orders SET status = 'quoted', quote = ?, expires_at = ? WHERE id = ?",
      integer(input.quote, 1, 100_000_000, 'Укажите корректную стоимость в рублях.'), deadline, id);
  } else if (!ownsProfile && action === 'accept' && status === 'quoted') {
    if (input.quote !== order.quote) throw fault(409, 'Цена обновилась. Проверьте сумму в заказе.');
    run("UPDATE orders SET status = 'confirmed' WHERE id = ?", id);
  } else if (action === 'cancel' && ['pending', 'quoted', 'confirmed'].includes(status)) {
    run("UPDATE orders SET status = 'cancelled' WHERE id = ?", id);
  } else if (ownsProfile && action === 'publish' && canDeliver(order)) {
    const result = run("UPDATE photos SET released = 1 WHERE order_id = ? AND stage = 'final' AND released = 0", id);
    if (!result.changes) throw fault(400, 'Загрузите новые готовые фотографии для передачи.');
    const { count } = get("SELECT count(*) AS count FROM photos WHERE order_id = ? AND stage = 'final'", id);
    if (count >= promisedPhotos(order)) run("UPDATE orders SET status = 'completed' WHERE id = ?", id);
  } else {
    throw fault(409, 'Действие недоступно в текущем статусе.');
  }
  notifyOrder(id, ownsProfile ? 'client' : 'photographer', {
    confirm: 'Заказ подтверждён', quote: 'Новая цена', accept: 'Цена принята',
    cancel: 'Заказ отменён', publish: 'Готовые фото переданы',
  }[action]);
  return orderDetail(ctx, id);
}

let decoding = 0;
async function validateImage(input, portfolio = false) {
  const source = typeof input.data === 'string' ? input.data : '';
  if (source.length > 8_000_000) throw fault(413, 'Размер одной фотографии — до 6 МБ.');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(source)) throw fault(400, 'Некорректное изображение.');
  const bytes = Buffer.from(source, 'base64');
  if (bytes.length > 6_000_000) throw fault(413, 'Размер одной фотографии — до 6 МБ.');
  let mime;
  if (bytes.length > 12 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) mime = 'image/jpeg';
  if (bytes.length > 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) mime = 'image/png';
  if (bytes.length > 16 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') mime = 'image/webp';
  if (!mime) throw fault(400, 'Загрузите фото в формате JPG, PNG или WebP.');
  if (decoding >= 1) throw fault(429, 'Загрузка занята. Повторите через несколько секунд.');
  decoding++;
  try {
    const image = sharp(bytes, { limitInputPixels: 64_000_000, failOn: 'warning' });
    const meta = await image.metadata();
    if ('image/' + meta.format !== mime || meta.pages > 1) throw new Error();
    if (portfolio) {
      // Apply orientation before stripping EXIF, XMP and other metadata. Keep the original dimensions.
      image.autoOrient();
      if (meta.format === 'jpeg') image.jpeg({ quality:95, chromaSubsampling:'4:4:4' });
      if (meta.format === 'webp') image.webp({ quality:95, effort:3 });
      if (meta.format === 'png') image.png({ compressionLevel:7 });
      const cleanBytes = await image.toBuffer();
      if (cleanBytes.length > 6_000_000) throw fault(413, 'После обработки фото больше 6 МБ. Уменьшите разрешение.');
      return { bytes:cleanBytes, mime };
    }
    await image.resize(32, 32).png().toBuffer();
    return { bytes, mime };
  } catch (error) {
    if (error.status === 413) throw error;
    throw fault(400, 'Нужна читаемая фотография до 64 Мп без анимации.');
  } finally { decoding--; }
}

function upload(user, input, { bytes, mime }, stage, order = null) {
  if (!hasSpace(dataDir, bytes.length * 3)) throw fault(507, 'Недостаточно места для загрузки. Обратитесь в поддержку.');
  const orderId = order?.id ?? null;
  if (order) {
    const limit = Math.max(galleryLimit, promisedPhotos(order));
    const { count } = get('SELECT count(*) AS count FROM photos WHERE order_id = ? AND stage = ?', order.id, stage);
    if (count >= limit) throw fault(400, `Достигнут лимит загрузок (${limit}).`);
  } else {
    // Limit temporary storage, not lifetime uploads. Never evict a saved work,
    // including works in a hidden or unpublished profile.
    const files = all("SELECT id FROM photos WHERE owner = ? AND order_id IS NULL AND stage = 'portfolio' ORDER BY rowid", user.id);
    if (files.length >= 50) {
      const row = get('SELECT data FROM profiles WHERE owner = ?', user.id);
      const keep = new Set(row ? JSON.parse(row.data).portfolio : []);
      const stale = files.find(file => !keep.has(photoUrl(file.id)));
      if (!stale) throw fault(409, 'Сначала освободите место в портфолио.');
      run('DELETE FROM photos WHERE id = ?', stale.id);
    }
  }
  const id = randomUUID();
  const name = clean(input.name, 120).replace(/[\\/\u0000-\u001f]/g, '') || 'Кадр';
  run('INSERT INTO photos (id, owner, order_id, stage, name, mime, data) VALUES (?, ?, ?, ?, ?, ?, ?)',
    id, user.id, orderId, stage, name, mime, bytes);
  return { id, url: photoUrl(id), name, stage };
}

function json(res, value, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(encode(value));
}

const normalizeSearch = value => String(value ?? '').toLocaleLowerCase('ru').replaceAll('ё', 'е');
db.function('normalize_search', { deterministic: true }, normalizeSearch);
const adminPageSize = 25;

async function adminApi(ctx, path, query) {
  const { req, res } = ctx;
  const user = authenticated(ctx, 'admin');
  if (req.method === 'GET') {
    const page = integer(query.get('page') ?? 1, 1, 1_000_000, 'Проверьте номер страницы.');
    const offset = (page - 1) * adminPageSize;
    const search = normalizeSearch(clean(query.get('q'), 100));
    const status = clean(query.get('status'), 30);
    let rows;
    if (path === '/api/admin/summary') {
      const people = get(`SELECT count(*) FILTER(WHERE role='client') AS clients,
        count(*) FILTER(WHERE role='photographer') AS photographers FROM users WHERE demo_group IS NULL`);
      const orders = all(`SELECT o.status, count(*) AS count,
        sum(coalesce(o.quote, json_extract(o.data,'$.total'))) AS amount
        FROM orders o JOIN profiles p ON p.id=o.profile_id WHERE p.owner IS NOT NULL AND o.scope=''
        GROUP BY o.status ORDER BY o.status`);
      return json(res, { ...people, orders });
    }
    if (path === '/api/admin/profiles') {
      rows = all(`
        SELECT p.id, json_extract(p.data, '$.name') AS name, json_extract(p.data, '$.cities') AS cities,
          p.is_public AS published, m.profile_id IS NOT NULL AS moderated, p.owner IS NULL AS demo
        FROM profiles p LEFT JOIN hidden_profiles m ON m.profile_id = p.id
        WHERE (? OR p.owner IS NOT NULL) AND instr(normalize_search(json_extract(p.data, '$.name') || ' ' || coalesce(json_extract(p.data, '$.cities'), '') || ' ' || p.id), ?) > 0
          AND (? = '' OR ? = CASE WHEN m.profile_id IS NOT NULL THEN 'hidden' WHEN p.is_public = 1 THEN 'published' ELSE 'draft' END)
        ORDER BY p.rowid DESC LIMIT ? OFFSET ?
      `, Number(demoEnabled), search, status, status, adminPageSize + 1, offset).map(row => ({ ...row, cities: JSON.parse(row.cities || '[]') }));
    } else if (path === '/api/admin/orders') {
      rows = all(`
        SELECT o.id, o.status, json_extract(o.data, '$.type') AS type, s.local_time AS localTime,
          s.city, coalesce(o.quote, json_extract(o.data, '$.total')) AS price,
          json_extract(p.data, '$.name') AS photographer, p.owner IS NULL AS demo
        FROM orders o JOIN profiles p ON p.id = o.profile_id JOIN slots s ON s.id = o.slot_id
        WHERE (? OR (p.owner IS NOT NULL AND o.scope='')) AND instr(o.id, ?) > 0 AND (? = '' OR o.status = ?)
        ORDER BY o.created DESC, o.id DESC LIMIT ? OFFSET ?
      `, Number(demoEnabled), search.replace(/^#/, ''), status, status, adminPageSize + 1, offset);
    } else if (path === '/api/admin/actions') {
      rows = all(`
        SELECT a.id, a.profile_id AS profileId, a.profile_name AS profile, a.action, a.reason, a.created, u.name AS actor,
          u.email AS actorEmail
        FROM admin_actions a JOIN users u ON u.id = a.actor
        WHERE (? OR EXISTS(SELECT 1 FROM profiles p WHERE p.id=a.profile_id AND p.owner IS NOT NULL))
        ORDER BY a.id DESC LIMIT ? OFFSET ?
      `, Number(demoEnabled), adminPageSize + 1, offset);
    }
    if (rows) return json(res, { items: rows.slice(0, adminPageSize), hasNext: rows.length > adminPageSize });

    const detail = path.match(/^\/api\/admin\/profiles\/([\w-]+)$/);
    if (detail) {
      const { id, name, cities, types, portfolio, about, published, moderated, demo } = profileRecord(detail[1], false);
      const reason = moderated ? get('SELECT reason FROM hidden_profiles WHERE profile_id = ?', id)?.reason ?? '' : '';
      return json(res, { id, name, cities, types, portfolio, about, published, moderated, demo, reason });
    }
  }
  const moderation = path.match(/^\/api\/admin\/profiles\/([\w-]+)\/moderation$/);
  if (req.method === 'PUT' && moderation) {
    const input = await body(req, 4096);
    if (typeof input.hidden !== 'boolean') throw fault(400, 'Выберите действие с профилем.');
    const reason = input.hidden ? required(input.reason, 500, 'Укажите причину скрытия.') : clean(input.reason, 500);
    db.exec('BEGIN IMMEDIATE');
    try {
      const profile = profileRecord(moderation[1], false);
      if (profile.moderated !== input.hidden) {
        if (input.hidden) run('INSERT INTO hidden_profiles (profile_id, reason) VALUES (?, ?)', profile.id, reason);
        else run('DELETE FROM hidden_profiles WHERE profile_id = ?', profile.id);
        run('INSERT INTO admin_actions (actor, profile_id, profile_name, action, reason, created) VALUES (?, ?, ?, ?, ?, ?)',
          user.id, profile.id, profile.name, input.hidden ? 'hide' : 'restore', reason, Date.now());
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    if (!input.hidden) scheduleIndex();
    return json(res, { hidden: input.hidden });
  }
  throw fault(404, 'Страница не найдена.');
}

const accountApi = accounts({
  db, get, run, transaction, body, json, fault, emailAddress, required, hash, random,
  passwordRecord, goodPassword, signIn, publicUser, authenticated, cookie,
});

const index = visualIndex(db, demoEnabled);
let preparation;
function scheduleIndex() {
  clearTimeout(preparation);
  preparation = setTimeout(() => {
    try { index.prepare(); }
    catch { console.warn('Подготовка индекса отложена до следующего поиска.'); }
  }, 1500);
  preparation.unref();
}

async function api(ctx, path, query) {
  const { req, res, user, group } = ctx;
  const method = req.method;
  if (method === 'GET' || method === 'DELETE') expireHolds();
  if (method === 'GET' && path === '/api/session') return json(res, { user: publicUser(user), demoEnabled, mailEnabled });
  if (method === 'GET' && path === '/api/visual-index') return json(res, index.read(query.has('wait')));
  if (method === 'GET' && path === '/api/catalog') {
    refreshDemoSchedule();
    const profiles = all(`
      SELECT id, data FROM profiles WHERE is_public = 1 AND (? OR owner IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM hidden_profiles WHERE profile_id = profiles.id) ORDER BY owner IS NULL, rowid
    `, Number(demoEnabled)).map(({ id, data }) =>
      withPublicDetails({ ...JSON.parse(data), id }, group)).filter(Boolean);
    return json(res, { profiles, categories: [...new Set([...categories, ...profiles.flatMap(profile => profile.types)])] });
  }
  if (method === 'GET' && /^\/api\/profiles\/[\w-]+$/.test(path)) {
    refreshDemoSchedule();
    const details = withPublicDetails(profileRecord(path.split('/').at(-1)), group, true);
    if (!details) throw fault(404, 'У фотографа пока нет доступных пакетов.');
    return json(res, details);
  }
  if (method === 'POST' && (path === '/api/admin/login' || path === '/api/admin/confirm' ||
      (path.startsWith('/api/auth/') && !['/api/auth/logout', '/api/auth/demo'].includes(path)))) {
    return accountApi(ctx, path);
  }
  if (path.startsWith('/api/admin/')) return adminApi(ctx, path, query);
  if (demoEnabled && method === 'POST' && path === '/api/auth/demo') {
    const input = await body(req);
    const role = input.role === 'photographer' ? 'photographer' : 'client';
    let account = get('SELECT * FROM users WHERE demo_group = ? AND role = ?', group, role);
    if (!account) {
      const id = randomUUID();
      run('INSERT INTO users (id, name, email, password, role, demo_group) VALUES (?, ?, NULL, NULL, ?, ?)', id,
        role === 'photographer' ? 'Демо-фотограф' : 'Демо-клиент', role, group);
      account = get('SELECT * FROM users WHERE id = ?', id);
    }
    return json(res, { user: signIn(ctx, account) });
  }
  if (method === 'POST' && path === '/api/auth/logout') {
    await body(req);
    run('DELETE FROM sessions WHERE token = ?', ctx.token);
    cookie(req, res, 'kadr_session', '', 0);
    return json(res, { user: null });
  }
  if (path === '/api/studio' && method === 'GET') {
    authenticated(ctx, 'photographer');
    const row = get('SELECT id FROM profiles WHERE owner = ?', user.id);
    const profile = row ? profileRecord(row.id, false) : null;
    const slots = profile ? all(`
      SELECT id, city, local_time AS localTime, timezone, start, (end - start) / 60000 AS minutes,
      EXISTS(SELECT 1 FROM orders WHERE orders.slot_id = slots.id AND status NOT IN ('cancelled', 'expired')) AS booked
      FROM slots WHERE profile_id = ? AND archived = 0 AND start > ? ORDER BY start
    `, profile.id, Date.now()) : [];
    return json(res, { profile, slots });
  }
  if (path === '/api/studio/profile' && method === 'PUT') {
    authenticated(ctx, 'photographer');
    if (user.demo_group) throw fault(403, 'Для публикации профиля зарегистрируйтесь как фотограф.');
    const input = await body(req);
    const saved = transaction(() => savedProfile(user, input));
    if (saved.published) scheduleIndex();
    return json(res, saved);
  }
  if (path === '/api/studio/portfolio' && method === 'POST') {
    authenticated(ctx, 'photographer');
    if (user.demo_group) throw fault(403, 'Для публикации профиля зарегистрируйтесь как фотограф.');
    const input = await body(req, 8_200_000);
    const image = await validateImage(input, true);
    return json(res, transaction(() => upload(user, input, image, 'portfolio')), 201);
  }
  if (path === '/api/studio/slots' && method === 'POST') {
    authenticated(ctx, 'photographer');
    const input = await body(req);
    const existing = get('SELECT id FROM profiles WHERE owner = ?', user.id);
    if (!existing) throw fault(400, 'Сначала сохраните профиль фотографа.');
    const profile = profileRecord(existing.id, false);
    const city = clean(input.city, 100);
    if (!profile.cities.includes(city)) throw fault(400, 'Выберите город из профиля.');
    const timezone = clean(input.timezone, 70) || profile.timezone;
    const local = clean(input.localTime, 16);
    localTimestamp(local, timezone);
    const minimum = minimumMinutes(profile);
    if (!Number.isFinite(minimum)) throw fault(400, 'Сначала исправьте количество кадров в пакете.');
    const duration = integer(input.minutes, minimum, 720, `Интервал должен длиться от ${minimum} до 720 минут.`) * 60000;
    const count = integer(input.count ?? 1, 1, 12, 'Укажите от 1 до 12 интервалов.');
    const step = integer(input.step ?? 7, 1, 7);
    if (![1,7].includes(step)) throw fault(400, 'Выберите ежедневное или еженедельное повторение.');
    const base = Date.parse(local + ':00Z');
    transaction(() => {
      for (let i = 0; i < count; i++) {
        const time = new Date(base + i * step * day).toISOString().slice(0, 16);
        const start = localTimestamp(time, timezone);
        const end = start + duration;
        if (start <= Date.now()) throw fault(400, 'Выберите время в будущем.');
        if (get('SELECT id FROM slots WHERE profile_id = ? AND archived = 0 AND start < ? AND end > ?', profile.id, end, start)) {
          throw fault(409, 'Пересечение с другим интервалом ' + time.replace('T', ' ') + '. Время не добавлено.');
        }
        run('INSERT INTO slots (id, profile_id, city, local_time, timezone, start, end) VALUES (?, ?, ?, ?, ?, ?, ?)',
          randomUUID(), profile.id, city, time, timezone, start, end);
      }
    });
    return json(res, { ok: true, count }, 201);
  }
  const slotPath = path.match(/^\/api\/studio\/slots\/([\w-]+)$/);
  if (slotPath && method === 'DELETE') {
    authenticated(ctx, 'photographer');
    await body(req);
    const result = run(`
      UPDATE slots SET archived = 1 WHERE id = ? AND archived = 0
      AND profile_id IN (SELECT id FROM profiles WHERE owner = ?)
      AND NOT EXISTS (SELECT 1 FROM orders WHERE orders.slot_id = slots.id AND status NOT IN ('cancelled', 'expired'))
    `, slotPath[1], user.id);
    if (!result.changes) throw fault(409, 'Время уже связано с заказом.');
    return json(res, { ok: true });
  }
  if (method === 'GET' && path === '/api/updates') return json(res, updates(authenticated(ctx)));
  if (method === 'GET' && path === '/api/orders') {
    authenticated(ctx);
    const orders = all(`
      SELECT orders.*, users.name AS client_name, profiles.data AS profile_data, slots.start AS slot_start
      FROM orders JOIN slots ON orders.slot_id = slots.id JOIN users ON orders.client = users.id JOIN profiles ON orders.profile_id = profiles.id
      WHERE orders.client = ? OR profiles.owner = ? OR
        (profiles.owner IS NULL AND orders.scope = users.demo_group AND orders.scope = ? AND ? = 'photographer')
      ORDER BY orders.created DESC
    `, user.id, user.id, user.demo_group, user.role);
    return json(res, orders.map(orderView));
  }
  if (method === 'POST' && path === '/api/orders') {
    const input = await body(req);
    return json(res, transaction(() => createOrder(ctx, input)), 201);
  }
  const orderPath = path.match(/^\/api\/orders\/([\w-]+)(?:\/([\w-]+))?$/);
  if (orderPath) {
    const [, id, action] = orderPath;
    if (method === 'GET' && action === 'times') {
      const { order } = getOrder(ctx, id);
      return json(res, moves.choices(order));
    }
    if (method === 'GET' && !action) {
      const after = integer(query.get('after') ?? 0, 0, Number.MAX_SAFE_INTEGER);
      return json(res, orderDetail(ctx, id, after, query.get('gallery')));
    }
    if (method === 'POST') {
      getOrder(ctx, id);
      const input = await body(req, action === 'photos' ? 8_200_000 : 128 * 1024);
      const { order, ownsProfile } = getOrder(ctx, id);
      if (['propose', 'approve', 'decline'].includes(action)) {
        return json(res, transaction(() => moves.change(ctx, id, action, input)));
      }
      if (['confirm', 'quote', 'accept', 'cancel', 'publish'].includes(action)) {
        return json(res, transaction(() => transition(ctx, id, action, input)));
      }
      if (action === 'read') {
        run('DELETE FROM order_updates WHERE order_id=? AND recipient=? AND token=?',
          id, user.role, clean(input.token, 60));
        return json(res, { ok: true });
      }
      if (action === 'messages') {
        transaction(() => {
          run('INSERT INTO messages (order_id, author, body, created) VALUES (?, ?, ?, ?)',
            id, user.id, required(input.text, 2000, 'Введите сообщение.'), Date.now());
          notifyOrder(id, ownsProfile ? 'client' : 'photographer', 'Новое сообщение');
        });
        return json(res, orderDetail(ctx, id), 201);
      }
      if (action === 'photos' && ownsProfile) {
        const image = await validateImage(input);
        const stage = input.stage === 'final' ? 'final' : 'proof';
        return json(res, transaction(() => {
          const current = getOrder(ctx, id).order;
          if (current.status !== 'confirmed' && !(stage === 'final' && canDeliver(current))) {
            throw fault(409, 'Загрузка в этом заказе закрыта.');
          }
          const file = upload(user, input, image, stage, current);
          if (stage === 'proof') notifyOrder(id, 'client', 'Фото для отбора');
          return file;
        }), 201);
      }
      if (action === 'select' && !ownsProfile && order.status === 'confirmed') {
        const ids = Array.isArray(input.ids) ? [...new Set(input.ids)] : [];
        const orderData = JSON.parse(order.data);
        if (ids.length > orderData.package.photos + orderData.extra) throw fault(400, 'Превышено число кадров в заказе.');
        const allowed = new Set(all("SELECT id FROM photos WHERE order_id = ? AND stage = 'proof'", id).map(photo => photo.id));
        if (ids.some(photoId => !allowed.has(photoId))) throw fault(400, 'Выберите кадры из этой галереи.');
        transaction(() => {
          run("UPDATE photos SET selected = 0 WHERE order_id = ? AND stage = 'proof'", id);
          notifyOrder(id, 'photographer', 'Выбор кадров обновлён');
          for (const photoId of ids) run('UPDATE photos SET selected = 1 WHERE id = ?', photoId);
        });
        return json(res, orderDetail(ctx, id));
      }
      if (action === 'review' && !ownsProfile && order.status === 'completed') {
        if (get('SELECT order_id FROM reviews WHERE order_id = ?', id)) throw fault(409, 'Вы уже оставили отзыв.');
        run('INSERT INTO reviews (order_id, rating, body) VALUES (?, ?, ?)', id, integer(input.rating, 1, 5),
          required(input.text, 1000, 'Напишите отзыв.'));
        notifyOrder(id, 'photographer', 'Новый отзыв');
        return json(res, orderDetail(ctx, id));
      }
      throw fault(409, 'Действие недоступно в текущем статусе.');
    }
  }
  const asset = path.match(/^\/api\/photos\/([\w-]+)$/);
  if (asset && method === 'GET') {
    const photo = get('SELECT owner, order_id, stage, name, mime, released FROM photos WHERE id = ?', asset[1]);
    if (!photo) throw fault(404, 'Фотография не найдена.');
    if (photo.stage === 'portfolio') {
      if (user?.id !== photo.owner) {
        const profile = get(`
          SELECT p.data FROM profiles p LEFT JOIN hidden_profiles m ON m.profile_id = p.id
          WHERE p.owner = ? AND (? = 1 OR (p.is_public = 1 AND m.profile_id IS NULL))
        `, photo.owner, Number(user?.role === 'admin'));
        if (!profile || !JSON.parse(profile.data).portfolio.includes(path)) throw fault(404, 'Фотография не найдена.');
      }
    } else {
      const { order, ownsProfile } = getOrder(ctx, photo.order_id);
      if (!ownsProfile && (order.status === 'cancelled' || (photo.stage === 'final' && !photo.released))) {
        throw fault(404, 'Фотография не найдена.');
      }
    }
    const { data } = get('SELECT data FROM photos WHERE id = ?', asset[1]);
    const headers = { 'Content-Type': photo.mime, 'Content-Length': data.length, 'Cache-Control': 'private, no-store' };
    if (query.has('download')) headers['Content-Disposition'] = "attachment; filename*=UTF-8''" + encodeURIComponent(photo.name);
    res.writeHead(200, headers);
    return res.end(data);
  }
  throw fault(404, 'Страница не найдена.');
}

const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8', '.bin': 'application/octet-stream',
};
const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; object-src 'none'; form-action 'self'; frame-ancestors 'none'");
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (production) res.setHeader('Strict-Transport-Security', 'max-age=86400');
  try {
    const url = new URL(req.url, 'http://localhost');
    let path;
    try { path = decodeURIComponent(url.pathname); }
    catch { throw fault(400, 'Некорректный адрес.'); }
    if (path.includes('\0')) throw fault(400, 'Некорректный адрес.');
    if (path === '/health' && ['GET', 'HEAD'].includes(req.method)) {
      try {
        get('SELECT 1 FROM users LIMIT 1');
        res.setHeader('X-Rakurs-Version', manifest.version);
        return json(res, { status: 'ok' });
      } catch { return json(res, { status: 'unavailable' }, 503); }
    }
    if (path.startsWith('/api/')) {
      if (!['GET','HEAD'].includes(req.method)) {
        const expected = origin || 'http://' + req.headers.host;
        if ((req.headers.origin !== undefined && req.headers.origin !== expected) ||
            ['same-site','cross-site'].includes(req.headers['sec-fetch-site'])) {
          throw fault(403, 'Действие доступно только на сайте.');
        }
      }
      return await api(requestContext(req, res), path, url.searchParams);
    }
    if (!['GET', 'HEAD'].includes(req.method)) throw fault(405, 'Метод недоступен.');
    const adminPage = ['/admin', '/admin/', '/admin.html'].includes(path);
    const file = resolve(publicDir, '.' + (adminPage ? '/admin.html' : path === '/' ? '/index.html' : path));
    if (!demoEnabled && demoImages.has(file.toLowerCase())) throw fault(404, 'Фотография не найдена.');
    if (!file.startsWith(publicDir + sep) || !existsSync(file) || !statSync(file).isFile()) throw fault(404, 'Страница не найдена.');
    if (adminPage) res.setHeader('X-Robots-Tag', 'noindex');
    if (!Object.hasOwn(types, extname(file)) || /(^|[\\/])\./.test(path) || path.includes('\\')) throw fault(404, 'Страница не найдена.');
    res.writeHead(200, {
      'Content-Type': types[extname(file)] || 'application/octet-stream',
      'Cache-Control': /\.(woff2|webp|png)$/.test(file) ? 'public, max-age=86400' : 'no-cache',
    });
    if (req.method === 'HEAD') return res.end();
    if (legalPages.has(file)) return res.end(legalPages.get(file));
    createReadStream(file).on('error', () => res.destroy()).pipe(res);
  } catch (error) {
    if (!error.status) console.error('Ошибка обработки HTTP-запроса', req.method);
    if (!res.headersSent) json(res, { error: error.status ? error.message : 'Не удалось выполнить действие. Попробуйте ещё раз.' }, error.status || 500);
  }
});

// Only the server startup path can consume these runtime secrets.
async function bootstrapAdmin() {
  const address = process.env.KADR_BOOTSTRAP_EMAIL;
  const password = process.env.KADR_BOOTSTRAP_PASSWORD;
  delete process.env.KADR_BOOTSTRAP_EMAIL;
  delete process.env.KADR_BOOTSTRAP_PASSWORD;
  if (address === undefined && password === undefined) return;
  if (!production || !address || !password || password.length < 16 || password.length > 200 ||
      password.trim() !== password || /[\r\n]/.test(password)) {
    console.warn('Создание администратора пропущено. Проверьте production и обе переменные KADR_BOOTSTRAP.');
    return;
  }
  let email;
  try { email = emailAddress(address); }
  catch {
    console.warn('Создание администратора пропущено. Проверьте формат почты.');
    return;
  }
  const record = await passwordRecord(password);
  const result = transaction(() => {
    db.exec('CREATE TABLE IF NOT EXISTS admin_bootstrap (id INTEGER PRIMARY KEY CHECK (id = 1))');
    if (get('SELECT 1 FROM admin_bootstrap') || get("SELECT 1 FROM users WHERE role = 'admin'")) {
      return 'Первичный администратор уже создан. Изменений нет.';
    }
    if (get('SELECT 1 FROM users WHERE email = ? COLLATE NOCASE', email)) {
      return 'Адрес занят. Права и пароль не изменены.';
    }
    run("INSERT INTO users (id,name,email,password,role) VALUES (?, 'Администратор', ?, ?, 'admin')",
        randomUUID(), email, record);
    run('INSERT INTO admin_bootstrap (id) VALUES (1)');
    return 'Первичный администратор создан. Удалите оба секрета KADR_BOOTSTRAP.';
  });
  console.log(result);
}

if (process.argv[2] === '--create-admin') {
  try {
    if (production && !process.stdout.isTTY) throw fault(400, 'Для создания администратора откройте интерактивный терминал.');
    const email = emailAddress(process.argv[3]);
    const password = randomBytes(24).toString('base64url');
    const result = run(`
      INSERT INTO users (id, name, email, password, role)
      VALUES (?, 'Администратор', ?, ?, 'admin') ON CONFLICT(email) DO NOTHING
    `, randomUUID(), email, await passwordRecord(password));
    if (!result.changes) throw fault(409, 'Эта почта уже используется. Укажите свободный адрес.');
    console.log(`Администратор создан. Сохраните пароль в менеджере паролей.\n${password}`);
  } catch (error) {
    console.error(error.status ? error.message : 'Не удалось создать администратора. Проверьте путь к базе и права доступа.');
    process.exitCode = 1;
  } finally {
    db.close();
  }
} else {
  await bootstrapAdmin();
  if (!mailEnabled) console.warn('SMTP не настроен. Подтверждение почты и восстановление пароля отключены.');
  refreshDemoSchedule();
  scheduleIndex();
  server.requestTimeout = 90000;
  server.headersTimeout = 15000;
  let stopping = false;
  const days = Number(process.env.KADR_BACKUP_DAYS || 0);
  if (!Number.isInteger(days) || days < 0 || days > 3650) throw new Error('Проверьте KADR_BACKUP_DAYS.');
  let runningBackup;
  function dailyBackup() {
    if (stopping || runningBackup) return;
    runningBackup = execFile(process.execPath, [resolve(root, 'backup.mjs'), '--daily'], { windowsHide:true }, (error, output) => {
      runningBackup = null;
      if (error) console.error('Ошибка ежедневной резервной копии. Проверьте диск и каталог.');
      else if (output) console.log('Ежедневная копия проверена.');
    });
  }
  const backupTimer = days ? setInterval(dailyBackup, 3600000) : null;
  function shutdown() {
    if (stopping) return;
    stopping = true;
    clearInterval(backupTimer);
    const deadline = setTimeout(() => process.exit(1), 25000);
    deadline.unref();
    server.close(() => {
      clearTimeout(preparation);
      index.stop();
      db.close();
      clearTimeout(deadline);
    });
  }
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  server.listen(Number(process.env.PORT || 3000), process.env.KADR_HOST || '0.0.0.0', () => {
    if (days) dailyBackup();
    console.log(`Ракурс запущен на порту ${server.address().port}`);
  });
}
