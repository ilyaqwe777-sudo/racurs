import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { categories, seedProfiles, sampleReviews } from './catalog.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const publicDir = resolve(root, 'public');
const dataDir = resolve(process.env.KADR_DATA_DIR || resolve(root, 'data'));
mkdirSync(dataDir, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(resolve(dataDir, 'kadr.sqlite'));
db.exec(`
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
  CREATE UNIQUE INDEX IF NOT EXISTS active_slot ON orders(slot_id, scope) WHERE status <> 'cancelled';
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
`);

const get = (sql, ...args) => db.prepare(sql).get(...args);
const all = (sql, ...args) => db.prepare(sql).all(...args);
const run = (sql, ...args) => db.prepare(sql).run(...args);
if (!all('PRAGMA table_info(slots)').some(column => column.name === 'archived')) {
  db.exec('ALTER TABLE slots ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
}
const photoUrl = id => '/api/photos/' + id;
const day = 86_400_000;
const sessionAge = 30 * day;
const clockFormats = new Map();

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
  if (dateKey === demoDate) return;
  for (const [index, profile] of seedProfiles.entries()) {
    run('INSERT OR IGNORE INTO profiles VALUES (?, NULL, ?, 1)', profile.id, JSON.stringify(profile));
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
refreshDemoSchedule();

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
function passwordRecord(password, salt = randomBytes(16).toString('hex')) {
  return salt + ':' + scryptSync(password, salt, 64).toString('hex');
}
function goodPassword(password, record) {
  if (!record || typeof password !== 'string' || password.length > 200) return false;
  return timingSafeEqual(Buffer.from(passwordRecord(password, record.split(':')[0])), Buffer.from(record));
}

function cookie(req, res, name, value, maxAge) {
  const secure = req.socket.encrypted || req.headers['x-forwarded-proto']?.split(',')[0].trim() === 'https';
  res.appendHeader('Set-Cookie', `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
}
function requestContext(req, res) {
  const cookies = Object.fromEntries((req.headers.cookie || '').split(';').map(part => part.trim().split(/=(.*)/s)));
  let group = cookies.kadr_demo;
  if (!/^[a-f0-9]{64}$/.test(group || '')) {
    group = random();
    cookie(req, res, 'kadr_demo', group, sessionAge / 1000);
  }
  const token = cookies.kadr_session ? hash(cookies.kadr_session) : '';
  const user = token ? get(
    'SELECT users.* FROM sessions JOIN users ON sessions.user_id = users.id WHERE token = ? AND expires > ?', token, Date.now(),
  ) : null;
  return { req, res, user, group, token };
}
function signIn(ctx, user) {
  if (ctx.token) run('DELETE FROM sessions WHERE token = ?', ctx.token);
  const token = random();
  run('DELETE FROM sessions WHERE expires <= ?', Date.now());
  run('INSERT INTO sessions VALUES (?, ?, ?)', hash(token), user.id, Date.now() + sessionAge);
  cookie(ctx.req, ctx.res, 'kadr_session', token, sessionAge / 1000);
  return publicUser(user);
}
function publicUser(user) {
  return user ? { id: user.id, name: user.name, role: user.role, demo: Boolean(user.demo_group) } : null;
}
function authenticated(ctx, role) {
  if (!ctx.user) throw fault(401, 'Войдите в аккаунт, чтобы продолжить.');
  if (role && ctx.user.role !== role) throw fault(403, 'Это действие доступно в другой роли.');
  return ctx.user;
}
function emailAddress(value) {
  const email = clean(value, 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw fault(400, 'Укажите корректный адрес почты.');
  return email;
}

async function body(req, limit = 128 * 1024) {
  if (req.headers['sec-fetch-site'] === 'cross-site') throw fault(403, 'Действие доступно на сайте «Ракурс».');
  if (!req.headers['content-type']?.startsWith('application/json')) throw fault(415, 'Требуется JSON.');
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
  const row = get('SELECT * FROM profiles WHERE id = ? AND (is_public = 1 OR ? = 0)', id, Number(publicOnly));
  if (!row) throw fault(404, 'Профиль фотографа не найден.');
  return { ...JSON.parse(row.data), id: row.id, owner: row.owner, published: Boolean(row.is_public) };
}
function availableSlots(id, scope) {
  return all(`
    SELECT id, city, local_time AS localTime, timezone, start, (end - start) / 60000 AS minutes
    FROM slots
    WHERE profile_id = ? AND archived = 0 AND start > ? AND NOT EXISTS (
      SELECT 1 FROM orders WHERE orders.slot_id = slots.id AND orders.status <> 'cancelled' AND scope = ?
    ) ORDER BY start
  `, id, Date.now(), scope);
}
function withPublicDetails(profile, group, detail = false) {
  const { owner, published, ...safe } = profile;
  const reviews = all(`
    SELECT users.name, reviews.rating, reviews.body AS text FROM reviews
    JOIN orders ON reviews.order_id = orders.id JOIN users ON orders.client = users.id
    WHERE orders.profile_id = ? ORDER BY orders.created DESC
  `, profile.id);
  if (!safe.demo) {
    safe.rating = reviews.length ? reviews.reduce((sum, review) => sum + review.rating, 0) / reviews.length : null;
    safe.reviewCount = reviews.length;
  }
  const minDuration = Math.min(...safe.packages.map(item => item.duration));
  const slots = availableSlots(profile.id, safe.demo ? group : '').filter(slot => slot.minutes >= minDuration && safe.cities.includes(slot.city));
  safe.next = slots[0] || null;
  const firstSlots = new Map();
  for (const slot of slots) {
    const dayKey = slot.city + ' ' + slot.localTime.slice(0, 10);
    if (!firstSlots.has(dayKey)) firstSlots.set(dayKey, slot);
  }
  safe.availability = [...firstSlots.values()];
  safe.price = Math.min(...safe.packages.map(item => item.price));
  if (detail) {
    safe.reviews = safe.demo ? sampleReviews : reviews;
    safe.slots = slots;
  }
  return safe;
}

function savedProfile(user, input) {
  const cities = Array.isArray(input.cities) ? [...new Set(input.cities.map(city => clean(city, 100)).filter(Boolean))] : [];
  const types = Array.isArray(input.types) ? [...new Set(input.types.map(type => clean(type, 70)).filter(Boolean))] : [];
  if (!cities.length || cities.length > 20 || !types.length || types.length > 20) {
    throw fault(400, 'Укажите от одного до 20 городов и видов съёмок.');
  }
  const photoIds = Array.isArray(input.portfolio) ? [...new Set(input.portfolio)].slice(0, 12) : [];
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
        photos: integer(item.photos, 1, 5000),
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
    INSERT INTO profiles VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, is_public = excluded.is_public
  `, profile.id, user.id, encode(profile), Number(Boolean(input.published)));
  return profileRecord(profile.id, false);
}

function getOrder(ctx, id) {
  const user = authenticated(ctx);
  const order = get(`
    SELECT orders.*, users.name AS client_name, profiles.owner, profiles.data AS profile_data FROM orders
    JOIN users ON orders.client = users.id JOIN profiles ON orders.profile_id = profiles.id WHERE orders.id = ?
  `, id);
  const profile = order && JSON.parse(order.profile_data);
  const ownsProfile = order && (order.owner === user.id ||
    (profile.demo && user.role === 'photographer' && user.demo_group && user.demo_group === order.scope));
  if (!order || (order.client !== user.id && !ownsProfile)) throw fault(404, 'Заказ не найден.');
  return { order, profile, ownsProfile };
}
function orderView(row) {
  const data = JSON.parse(row.data);
  const profile = JSON.parse(row.profile_data);
  return {
    ...data, id: row.id, profileId: row.profile_id, photographer: profile.name, client: row.client_name,
    status: row.status, quote: row.quote, created: row.created,
  };
}
function orderDetail(ctx, id) {
  const { order, ownsProfile } = getOrder(ctx, id);
  const messages = all(`
    SELECT messages.id, users.name, messages.author, messages.body, messages.created
    FROM messages JOIN users ON messages.author = users.id WHERE messages.order_id = ? ORDER BY messages.id
  `, id).map(({ author, ...message }) => ({ ...message, mine: author === ctx.user.id }));
  const gallery = all(`
    SELECT id, stage, name, selected FROM photos WHERE order_id = ? AND (stage = 'proof' OR ? = 1) ORDER BY rowid
  `, id, Number(order.status === 'completed' || ownsProfile)).map(photo => ({ ...photo, url: photoUrl(photo.id) }));
  return {
    ...orderView(order), photographerSide: ownsProfile, messages, gallery,
    review: get('SELECT rating, body FROM reviews WHERE order_id = ?', id) || null,
  };
}

function createOrder(ctx, input) {
  const user = authenticated(ctx, 'client');
  const profile = profileRecord(required(input.profileId, 120, 'Выберите фотографа.'));
  if (user.demo_group && !profile.demo) throw fault(403, 'Для заказа у зарегистрированного фотографа войдите в свой аккаунт.');
  const item = profile.packages.find(candidate => candidate.id === input.packageId);
  if (!item) throw fault(400, 'Выберите существующий пакет.');
  const slot = get('SELECT * FROM slots WHERE id = ? AND profile_id = ? AND archived = 0 AND start > ?',
    clean(input.slotId, 120), profile.id, Date.now());
  if (!slot || slot.end - slot.start < item.duration * 60000 || !profile.cities.includes(slot.city)) {
    throw fault(409, 'Это время уже недоступно для выбранного пакета.');
  }
  const type = clean(input.type, 70);
  if (!profile.types.includes(type)) throw fault(400, 'Выберите вид съёмки фотографа.');
  const extra = integer(input.extra, 0, 200);
  const total = item.price + extra * item.extra;
  if (input.expectedPrice !== total || input.expectedDuration !== item.duration || input.expectedPhotos !== item.photos) {
    throw fault(409, 'Пакет обновился. Проверьте стоимость и условия перед отправкой.');
  }
  const scope = profile.demo ? (user.demo_group || ctx.group) : '';
  const claimed = get("SELECT id FROM orders WHERE slot_id = ? AND scope = ? AND status <> 'cancelled'", slot.id, scope);
  if (claimed) throw fault(409, 'Это время занято. Выберите другое свободное время.');
  const id = randomUUID();
  const data = {
    city: slot.city, localTime: slot.local_time, timezone: slot.timezone, type, package: item,
    location: clean(input.location, 300), notes: clean(input.notes, 2000),
    extra, total,
  };
  run('INSERT INTO orders VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)',
    id, user.id, profile.id, slot.id, scope, 'pending', encode(data), Date.now());
  return orderDetail(ctx, id);
}

function transition(ctx, id, action, input) {
  const { order, ownsProfile } = getOrder(ctx, id);
  const { status } = order;
  if (ownsProfile && action === 'confirm' && status === 'pending') {
    run("UPDATE orders SET status = 'confirmed' WHERE id = ?", id);
  } else if (ownsProfile && action === 'quote' && ['pending', 'quoted'].includes(status)) {
    run("UPDATE orders SET status = 'quoted', quote = ? WHERE id = ?",
      integer(input.quote, 1, 100_000_000, 'Укажите корректную стоимость в рублях.'), id);
  } else if (!ownsProfile && action === 'accept' && status === 'quoted') {
    if (input.quote !== order.quote) throw fault(409, 'Цена обновилась. Проверьте сумму в заказе.');
    run("UPDATE orders SET status = 'confirmed' WHERE id = ?", id);
  } else if (action === 'cancel' && ['pending', 'quoted', 'confirmed'].includes(status)) {
    run("UPDATE orders SET status = 'cancelled' WHERE id = ?", id);
  } else if (ownsProfile && action === 'publish' && status === 'confirmed') {
    if (!get("SELECT id FROM photos WHERE order_id = ? AND stage = 'final'", id)) {
      throw fault(400, 'Загрузите хотя бы одну готовую фотографию.');
    }
    run("UPDATE orders SET status = 'completed' WHERE id = ?", id);
  } else {
    throw fault(409, 'Действие недоступно в текущем статусе.');
  }
  return orderDetail(ctx, id);
}

function upload(user, input, stage, orderId = null) {
  const source = clean(input.data, 8_100_000);
  const bytes = Buffer.from(source, 'base64');
  if (bytes.length > 6_000_000) throw fault(413, 'Размер одной фотографии — до 6 МБ.');
  let mime;
  if (bytes.length > 12 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) mime = 'image/jpeg';
  if (bytes.length > 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) mime = 'image/png';
  if (bytes.length > 16 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') mime = 'image/webp';
  if (!mime) throw fault(400, 'Загрузите фото в формате JPG, PNG или WebP.');
  const limit = orderId ? 250 : 50;
  const count = get('SELECT COUNT(*) AS count FROM photos WHERE owner = ? AND order_id IS ?', user.id, orderId).count;
  if (count >= limit) throw fault(400, `Достигнут лимит загрузок (${limit}).`);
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

async function api(ctx, path, query) {
  const { req, res, user, group } = ctx;
  const method = req.method;
  if (method === 'GET' && path === '/api/session') return json(res, { user: publicUser(user) });
  if (method === 'GET' && path === '/api/catalog') {
    refreshDemoSchedule();
    const profiles = all('SELECT id FROM profiles WHERE is_public = 1 ORDER BY rowid').map(({ id }) =>
      withPublicDetails(profileRecord(id), group));
    return json(res, { profiles, categories: [...new Set([...categories, ...profiles.flatMap(profile => profile.types)])] });
  }
  if (method === 'GET' && /^\/api\/profiles\/[\w-]+$/.test(path)) {
    refreshDemoSchedule();
    return json(res, withPublicDetails(profileRecord(path.split('/').at(-1)), group, true));
  }
  if (method === 'POST' && path === '/api/auth/register') {
    const input = await body(req);
    const email = emailAddress(input.email);
    const name = required(input.name, 90, 'Введите имя.');
    if (get('SELECT id FROM users WHERE email = ?', email)) throw fault(409, 'Аккаунт с такой почтой уже существует.');
    if (typeof input.password !== 'string' || input.password.length < 8 || input.password.length > 200) {
      throw fault(400, 'Введите пароль от 8 до 200 символов.');
    }
    const role = input.role === 'photographer' ? 'photographer' : 'client';
    const id = randomUUID();
    run('INSERT INTO users VALUES (?, ?, ?, ?, ?, NULL)', id, name, email, passwordRecord(input.password), role);
    return json(res, { user: signIn(ctx, { id, name, role }) }, 201);
  }
  if (method === 'POST' && path === '/api/auth/login') {
    const input = await body(req);
    const account = get('SELECT * FROM users WHERE email = ?', emailAddress(input.email));
    if (!goodPassword(input.password, account?.password)) throw fault(401, 'Проверьте почту и пароль.');
    return json(res, { user: signIn(ctx, account) });
  }
  if (method === 'POST' && path === '/api/auth/demo') {
    const input = await body(req);
    const role = input.role === 'photographer' ? 'photographer' : 'client';
    let account = get('SELECT * FROM users WHERE demo_group = ? AND role = ?', group, role);
    if (!account) {
      const id = randomUUID();
      run('INSERT INTO users VALUES (?, ?, NULL, NULL, ?, ?)', id,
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
      EXISTS(SELECT 1 FROM orders WHERE orders.slot_id = slots.id AND status <> 'cancelled') AS booked
      FROM slots WHERE profile_id = ? AND archived = 0 AND start > ? ORDER BY start
    `, profile.id, Date.now()) : [];
    return json(res, { profile, slots });
  }
  if (path === '/api/studio/profile' && method === 'PUT') {
    authenticated(ctx, 'photographer');
    if (user.demo_group) throw fault(403, 'Для публикации профиля зарегистрируйтесь как фотограф.');
    const input = await body(req);
    return json(res, savedProfile(user, input));
  }
  if (path === '/api/studio/portfolio' && method === 'POST') {
    authenticated(ctx, 'photographer');
    if (user.demo_group) throw fault(403, 'Для публикации профиля зарегистрируйтесь как фотограф.');
    return json(res, upload(user, await body(req, 8_200_000), 'portfolio'), 201);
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
    const start = localTimestamp(local, timezone);
    const end = start + integer(input.minutes, 15, 720) * 60000;
    if (start <= Date.now()) throw fault(400, 'Выберите время в будущем.');
    if (get('SELECT id FROM slots WHERE profile_id = ? AND archived = 0 AND start < ? AND end > ?', profile.id, end, start)) {
      throw fault(409, 'Это время пересекается с другим интервалом.');
    }
    run('INSERT INTO slots (id, profile_id, city, local_time, timezone, start, end) VALUES (?, ?, ?, ?, ?, ?, ?)',
      randomUUID(), profile.id, city, local, timezone, start, end);
    return json(res, { ok: true }, 201);
  }
  const slotPath = path.match(/^\/api\/studio\/slots\/([\w-]+)$/);
  if (slotPath && method === 'DELETE') {
    authenticated(ctx, 'photographer');
    await body(req);
    const result = run(`
      UPDATE slots SET archived = 1 WHERE id = ? AND archived = 0
      AND profile_id IN (SELECT id FROM profiles WHERE owner = ?)
      AND NOT EXISTS (SELECT 1 FROM orders WHERE orders.slot_id = slots.id AND status <> 'cancelled')
    `, slotPath[1], user.id);
    if (!result.changes) throw fault(409, 'Время уже связано с заказом.');
    return json(res, { ok: true });
  }
  if (method === 'GET' && path === '/api/orders') {
    authenticated(ctx);
    const orders = all(`
      SELECT orders.*, users.name AS client_name, profiles.data AS profile_data
      FROM orders JOIN users ON orders.client = users.id JOIN profiles ON orders.profile_id = profiles.id
      WHERE orders.client = ? OR profiles.owner = ? OR (orders.scope = ? AND ? = 'photographer')
      ORDER BY orders.created DESC
    `, user.id, user.id, user.demo_group || '_', user.role);
    return json(res, orders.map(orderView));
  }
  if (method === 'POST' && path === '/api/orders') return json(res, createOrder(ctx, await body(req)), 201);
  const orderPath = path.match(/^\/api\/orders\/([\w-]+)(?:\/([\w-]+))?$/);
  if (orderPath) {
    const [, id, action] = orderPath;
    if (method === 'GET' && !action) return json(res, orderDetail(ctx, id));
    if (method === 'POST') {
      getOrder(ctx, id);
      const input = await body(req, action === 'photos' ? 8_200_000 : 128 * 1024);
      const { order, ownsProfile } = getOrder(ctx, id);
      if (['confirm', 'quote', 'accept', 'cancel', 'publish'].includes(action)) {
        return json(res, transition(ctx, id, action, input));
      }
      if (action === 'messages') {
        run('INSERT INTO messages (order_id, author, body, created) VALUES (?, ?, ?, ?)',
          id, user.id, required(input.text, 2000, 'Введите сообщение.'), Date.now());
        return json(res, orderDetail(ctx, id), 201);
      }
      if (action === 'photos' && ownsProfile && order.status === 'confirmed') {
        const stage = input.stage === 'final' ? 'final' : 'proof';
        return json(res, upload(user, input, stage, id), 201);
      }
      if (action === 'select' && !ownsProfile && order.status === 'confirmed') {
        const ids = Array.isArray(input.ids) ? [...new Set(input.ids)] : [];
        const orderData = JSON.parse(order.data);
        if (ids.length > orderData.package.photos + orderData.extra) throw fault(400, 'Превышено число кадров в заказе.');
        const allowed = new Set(all("SELECT id FROM photos WHERE order_id = ? AND stage = 'proof'", id).map(photo => photo.id));
        if (ids.some(photoId => !allowed.has(photoId))) throw fault(400, 'Выберите кадры из этой галереи.');
        db.exec('BEGIN');
        try {
          run("UPDATE photos SET selected = 0 WHERE order_id = ? AND stage = 'proof'", id);
          for (const photoId of ids) run('UPDATE photos SET selected = 1 WHERE id = ?', photoId);
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
        return json(res, orderDetail(ctx, id));
      }
      if (action === 'review' && !ownsProfile && order.status === 'completed') {
        if (get('SELECT order_id FROM reviews WHERE order_id = ?', id)) throw fault(409, 'Вы уже оставили отзыв.');
        run('INSERT INTO reviews VALUES (?, ?, ?)', id, integer(input.rating, 1, 5),
          required(input.text, 1000, 'Напишите отзыв.'));
        return json(res, orderDetail(ctx, id));
      }
      throw fault(409, 'Действие недоступно в текущем статусе.');
    }
  }
  const asset = path.match(/^\/api\/photos\/([\w-]+)$/);
  if (asset && method === 'GET') {
    const photo = get('SELECT * FROM photos WHERE id = ?', asset[1]);
    if (!photo) throw fault(404, 'Фотография не найдена.');
    let isPublic = false;
    if (photo.stage === 'portfolio') {
      const profile = get('SELECT data, is_public FROM profiles WHERE owner = ?', photo.owner);
      isPublic = Boolean(profile?.is_public && JSON.parse(profile.data).portfolio.includes(path));
      if (!isPublic && user?.id !== photo.owner) throw fault(404, 'Фотография не найдена.');
    } else {
      const { order, ownsProfile } = getOrder(ctx, photo.order_id);
      if (photo.stage === 'final' && !ownsProfile && order.status !== 'completed') throw fault(404, 'Фотография не найдена.');
    }
    const headers = { 'Content-Type': photo.mime, 'Content-Length': photo.data.length, 'Cache-Control': 'private, no-store' };
    if (query.has('download')) headers['Content-Disposition'] = "attachment; filename*=UTF-8''" + encodeURIComponent(photo.name);
    res.writeHead(200, headers);
    return res.end(photo.data);
  }
  throw fault(404, 'Страница не найдена.');
}

const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};
createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  try {
    const url = new URL(req.url, 'http://localhost');
    const path = decodeURIComponent(url.pathname);
    if (path.startsWith('/api/')) return await api(requestContext(req, res), path, url.searchParams);
    if (!['GET', 'HEAD'].includes(req.method)) throw fault(405, 'Метод недоступен.');
    const file = resolve(publicDir, '.' + (path === '/' ? '/index.html' : path));
    if (!file.startsWith(publicDir + sep) || !existsSync(file) || !statSync(file).isFile()) throw fault(404, 'Страница не найдена.');
    res.writeHead(200, {
      'Content-Type': types[extname(file)] || 'application/octet-stream',
      'Cache-Control': /\.(woff2|webp|png)$/.test(file) ? 'public, max-age=86400' : 'no-cache',
    });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file).pipe(res);
  } catch (error) {
    if (!error.status) console.error(error);
    if (!res.headersSent) json(res, { error: error.status ? error.message : 'Не удалось выполнить действие. Попробуйте ещё раз.' }, error.status || 500);
  }
}).listen(Number(process.env.PORT || 3000), '0.0.0.0');
