import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { filteredProfiles, card, profileView } from '../public/market.js';
import { renderLegal } from '../legal.mjs';
import sharp from 'sharp';
import { hasSpace, dataDirectory } from '../storage.mjs';
import { existsSync, cpSync, mkdirSync, symlinkSync } from 'node:fs';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const photo = { name: 'Фото.png', data: readFileSync(join(cwd, 'public/icon-192.png'), 'base64') };
const email = 'admin@example.test';

async function fixture(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rakurs-test-'));
  const env = { ...process.env, KADR_DATA_DIR: dir, PORT: '0', KADR_HOST: '127.0.0.1' };
  for (const key of Object.keys(env)) {
    if (key.startsWith('SMTP_') || ['NODE_ENV','KADR_ORIGIN','KADR_BACKUP_DIR','KADR_BACKUP_DAYS','KADR_ADMIN_2FA', 'KADR_MAIL_REQUIRED', 'KADR_PROXY_HOPS'].includes(key)) delete env[key];
  }
  delete env.KADR_REQUIRE_DB;
  delete env.AMVERA_MCP_TOKEN;
  delete env.KADR_BOOTSTRAP_EMAIL;
  delete env.KADR_BOOTSTRAP_PASSWORD;
  delete env.AMVERA;
  if (options.production) Object.assign(env, { NODE_ENV:'production', KADR_REQUIRE_DB:'0', KADR_ORIGIN:'https://ra.ru' });
  let child, url;

  async function stop() {
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close');
      child.kill();
      await closed;
    }
  }
  t.after(async () => {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  });

  async function start(demo = true, mail = options.mail, twoStep = options.twoStep, appRoot = cwd) {
    await stop();
    const smtp = mail ? {
      SMTP_HOST: 'mail.example.test', SMTP_FROM: 'sender@example.test', SMTP_USER: 'test', SMTP_PASS: 'fake',
      KADR_ADMIN_2FA: twoStep ? '1' : '0',
    } : {};
    const args = mail ? ['--import', './test/mock-mail.mjs', 'server.mjs'] : ['server.mjs'];
    child = spawn(process.execPath, args, {
      env: { ...env, ...smtp, KADR_DEMO: demo ? '1' : '0' }, cwd:appRoot, stdio: ['ignore', 'pipe', 'inherit'],
    });
    let log = '';
    for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
      log += chunk;
      const port = log.match(/на порту (\d+)\r?\n/);
      if (port) {
        url = 'http://127.0.0.1:' + port[1];
        return;
      }
    }
    assert.fail('Не удалось запустить тестовый сервер');
  }
  function browser() {
    const cookies = new Map();
    return async function request(path, data, status = 200, method = data ? 'POST' : 'GET') {
      const cookie = [...cookies].map(([key, value]) => key + '=' + value).join('; ');
      const response = await fetch(url + '/api' + path, {
        method, headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(data),
      });
      for (const header of response.headers.getSetCookie()) {
        const [key, value] = header.split(';')[0].split('=');
        cookies.set(key, value);
      }
      const result = response.headers.get('content-type').includes('json') ?
        await response.json() : Buffer.from(await response.arrayBuffer());
      if (status !== null) assert.equal(response.status, status, method + ' ' + path + ' ' + (result.error || ''));
      return status === null ? response.status : result;
    };
  }
  function sql(script) {
    const db = new DatabaseSync(join(dir, 'kadr.sqlite'));
    try { db.exec(script); } finally { db.close(); }
  }
  async function admin() {
    const password = execFileSync(process.execPath, ['server.mjs', '--create-admin', email], {
      env, cwd, encoding: 'utf8',
    }).trim().split('\n').at(-1);
    const api = browser();
    await api('/admin/login', { email, password });
    return api;
  }
  await start(!options.production);
  return { start, stop, browser, sql, admin, dir, env, request: (path, options) => fetch(url + path, options) };
}

const registration = role => ({ name: role, email: role + '@example.test', password: 'test-password', role });
test('Amvera по умолчанию использует /data, локальный запуск сохраняет прежний путь', () => {
  assert.equal(dataDirectory({ AMVERA:'1' }), resolve('/data'));
  assert.equal(dataDirectory({ AMVERA:'1', NODE_ENV:'production' }), resolve('/data'));
  assert.equal(dataDirectory({ AMVERA:'1', KADR_DATA_DIR:'/data/active' }), resolve('/data/active'));
  assert.equal(dataDirectory({}), join(cwd,'data'));
  assert.equal(dataDirectory({ AMVERA:'0', KADR_DATA_DIR:'local-db' }), resolve('local-db'));
  assert.throws(() => dataDirectory({ NODE_ENV:'production' }), /KADR_DATA_DIR/);
});

test('На Amvera сервер и резервное копирование отвергают каталог вне тома', () => {
  for (const dir of ['data', '/app/data', '/database', '/data/../app/data']) {
    assert.throws(() => dataDirectory({ AMVERA:'1', KADR_DATA_DIR:dir }), /KADR_DATA_DIR/);
  }
  for (const script of ['server.mjs','backup.mjs']) {
    assert.throws(() => execFileSync(process.execPath, [script], {
      env: { ...process.env, AMVERA:'1', KADR_DATA_DIR:'/app/data', KADR_ORIGIN:'https://ra.ru' },
      cwd, stdio:'pipe', timeout:5000,
    }), /KADR_DATA_DIR/);
  }
});

test('Резерв свободного места для записи и резервирования', () => {
  const space = { blocks: 5000, bsize: 1048576, bavail: 260 };
  assert.equal(hasSpace('.', 9 * 1048576, space), true);
  assert.equal(hasSpace('.', 11 * 1048576, space), false);
});

test('Первый production-запуск без демо, фото без EXIF и восстановление из копии', async t => {
  const { browser, dir, env, start, stop, request } = await fixture(t,{production:true});
  const owner = browser(), client = browser();
  assert.equal((await request('/images/family.webp')).status,404);
  assert.equal((await request('/images/photohero.webp')).status,200);
  assert.deepEqual((await client('/catalog')).profiles,[]);
  assert.deepEqual((await client('/visual-index')).vectors,{});
  for (const [api,role] of [[owner,'photographer'],[client,'client']]) {
    await api('/auth/register',registration(role),201);
  }
  const source = await sharp({create:{width:80,height:40,channels:3,background:'orange'}})
    .withMetadata({orientation:6}).withExifMerge({IFD3:{GPSLatitudeRef:'N',GPSLatitude:'55/1 0/1 0/1'}}).jpeg().toBuffer();
  assert.ok((await sharp(source).metadata()).exif);
  const photo = await owner('/studio/portfolio',{name:'test.jpg',data:source.toString('base64')},201);
  const path = photo.url.slice(4);
  const saved = await owner(path);
  const meta = await sharp(saved).metadata();
  assert.deepEqual([meta.width,meta.height,meta.exif,meta.xmp],[40,80,undefined,undefined]);
  const backupDir = join(dir,'copies');
  execFileSync(process.execPath,['backup.mjs'],{cwd,env:{...env,KADR_BACKUP_DIR:backupDir}});
  env.KADR_REQUIRE_DB='1';
  await start(false);
  assert.deepEqual(await owner(path),saved);
  assert.equal((await client('/session')).user.role,'client');
  env.KADR_DATA_DIR=join(backupDir,readdirSync(backupDir)[0]);
  await start(false);
  assert.deepEqual(await owner(path),saved);
  assert.equal((await client('/session')).user.role,'client');
  await stop();
  env.KADR_DATA_DIR=mkdtempSync(join(dir,'empty-'));
  const dbPath=join(env.KADR_DATA_DIR,'kadr.sqlite');
  const launch=()=>execFileSync(process.execPath,['server.mjs'],{cwd,env,stdio:'pipe',timeout:4000});
  assert.throws(launch,/Не найдена действующая база/);
  assert.equal(existsSync(dbPath),false);
  writeFileSync(dbPath,'');
  assert.throws(launch,/Не найдена действующая база/);
  const wrong=new DatabaseSync(dbPath);
  wrong.exec('CREATE TABLE orders(id)');
  wrong.close();
  assert.throws(launch,/Не найдены таблицы/);
  const invalidBackup=join(env.KADR_DATA_DIR,'backups');
  assert.throws(()=>execFileSync(process.execPath,['backup.mjs'],{cwd,env,stdio:'pipe'}),/базу заказов/);
  assert.deepEqual(readdirSync(invalidBackup),[]);
  assert.ok(existsSync(dbPath));
});
test('Бесплатная модель и реквизиты ИП во всех документах', async t => {
  const {request} = await fixture(t);
  for (const page of ['contacts','privacy','terms','consent','photos']) {
    const response = await request('/' + page + '.html');
    assert.equal(response.status,200);
    const html = await response.text();
    assert.match(html,/ИП .*ИНН .*ОГРНИП/);
    assert.doesNotMatch(html,/{{/);
    if (page === 'terms') assert.match(html,/Комиссия сервиса — 0%/);
  }
  assert.equal((await request('/owner.json')).status,404);
  const output = renderLegal('{{draft}}{{fullName}}',{approved:true,fullName:'<ИП>'});
  assert.match(output,/Проект документа/);
  assert.match(output,/&lt;ИП&gt;/);
});
test('Ежедневная копия восстанавливается, повтор безопасен, ручные копии сохранены', async t => {
  const { dir, env, browser } = await fixture(t);
  await browser()('/auth/register', registration('client'), 201);
  const daily = () => execFileSync(process.execPath, ['backup.mjs','--daily'], {
    cwd, env:{ ...env, KADR_BACKUP_DAYS:'7' },
  });
  const folder = join(dir,'backups','rakurs-daily');
  daily();
  const [name] = readdirSync(folder);
  writeFileSync(join(folder,'manual.sqlite'),'manual');
  daily();
  assert.deepEqual(readdirSync(folder).sort(),[name,'manual.sqlite']);
  const copy = new DatabaseSync(join(folder,name),{readOnly:true});
  try { assert.equal(copy.prepare('SELECT count(*) n FROM users WHERE role=?').get('client').n,1); }
  finally { copy.close(); }
});
test('Проверка доступности, служебные файлы, заголовки и источник запросов', async t => {
  const { request } = await fixture(t);
  const health = await request('/health');
  assert.deepEqual(await health.json(), { status: 'ok' });
  assert.equal(health.headers.get('cache-control'), 'no-store');
  assert.equal(health.headers.get('set-cookie'), null);
  assert.equal(health.headers.get('x-frame-options'), 'DENY');
  for (const path of ['/.env','/server.mjs','/data/kadr.sqlite','/.git/config','/package.json','/rakurs-source.zip']) {
    assert.equal((await request(path)).status, 404);
  }
  const post = headers => request('/api/auth/logout', { method:'POST', headers, body:'{}' });
  assert.equal((await post({origin:'https://other.example','content-type':'application/json'})).status, 403);
  assert.equal((await post({'content-type':'application/jsonx'})).status, 415);
  const session = await request('/api/session');
  assert.match(session.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
});

test('Повреждённые изображения не попадают в портфолио', async t => {
  const { browser } = await fixture(t);
  const owner = browser();
  await owner('/auth/register', registration('photographer'), 201);
  await owner('/studio/portfolio', { ...photo, data:photo.data.slice(0,80) }, 400);
  await owner('/studio/portfolio', { ...photo, data:'A'.repeat(8000004) }, 413);
  await owner('/studio/portfolio', photo, 201);
});

test('Рабочая конфигурация сохраняет базу, требует HTTPS и защищает cookie', async t => {
  const { env, start, stop, request, dir } = await fixture(t);
  await stop();
  Object.assign(env, { NODE_ENV:'production', KADR_REQUIRE_DB:'1', KADR_ORIGIN:'https://ra.ru' });
  const attempt = overrides => execFileSync(process.execPath,['server.mjs'],{
    env:{ ...env, ...overrides }, cwd, stdio:'pipe', timeout:5000,
  });
  assert.throws(() => attempt({ KADR_DATA_DIR:join(dir,'missing') }), /постоянного диска/);
  assert.throws(() => attempt({ KADR_ORIGIN:'http://ra.ru' }), /HTTPS/);
  await start(false);
  const result = await request('/api/auth/register',{
    method:'POST', headers:{ 'content-type':'application/json', origin:'https://ra.ru' },
    body:JSON.stringify(registration('client')),
  });
  assert.equal(result.status,201);
  assert.match(result.headers.get('set-cookie'),/HttpOnly; SameSite=Lax; Secure/);
  assert.match(result.headers.get('strict-transport-security'),/max-age/);
  await start(false);
  const cookie = result.headers.get('set-cookie').split(';')[0];
  const session = await (await request('/api/session',{headers:{cookie}})).json();
  assert.equal(session.user.role,'client');
  assert.equal(session.demoEnabled,false);
});
async function marketplace(t, options) {
  const app = await fixture(t, options);
  const owner = app.browser(), buyer = app.browser();
  await owner('/auth/register', registration('photographer'), 201);
  await buyer('/auth/register', registration('client'), 201);
  const image = await owner('/studio/portfolio', photo, 201);
  const form = {
    name: 'Анна', cities: ['Москва', 'Тула'], types: ['Семейная'], published: true, portfolio: [image.id],
    packages: [
      { name: 'Два часа', price: 3000, duration: 120, photos: 5, extra: 500 },
      { name: 'Час', price: 5000, duration: 60, photos: 10, extra: 250 },
    ],
  };
  const { id } = await owner('/studio/profile', form, 200, 'PUT');
  for (const [i, city] of form.cities.entries()) {
    const localTime = new Date(Date.now() + (i + 2) * 86400000).toISOString().slice(0, 10) + 'T12:00';
    await owner('/studio/slots', { city, localTime, minutes: 60 * (i + 1) }, 201);
  }
  const profile = await buyer('/profiles/' + id);
  const booking = {
    profileId: id, packageId: 'package-1', offerVersion: profile.packages[1].version, slotId: profile.next.id, type: 'Семейная',
    expectedPrice: 5500, expectedPhotos: 10, expectedDuration: 60, extra: 2,
  };
  return { ...app, owner, buyer, profile, booking, image, form };
}

test('Некорректные адреса возвращают 400', async t => {
  const { browser } = await fixture(t);
  const request = browser();
  for (const path of ['/%ZZ', '/%00']) await request(path, undefined, 400);
});

test('Цена и пакет для выбранного города и ближайшего интервала', async t => {
  const { profile, buyer, booking } = await marketplace(t);
  const state = { filters: {}, favorites: [], photoIndices: {}, sort: 'price', profiles: (await buyer('/catalog')).profiles };
  assert.equal(profile.price, 5000);
  assert.match(card(profile, state), /5\s000 ₽/);
  assert.match(profileView(profile, state), /data-package="package-1" >Забронировать/);
  assert.notEqual(filteredProfiles(state)[0].id, profile.id);
  state.filters.city = 'Тула';
  assert.match(card(profile, state), /3\s000 ₽/);
  assert.match(profileView(profile, state), /data-package="package-0" >Забронировать/);
  await buyer('/orders', { ...booking, expectedPrice: 3000 }, 409);
  await buyer('/orders', { ...booking, packageId: 'package-0' }, 409);
});

test('Одновременные заявки, отмена и повторная бронь', async t => {
  const { buyer, owner, booking } = await marketplace(t);
  const results = await Promise.all([1, 2].map(() => buyer('/orders', booking, null)));
  assert.deepEqual(results.sort(), [201, 409]);
  const [order] = await buyer('/orders');
  const path = '/orders/' + order.id;
  await owner(path + '/quote', { quote: 6000 });
  await buyer(path + '/accept', { quote: 5500 }, 409);
  await buyer(path + '/accept', { quote: 6000 });
  const proof = await owner(path + '/photos', photo, 201);
  assert.deepEqual(await buyer(proof.url.slice(4)), Buffer.from(photo.data, 'base64'));
  assert.deepEqual((await buyer(path + '/cancel', {})).gallery, []);
  await buyer(proof.url.slice(4), undefined, 404);
  assert.equal((await buyer('/orders', booking, 201)).total, 5500);
});

test('Модерация и изоляция личной галереи при заполнении лимита', async t => {
  const { owner, buyer, booking, image, form, profile, admin, sql } = await marketplace(t);
  const moderator = await admin();
  const path = '/orders/' + (await buyer('/orders', booking, 201)).id;
  await owner(path + '/confirm', {});
  const moderation = '/admin/profiles/' + profile.id + '/moderation';
  const hide = { hidden: true, reason: 'Проверка' };
  await buyer(moderation, hide, 403, 'PUT');
  await moderator(moderation, hide, 200, 'PUT');
  await moderator(moderation, hide, 200, 'PUT');
  assert.equal((await moderator('/admin/actions')).items.length, 1);
  await owner('/studio/profile', form, 200, 'PUT');
  await buyer(image.url.slice(4), undefined, 404);
  await buyer('/orders', booking, 404);
  await moderator(path, undefined, 404);
  await moderator(moderation, { hidden: false }, 200, 'PUT');
  await buyer(image.url.slice(4));
  await owner(path + '/photos', photo, 201);
  sql(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<249)
    INSERT INTO photos (id, owner, order_id, stage, name, mime, data)
    SELECT 'copy-'||i, owner, order_id, stage, name, mime, data FROM photos, n WHERE stage='proof'`);
  await owner(path + '/photos', photo, 400);
  const final = await owner(path + '/photos', { ...photo, stage: 'final' }, 201);
  await buyer(final.url.slice(4), undefined, 404);
  const partial = await owner(path + '/publish', {});
  assert.equal(partial.status, 'confirmed');
  assert.equal((await buyer(path)).gallery.filter(p => p.stage === 'final').length, 1);
  await buyer(path + '/review', { rating: 5, text: 'Рано' }, 409);
  await owner(path + '/publish', {}, 400);
  const draft = await owner(path + '/photos', { ...photo, stage: 'final' }, 201);
  await buyer(draft.url.slice(4), undefined, 404);
  for (let i = 2; i < 12; i++) await owner(path + '/photos', { ...photo, stage: 'final' }, 201);
  assert.equal((await owner(path + '/publish', {})).status, 'completed');
  await buyer(draft.url.slice(4));
  await owner(path + '/photos', { ...photo, stage: 'final' }, 409);
  await moderator(final.url.slice(4), undefined, 404);
  await buyer(final.url.slice(4));
  await buyer(path + '/review', { rating: 5, text: 'Спасибо!' });
  const reviewed = (await buyer('/catalog')).profiles.find(p => p.id === profile.id);
  assert.equal(reviewed.rating, 5);
  assert.equal(reviewed.reviewCount, 1);
});

test('Демо и реальные заказы разделены, демо можно отключить на существующей базе', async t => {
  const { buyer, booking, browser, start, profile, admin } = await marketplace(t);
  const demo = browser();
  await demo('/auth/demo', { role: 'client' });
  await demo('/orders', booking, 403);
  const sample = await buyer('/profiles/anna');
  const trial = { profileId: sample.id, slotId: sample.next.id, packageId: 'base', offerVersion: sample.packages[0].version, type: sample.types[0],
    expectedPrice: sample.price, expectedDuration: 60, expectedPhotos: 15, extra: 0 };
  await buyer('/orders', trial, 403);
  await demo('/orders', trial, 201);
  await start(false);
  assert.deepEqual(await demo('/session'), { user: null, demoEnabled: false, mailEnabled: false });
  await demo('/auth/demo', { role: 'client' }, 404);
  await buyer('/profiles/anna', undefined, 404);
  const moderator = await admin();
  await moderator('/admin/profiles/anna',undefined,404);
  assert.deepEqual((await moderator('/admin/profiles')).items.map(p=>p.id),[profile.id]);
  assert.deepEqual((await moderator('/admin/orders')).items,[]);
  assert.deepEqual((await buyer('/catalog')).profiles.map(p => p.id), [profile.id]);
  await buyer('/orders', booking, 201);
});

test('Старая таблица модерации с пятью столбцами и перезапуск', async t => {
  const { stop, start, sql, browser, admin } = await fixture(t);
  await stop();
  sql(`DROP TABLE hidden_profiles;
    CREATE TABLE profile_moderation (profile_id TEXT PRIMARY KEY, reason TEXT, actor TEXT, created INTEGER, notes TEXT);
    INSERT INTO profile_moderation VALUES ('anna', 'Проверка', 'a', 1, 'b')`);
  await start();
  const moderator = await admin();
  const guest = browser();
  await guest('/profiles/anna', undefined, 404);
  const route = '/admin/profiles/anna/moderation';
  await moderator(route, { hidden: false }, 200, 'PUT');
  await moderator(route, { hidden: true, reason: 'Повтор' }, 200, 'PUT');
  await moderator(route, { hidden: false }, 200, 'PUT');
  await start();
  await guest('/profiles/anna');
});

test('Параллельная регистрация с одним адресом, выход и повторный вход', async t => {
  const { browser } = await fixture(t);
  const form = registration('client');
  const statuses = await Promise.all([1, 2].map(() => browser()('/auth/register', form, null)));
  assert.deepEqual(statuses.sort(), [201, 409]);
  const api = browser();
  await api('/auth/login', form);
  await api('/auth/logout', {});
  await api('/orders', undefined, 401);
  assert.equal((await api('/auth/login', form)).user.role, 'client');
});

test('Пакет и дополнения вместе не превышают вместимость галереи', async t => {
  const { owner, buyer, form, profile, booking } = await marketplace(t);
  form.packages[1].photos = 251;
  await owner('/studio/profile', form, 400, 'PUT');
  form.packages[1].photos = 249;
  await owner('/studio/profile', form, 200, 'PUT');
  const current = await buyer('/profiles/' + profile.id);
  const updated = { ...booking, offerVersion: current.packages[1].version, expectedPhotos: 249 };
  await buyer('/orders', updated, 400);
  const order = await buyer('/orders', { ...updated, extra: 1, expectedPrice: 5250 }, 201);
  assert.equal(order.package.photos + order.extra, 250);
});

test('Изменения пакета и условий требуют нового согласования, заказ сохраняет снимок условий', async t => {
  const { owner, buyer, form, profile, booking } = await marketplace(t);
  form.packages[1].name = 'Прогулка';
  await owner('/studio/profile', form, 200, 'PUT');
  await buyer('/orders', booking, 409);
  const fresh = async () => (await buyer('/profiles/' + profile.id)).packages[1].version;
  const renamed = await fresh();
  form.terms = 'Студия оплачивается отдельно';
  await owner('/studio/profile', form, 200, 'PUT');
  await buyer('/orders', { ...booking, offerVersion: renamed }, 409);
  await buyer('/orders', { ...booking, offerVersion: undefined }, 409);
  const order = await buyer('/orders', { ...booking, offerVersion: await fresh() }, 201);
  await owner('/studio/profile', { ...form, terms: 'Новые условия' }, 200, 'PUT');
  const saved = await buyer('/orders/' + order.id);
  assert.equal(saved.terms, form.terms);
  assert.equal(saved.package.name, 'Прогулка');
});

test('Срок ожидания снимает бронь, повторное предложение цены не продлевает срок', async t => {
  const { buyer, owner, profile, booking, sql, start, admin } = await marketplace(t);
  const order = await buyer('/orders', booking, 201);
  const path = '/orders/' + order.id;
  assert.equal(order.expiresAt, order.created + 86400000);
  const quoted = await owner(path + '/quote', { quote: 6400 });
  assert.equal((await owner(path + '/quote', { quote: 6600 })).expiresAt, quoted.expiresAt);
  sql("UPDATE orders SET expires_at = 1 WHERE status = 'quoted'");
  await buyer(path + '/accept', { quote: 6600 }, 409);
  assert.equal((await buyer(path)).status, 'expired');
  assert.equal((await buyer('/profiles/' + profile.id)).next.id, booking.slotId);
  assert.equal((await owner('/studio')).slots[0].booked, 0);
  const moderator = await admin();
  assert.equal((await moderator('/admin/orders?status=expired')).items[0].id, order.id);
  const second = await buyer('/orders', booking, 201);
  await start();
  assert.equal((await buyer('/orders/' + second.id)).expiresAt, second.expiresAt);
  sql("UPDATE orders SET expires_at = 1 WHERE status = 'pending'");
  await owner('/orders/' + second.id + '/confirm', {}, 409);
  await owner('/studio/slots/' + booking.slotId, {}, 200, 'DELETE');
});

test('Заявка не живёт дольше начала съёмки, нельзя создать слишком короткий интервал', async t => {
  const { owner, buyer, profile, booking, sql } = await marketplace(t);
  const localTime = new Date(Date.now() + 3600000).toISOString().slice(0, 16);
  const input = { localTime, timezone: 'UTC', city: 'Москва' };
  await owner('/studio/slots', { ...input, minutes: 59 }, 400);
  await owner('/studio/slots', { ...input, minutes: 60 }, 201);
  const { next } = await buyer('/profiles/' + profile.id);
  const order = await buyer('/orders', { ...booking, slotId: next.id }, 201);
  assert.equal(order.expiresAt, next.start);
  const path = '/orders/' + order.id;
  assert.equal((await owner(path + '/quote', { quote: 6000 })).expiresAt, next.start);
  sql('UPDATE slots SET start=1 WHERE id IN (SELECT slot_id FROM orders)');
  await buyer(path + '/accept', { quote: 6000 }, 409);
});

test('Профиль учитывает город и дату даже когда доступны только другие интервалы', async t => {
  const { buyer, profile, booking } = await marketplace(t);
  await buyer('/orders', booking, 201);
  const fresh = await buyer('/profiles/' + profile.id);
  for (const filters of [{ city: 'Москва' }, { date: profile.next.localTime.slice(0, 10) }]) {
    const html = profileView(fresh, { filters, favorites: [] });
    assert.match(html, /Нет свободного времени/);
    assert.match(html, /data-action="all-slots"/);
    assert.match(html, /disabled>Забронировать/);
    assert.equal(html.match(/disabled>Выбрать время/g).length, 2);
  }
});

test('После 50 загрузок заменяются только неиспользуемые файлы, в том числе в черновике', async t => {
  const { owner, buyer, form, image } = await marketplace(t);
  await owner('/studio/profile', { ...form, published: false }, 200, 'PUT');
  let firstUnused, last;
  for (let i = 0; i < 51; i++) {
    last = await owner('/studio/portfolio', photo, 201);
    firstUnused ??= last;
  }
  await owner(firstUnused.url.slice(4), undefined, 404);
  await owner(image.url.slice(4));
  await owner('/studio/profile', { ...form, portfolio: [last.id] }, 200, 'PUT');
  await buyer(last.url.slice(4));
  await buyer(image.url.slice(4), undefined, 404);
  await owner('/studio/profile', { ...form, portfolio: [], published: false }, 200, 'PUT');
  await owner('/studio/portfolio', photo, 201);
});

test('Обновление переписки возвращает новые сообщения и пропускает неизменённую галерею', async t => {
  const { owner, buyer, booking } = await marketplace(t);
  const path = '/orders/' + (await buyer('/orders', booking, 201)).id;
  await owner(path + '/confirm', {});
  const initial = await buyer(path + '/messages', { text: 'Здравствуйте!' }, 201);
  await owner(path + '/messages', { text: 'Добрый день!' }, 201);
  const url = path + '?after=' + initial.messages[0].id + '&gallery=' + initial.galleryVersion;
  const delta = await buyer(url);
  assert.deepEqual(delta.messages.map(m => m.body), ['Добрый день!']);
  assert.ok(!Object.hasOwn(delta, 'gallery'));
  await owner(path + '/photos', photo, 201);
  assert.equal((await buyer(url)).gallery.length, 1);
});

test('Миграция 1.1 сохраняет старые финалы, позволяет дослать недостающее и не сбрасывает сроки', async t => {
  const { owner, buyer, profile, booking, stop, start, sql } = await marketplace(t);
  const path = '/orders/' + (await buyer('/orders', booking, 201)).id;
  await owner(path + '/confirm', {});
  const old = await owner(path + '/photos', { ...photo, stage: 'final' }, 201);
  const pending = await buyer('/orders', { ...booking, slotId: profile.slots[1].id }, 201);
  await stop();
  sql(`DROP INDEX orders_deadline;
       DROP INDEX active_slot;
       CREATE UNIQUE INDEX active_slot ON orders(slot_id, scope) WHERE status <> 'cancelled';
       ALTER TABLE orders DROP COLUMN expires_at;
       ALTER TABLE photos DROP COLUMN released;
       UPDATE orders SET status='completed' WHERE status='confirmed';
       UPDATE profiles SET data=json_set(data,'$.packages[1].photos',300) WHERE owner IS NOT NULL;`);
  await start();
  assert.equal((await buyer('/profiles/' + profile.id)).packages.length, 1);
  assert.equal((await owner('/studio')).profile.packages[1].photos, 300);
  const hold = await buyer('/orders/' + pending.id);
  assert.ok(hold.expiresAt > Date.now());
  await buyer(old.url.slice(4));
  const extra = await owner(path + '/photos', { ...photo, stage: 'final' }, 201);
  await start();
  assert.equal((await buyer('/orders/' + pending.id)).expiresAt, hold.expiresAt);
  await buyer(extra.url.slice(4), undefined, 404);
  await owner(path + '/publish', {});
  await buyer(extra.url.slice(4));
  assert.equal((await buyer(path)).status, 'completed');
});

test('Заказ из старой версии на 251 фото можно исполнить без сокращения объёма', async t => {
  const { owner, buyer, booking, sql } = await marketplace(t);
  const path = '/orders/' + (await buyer('/orders', booking, 201)).id;
  await owner(path + '/confirm', {});
  await owner(path + '/photos', { ...photo, stage: 'final' }, 201);
  sql(`UPDATE orders SET data=json_set(data,'$.package.photos',249);
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<249)
    INSERT INTO photos (id, owner, order_id, stage, name, mime, data)
    SELECT 'legacy-'||i, owner, order_id, stage, name, mime, data FROM photos, n WHERE stage='final'`);
  assert.equal((await owner(path + '/publish', {})).status, 'confirmed');
  await owner(path + '/photos', { ...photo, stage: 'final' }, 201);
  await owner(path + '/photos', { ...photo, stage: 'final' }, 400);
  assert.equal((await owner(path + '/publish', {})).status, 'completed');
  assert.equal((await buyer(path)).gallery.length, 251);
});

function lastMail(dir) {
  const lines = readFileSync(join(dir, 'test-mail.jsonl'), 'utf8').trim().split('\n');
  const mail = JSON.parse(lines.at(-1));
  const code = mail.text.match(/^\d{8}$/m)[0];
  return { code, email: mail.to.address, subject: mail.subject, count: lines.length };
}

async function registerVerified(app, api, role = 'client') {
  const form = registration(role);
  const challenge = await api('/auth/register', form, 202);
  assert.equal(challenge.purpose, 'signup');
  const { code, email } = lastMail(app.dir);
  assert.equal(email, form.email);
  const confirmation = { ...challenge, code };
  const { user } = await api('/auth/confirm', confirmation);
  assert.equal(user.emailVerified, true);
  assert.equal(user.role, role);
  return { user, form, confirmation };
}

test('С почтой регистрация откладывается до подтверждения. Код одноразовый и привязан к действию', async t => {
  const app = await fixture(t, { mail: true });
  const api = app.browser();
  const account = registration('photographer');
  const ticket = await api('/auth/register', account, 202);
  assert.equal((await api('/session')).user, null);
  const { code } = lastMail(app.dir);
  assert.equal(Object.hasOwn(ticket, 'code'), false);
  await api('/auth/reset', { ...ticket, code, password: 'new-password' }, 400);
  const { user } = await api('/auth/confirm', { ...ticket, code });
  assert.equal(user.emailVerified, true);
  assert.equal(user.role, 'photographer');
  await api('/auth/confirm', { ...ticket, code }, 400);
  assert.equal((await api('/session')).user.email, account.email);
  assert.ok(!JSON.stringify(user).includes('password'));
});

test('Сброс пароля отзывает все сеансы и допускает только одно подтверждение', async t => {
  const app = await fixture(t, { mail: true });
  const api = app.browser(), another = app.browser(), guest = app.browser();
  const { form } = await registerVerified(app, api);
  await another('/auth/login', form);
  const ticket = await guest('/auth/forgot', { email: form.email }, 202);
  const { code } = lastMail(app.dir);
  const replacement = { ...ticket, code, password: 'fresh-password' };
  const statuses = await Promise.all([1, 2].map(() => guest('/auth/reset', replacement, null)));
  assert.deepEqual(statuses.sort(), [200, 400]);
  for (const browser of [api, another, guest]) assert.equal((await browser('/session')).user, null);
  await api('/auth/login', form, 401);
  await api('/auth/login', { ...form, password: replacement.password });
  const unknown = await guest('/auth/forgot', { email: 'unknown@example.test' }, 202);
  assert.deepEqual(Object.keys(unknown), Object.keys(ticket));
  assert.equal(lastMail(app.dir).count, 2);
});

test('Повторная отправка, ограничение попыток и срок действия кода', async t => {
  const { browser, sql, dir, start } = await fixture(t, { mail: true });
  const api = browser();
  const ticket = await api('/auth/register', registration('client'), 202);
  const original = lastMail(dir);
  await api('/auth/resend', ticket, 429);
  sql('UPDATE account_limits SET expires = 0');
  const newer = await api('/auth/resend', ticket, 202);
  assert.notEqual(newer.challenge, ticket.challenge);
  await api('/auth/confirm', { ...ticket, code: original.code }, 400);
  const { code } = lastMail(dir);
  const wrong = code === '00000000' ? '11111111' : '00000000';
  for (let i = 0; i < 5; i++) await api('/auth/confirm', { ...newer, code: wrong }, 400);
  await start();
  await api('/auth/confirm', { ...newer, code }, 400);
  const expiring = await api('/auth/register', registration('photographer'), 202);
  sql('UPDATE account_codes SET expires = 1');
  await api('/auth/confirm', { ...expiring, code: lastMail(dir).code }, 400);
});

test('Переход с 1.2 сохраняет вход, подтверждение существующей почты требует сеанса владельца', async t => {
  const app = await fixture(t);
  const api = app.browser();
  const { user } = await api('/auth/register', registration('client'), 201);
  assert.equal(user.emailVerified, false);
  await api('/auth/verify', {}, 503);
  await app.stop();
  app.sql('ALTER TABLE users DROP COLUMN email_verified; ALTER TABLE sessions DROP COLUMN second_step;');
  await app.start(true, true);
  assert.equal((await api('/session')).user.id, user.id);
  const ticket = await api('/auth/verify', {}, 202);
  const input = { ...ticket, code: lastMail(app.dir).code };
  await app.browser()('/auth/confirm', input, 400);
  await api('/auth/confirm', input);
  assert.equal((await api('/session')).user.emailVerified, true);
  await api('/auth/verify', {}, 409);
});

test('Смена пароля оставляет только текущий сеанс. Выход со всех устройств отзывает и его', async t => {
  const app = await fixture(t, { mail: true });
  const api = app.browser(), second = app.browser();
  const { form } = await registerVerified(app, api);
  await second('/auth/login', form);
  const ticket = await second('/auth/forgot', { email: form.email }, 202);
  const code = lastMail(app.dir).code;
  const password = 'another-password';
  await api('/auth/change-password', { currentPassword: 'mistake', password }, 400);
  await api('/auth/change-password', { currentPassword: form.password, password });
  await second('/auth/reset', { ...ticket, code, password }, 400);
  await second('/orders', undefined, 401);
  await api('/orders');
  await second('/auth/login', { ...form, password });
  await api('/auth/logout-all', {});
  await api('/orders', undefined, 401);
  await second('/orders', undefined, 401);
});

test('Второй шаг входа администратора обязателен после включения, обычный сброс недоступен', async t => {
  const app = await fixture(t, { mail: true });
  const password = execFileSync(process.execPath, ['server.mjs', '--create-admin', email], {
    env: app.env, cwd, encoding: 'utf8',
  }).trim().split('\n').at(-1);
  const api = app.browser();
  await api('/admin/login', { email, password });
  await app.start(true, true, true);
  await api('/admin/actions', undefined, 401);
  const ticket = await api('/admin/login', { email, password }, 202);
  await api('/admin/actions', undefined, 401);
  const input = { ...ticket, code: lastMail(app.dir).code };
  await api('/auth/confirm', input, 400);
  await api('/admin/confirm', input);
  await api('/admin/confirm', input, 400);
  await api('/admin/actions');
  await app.start(true, true, true);
  await api('/admin/actions');
  await api('/auth/forgot', { email }, 202);
  assert.equal(lastMail(app.dir).count, 1);
});

test('Лимит входа сохраняется после перезапуска и снимается по истечении интервала', async t => {
  const app = await fixture(t);
  const api = app.browser();
  const form = registration('client');
  await api('/auth/register', form, 201);
  await api('/auth/logout', {});
  for (let n = 0; n < 8; n++) await api('/auth/login', { ...form, password: 'invalid' }, 401);
  await app.start();
  await api('/auth/login', form, 429);
  app.sql('UPDATE account_limits SET expires = 1');
  await api('/auth/login', form);
});

test('При отказе SMTP регистрация не завершается, а восстановление сохраняет нейтральный ответ', async t => {
  const app = await fixture(t, { mail: true });
  const api = app.browser();
  const account = { ...registration('client'), email: 'delivery-failed@example.test' };
  const failed = await api('/auth/register', account, 503);
  assert.match(failed.error, /Не удалось отправить письмо/);
  assert.equal((await api('/session')).user, null);
  await api('/auth/login', account, 401);
  const ticket = await api('/auth/forgot', { email: account.email }, 202);
  assert.equal(ticket.purpose, 'reset');
});

test('Администратор может проверить почту до включения второго шага входа', async t => {
  const app = await fixture(t, { mail: true });
  const api = await app.admin();
  const ticket = await api('/auth/verify', {}, 202);
  const { code } = lastMail(app.dir);
  await app.browser()('/auth/confirm', { ...ticket, code }, 400);
  const { user } = await api('/auth/confirm', { ...ticket, code });
  assert.equal(user.emailVerified, true);
  assert.equal(user.role, 'admin');
});

test('1.4 Бюджет учитывает ретушь и более длинное время в тот же день', async t => {
  const { owner, buyer, profile } = await marketplace(t);
  await owner('/studio/slots', { city: 'Москва', localTime: profile.next.localTime.slice(0,10) + 'T15:00', minutes: 120 }, 201);
  const state = { profiles: (await buyer('/catalog')).profiles, filters: { name: 'анна', city: 'Москва', frames: '7', budget: '4000' }, photoIndices: {}, favorites: [] };
  const [found] = filteredProfiles(state);
  assert.equal(found.id, profile.id);
  assert.match(card(found, state), /15:00/);
  assert.match(card(found, state), /4\s000 ₽/);
  state.filters.budget = '3999';
  assert.equal(filteredProfiles(state).length, 0);
});

test('1.5 Сравнение избранных по доступной цене и городу', async t => {
  const { compareOffers } = await import('../public/market.js');
  const { profile } = await marketplace(t);
  const html = compareOffers([profile, { ...profile, name: '<Кирилл>', availability: [] }], { city: 'Тула', frames: '8' });
  assert.match(html, /4\s500 ₽/);
  assert.match(html, /3 доп./);
  assert.match(html, /Нет подходящего/);
  assert.match(html, /&lt;Кирилл&gt;/);
  assert.doesNotMatch(html, /Москва/);
});

test('1.6 Серия дат сохраняет местное время, при конфликте откатывается целиком', async t => {
  const { owner, profile } = await marketplace(t);
  const localTime = new Date(Date.now() + 10 * 86400000).toISOString().slice(0,10) + 'T09:30';
  const base = { city: 'Москва', localTime, minutes: 90, timezone: 'Europe/Moscow' };
  await owner('/studio/slots', { ...base, count: 13 }, 400);
  const result = await owner('/studio/slots', { ...base, count: 3, step: 7 }, 201);
  assert.equal(result.count, 3);
  const series = (await owner('/studio')).slots.slice(profile.slots.length);
  assert.equal(series.length, 3);
  assert.ok(series.every(s => s.localTime.endsWith('09:30')));
  assert.equal(series[2].start - series[0].start, 14 * 86400000);
  const prior = new Date(Date.parse(localTime + ':00Z') - 86400000).toISOString().slice(0,16);
  await owner('/studio/slots', { ...base, localTime: prior, count: 2, step: 1 }, 409);
  assert.equal((await owner('/studio')).slots.length, 5);
});

test('1.7 Поиск заказа и экспорт события с реальным часовым поясом и длительностью', async t => {
  const { searchOrders, calendarEvent } = await import('../public/schedule.js');
  const { owner, buyer, booking, profile } = await marketplace(t);
  const pending = await buyer('/orders', booking, 201);
  assert.throws(() => calendarEvent(pending));
  await owner('/orders/' + pending.id + '/confirm', {});
  const orders = await buyer('/orders');
  assert.equal(searchOrders(orders, { status: 'pending' }).length, 0);
  const [found] = searchOrders(orders, { query: 'МОСКВА', day: pending.localTime.slice(0,10) });
  assert.equal(found.start, profile.next.start);
  const file = calendarEvent({ ...found, location: 'Студия, зал; 1\n' + 'э'.repeat(120) });
  assert.ok(file.split('\r\n').every(line => Buffer.byteLength(line) <= 75));
  assert.ok(file.includes('DTSTART:' + new Date(found.start).toISOString().replaceAll(/[-:]/g,'').slice(0,15) + 'Z'));
  assert.ok(file.includes('DTEND:' + new Date(found.start + 3600000).toISOString().replaceAll(/[-:]/g,'').slice(0,15) + 'Z'));
});

test('1.8 Обновления видит адресат. Старое подтверждение не скрывает новое сообщение', async t => {
  const { owner, buyer, booking, browser } = await marketplace(t);
  const order = await buyer('/orders', booking, 201);
  const path = '/orders/' + order.id;
  const [notice] = await owner('/updates');
  assert.equal(notice.id, order.id);
  assert.deepEqual(await buyer('/updates'), []);
  const stranger = browser();
  await stranger('/auth/register', { ...registration('client'), email:'third@example.test' }, 201);
  assert.deepEqual(await stranger('/updates'), []);
  await stranger(path + '/read', notice, 404);
  await buyer(path + '/messages', { text:'Добрый день' }, 201);
  await owner(path + '/read', notice);
  const [latest] = await owner('/updates');
  assert.equal(latest.label, 'Новое сообщение');
  await owner(path + '/read', latest);
  assert.deepEqual(await owner('/updates'), []);
  await owner(path + '/confirm', {});
  assert.equal((await buyer('/updates'))[0].label, 'Заказ подтверждён');
});

test('1.9 Только администратор видит сводку без демо, резервная копия включает активную бронь', async t => {
  const { owner, buyer, booking, admin, dir, env } = await marketplace(t);
  const order = await buyer('/orders', booking, 201);
  await owner('/admin/summary', undefined, 403);
  const manager = await admin();
  const data = await manager('/admin/summary');
  assert.equal(data.clients, 1);
  assert.equal(data.photographers, 1);
  assert.deepEqual(data.orders, [{ status: 'pending', count: 1, amount: 5500 }]);
  const result = execFileSync(process.execPath, ['backup.mjs'], {
    env: { ...env, KADR_BACKUP_DIR: join(dir, 'copy') }, cwd, encoding: 'utf8',
  });
  const snapshot = new DatabaseSync(result.trim().replace('Копия создана и проверена ',''), { readOnly: true });
  try {
    assert.equal(snapshot.prepare('SELECT id FROM orders').get().id, order.id);
    assert.ok(snapshot.prepare('SELECT length(data) AS n FROM photos').get().n > 0);
  } finally { snapshot.close(); }
});

async function withMove(t) {
  const app = await marketplace(t);
  const { owner, buyer, booking, profile } = app;
  const order = await buyer('/orders', booking, 201);
  const path = '/orders/' + order.id;
  await owner(path + '/quote', { quote: 4700 });
  await buyer(path + '/accept', { quote: 4700 });
  await owner('/studio/slots', { localTime: profile.next.localTime.slice(0,10) + 'T16:00', city: 'Москва', minutes: 60 }, 201);
  const [slot] = await buyer(path + '/times');
  return { ...app, path, order, target: { slotId: slot.id, original: order.start } };
}

test('2.0 Только другая сторона подтверждает перенос, цена сохраняется, прежнее время освобождается', async t => {
  const { path, buyer, owner, target, booking, profile } = await withMove(t);
  const offer = await buyer(path + '/propose', target);
  const key = { proposal: offer.move.id };
  assert.equal(offer.start, target.original);
  await buyer(path + '/approve', key, 403);
  await owner(path + '/propose', target, 409);
  await buyer('/orders', booking, 409);
  const moved = await owner(path + '/approve', key);
  assert.equal(moved.quote, 4700);
  assert.equal(moved.localTime, offer.move.localTime);
  assert.notEqual(moved.start, offer.start);
  assert.equal((await buyer('/profiles/' + profile.id)).next.id, booking.slotId);
  await owner(path + '/approve', key, 409);
  await buyer('/orders', booking, 201);
});

test('2.0 Занятый интервал не перезаписывается. Отказ и отзыв сохраняют исходную бронь', async t => {
  const { path, buyer, owner, target, booking, profile } = await withMove(t);
  await buyer(path + '/propose', { ...target, slotId: profile.slots[1].id }, 409);
  const first = await owner(path + '/propose', target);
  const old = { proposal:first.move.id };
  assert.equal((await owner(path + '/decline', old)).move.status, 'withdrawn');
  const second = await owner(path + '/propose', target);
  const key = { proposal:second.move.id };
  await buyer(path + '/approve', old, 409);
  await buyer('/orders', { ...booking, slotId: target.slotId }, 201);
  await buyer(path + '/approve', key, 409);
  const declined = await buyer(path + '/decline', key);
  assert.equal(declined.start, target.original);
  assert.equal(declined.move.status, 'declined');
});

test('2.0 Закрытые и истёкшие предложения недоступны, посторонние не видят варианты', async t => {
  const { path, buyer, owner, browser, target, sql } = await withMove(t);
  const stranger = browser();
  await stranger('/auth/register', { ...registration('client'), email:'third@example.test' }, 201);
  await stranger(path + '/times', undefined, 404);
  const first = await owner(path + '/propose', target);
  sql("UPDATE orders SET data=json_set(data,'$.move.until',1)");
  await buyer(path + '/approve', { proposal: first.move.id }, 409);
  assert.equal((await buyer(path)).move.status, 'expired');
  const second = await owner(path + '/propose', target);
  await buyer(path + '/cancel', {});
  await buyer(path + '/approve', { proposal: second.move.id }, 409);
});

test('2.1 Сравнение учитывает все фото, общий фильтр, приоритет света и сюжета', async () => {
  const { similarity, size, matches } = await import('../public/vision/features.js');
  const ref = new Uint8Array(size);
  ref[0] = 200;
  ref[512] = 160;
  const otherLight = ref.slice();
  otherLight.fill(0,512);
  otherLight[513] = 160;
  otherLight.fill(245,576);
  const otherSubject = ref.slice();
  otherSubject[0] = 0;
  otherSubject[1] = 200;
  assert.ok(similarity(ref, otherLight,'subject') > similarity(ref, otherSubject,'subject'));
  assert.ok(similarity(ref, otherLight,'light') < similarity(ref, otherSubject,'light'));
  const { seedProfiles } = await import('../catalog.mjs');
  const profiles = seedProfiles.slice(0,2).map(p => ({ ...p, availability: [] }));
  const vectors = new Map([[profiles[0].portfolio[0],otherSubject], [profiles[1].portfolio[2],ref]]);
  const state = { matches: matches(profiles,ref,vectors), profiles, sort:'similar', filters:{}, photoIndices:{}, favorites:[] };
  assert.deepEqual(filteredProfiles(state).map(p=>p.id),['mikhail','anna']);
  assert.ok(card(profiles[1],state).includes('src="' + profiles[1].portfolio[2] + '"'));
  state.filters.city = 'Москва';
  assert.deepEqual(filteredProfiles(state).map(p=>p.id),['anna']);
});

test('2.1 Поиск не раскрывает чужие заказы, черновики, скрытые и убранные работы', async t => {
  const { owner, buyer, booking, image, form, profile, admin, start } = await marketplace(t);
  const moderator = await admin();
  const extra = await owner('/studio/portfolio', photo, 201);
  const order = await buyer('/orders', booking, 201);
  await owner('/orders/' + order.id + '/confirm', {});
  const privateImage = await owner('/orders/' + order.id + '/photos', photo, 201);
  async function ready() {
    for (let i=0; i<100; i++) {
      const result = await buyer('/visual-index');
      assert.equal(result.unavailable, false);
      if (!result.pending) return result.vectors;
      await new Promise(resolve => setTimeout(resolve,100));
    }
    assert.fail('Превышено время ожидания индекса');
  }
  const scores = await ready();
  assert.ok(scores[image.url]);
  assert.equal(scores[extra.url],undefined);
  assert.equal(scores[privateImage.url],undefined);
  const moderation = '/admin/profiles/' + profile.id + '/moderation';
  await moderator(moderation, { hidden:true,reason:'Проверка' }, 200, 'PUT');
  assert.equal((await ready())[image.url],undefined);
  await moderator(moderation, { hidden:false }, 200, 'PUT');
  await owner('/studio/profile', { ...form, published:false }, 200, 'PUT');
  assert.equal((await ready())[image.url],undefined);
  await owner('/studio/profile', { ...form, portfolio:[extra.id] }, 200, 'PUT');
  await start(false);
  assert.deepEqual(Object.keys(await ready()),[extra.url]);
  await buyer('/visual-index', { ref:'unused' }, 404);
});

test('2.1 Подбор на разных фото и исключение скрытой демонстрационной анкеты', async t => {
  const { browser, admin } = await fixture(t);
  const api = browser();
  const { similarity } = await import('../public/vision/features.js');
  const { vectors } = await api('/visual-index');
  const sample = name => Buffer.from(vectors['/images/' + name + '.webp'], 'base64');
  assert.ok(similarity(sample('portrait3'),sample('portrait2')) > similarity(sample('portrait3'),sample('product')));
  assert.ok(similarity(sample('wedding2'),sample('couple2')) > similarity(sample('wedding2'),sample('product')));
  const moderator = await admin();
  await moderator('/admin/profiles/pavel/moderation', { hidden:true,reason:'Проверка' }, 200, 'PUT');
  assert.equal((await api('/visual-index')).vectors['/images/product.webp'],undefined);
});

test('Замена приложения и восстановление снимка сохраняют аккаунты, фото и заказ', async t => {
  const { dir, buyer, owner, booking, image, env, start, stop } = await marketplace(t,{production:true});
  const order = await buyer('/orders',booking,201);
  const bytes = await owner(image.url.slice(4));
  const next = join(dir,'new-app');
  mkdirSync(next);
  for (const name of readdirSync(cwd).filter(n => n.endsWith('.mjs') || ['public','owner.json','sample-vectors.json','package.json'].includes(n))) {
    cpSync(join(cwd,name),join(next,name),{recursive:true});
  }
  symlinkSync(join(cwd,'node_modules'),join(next,'node_modules'),'junction');
  const copies = join(dir,'copies');
  env.KADR_REQUIRE_DB='1';
  execFileSync(process.execPath,['backup.mjs'],{cwd:next,env:{...env,KADR_BACKUP_DIR:copies}});
  for (const folder of [dir,join(copies,readdirSync(copies)[0])]) {
    await stop();
    env.KADR_DATA_DIR=folder;
    await start(false,false,false,next);
    assert.equal((await buyer('/session')).user.role,'client');
    assert.equal((await owner('/session')).user.role,'photographer');
    assert.deepEqual(await owner(image.url.slice(4)),bytes);
    assert.equal((await buyer('/orders/'+order.id)).id,order.id);
    assert.equal(existsSync(join(next,'data')),false);
  }
});

test('Администратор Amvera отвергает /app/data до открытия базы', () => {
  assert.throws(()=>execFileSync(process.execPath,['server.mjs','--create-admin',email],{
    cwd,env:{...process.env,AMVERA:'1',KADR_ORIGIN:'https://ra.ru',KADR_DATA_DIR:'/app/data'},stdio:'pipe'
  }),/KADR_DATA_DIR/);
});

test('При нехватке места резервирование завершается до создания снимка', async t => {
  const { dir,env,stop } = await fixture(t,{production:true});
  await stop();
  const fake = "import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module'; fs.statfsSync=()=>({blocks:100,bavail:1,bsize:4096}); syncBuiltinESMExports()";
  const args = ['--import','data:text/javascript,'+encodeURIComponent(fake),'backup.mjs'];
  assert.throws(()=>execFileSync(process.execPath,args,{env,cwd,stdio:'pipe'}),/Недостаточно места/);
  assert.deepEqual(readdirSync(join(dir,'backups')),[]);
  assert.ok(existsSync(join(dir,'kadr.sqlite')));
});

test('Первый администратор создаётся один раз, пароль не заменяется', async t => {
  const { env, start, browser, sql, request } = await fixture(t, {production:true});
  const password = 'example-test-password-213';
  env.KADR_REQUIRE_DB = '1';
  env.KADR_BOOTSTRAP_EMAIL = email.toUpperCase();
  env.KADR_BOOTSTRAP_PASSWORD = password;
  await start(false);
  await browser()('/admin/login', {email,password});
  assert.equal((await request('/health')).headers.get('x-rakurs-version'), '2.1.3');
  env.KADR_BOOTSTRAP_PASSWORD = password + 'changed';
  await start(false);
  await browser()('/admin/login', {email,password:env.KADR_BOOTSTRAP_PASSWORD},401);
  await browser()('/admin/login', {email,password});
  sql("DELETE FROM sessions; DELETE FROM users WHERE role='admin'");
  await start(false);
  await browser()('/admin/login', {email,password:env.KADR_BOOTSTRAP_PASSWORD},401);
});

test('Запуск с неполными данными, коротким паролем или занятой почтой не выдаёт права', async t => {
  const {env, start, browser} = await fixture(t, {production:true});
  const client = registration('client');
  await browser()('/auth/register',client,201);
  env.KADR_BOOTSTRAP_EMAIL = email;
  await start(false);
  env.KADR_BOOTSTRAP_PASSWORD = 'short';
  await start(false);
  await browser()('/admin/login',{email,password:'short'},401);
  env.KADR_BOOTSTRAP_EMAIL = client.email;
  env.KADR_BOOTSTRAP_PASSWORD = 'example-other-test-password';
  await start(false);
  await browser()('/admin/login',{email:client.email,password:env.KADR_BOOTSTRAP_PASSWORD},401);
  await browser()('/auth/login',client);
});
