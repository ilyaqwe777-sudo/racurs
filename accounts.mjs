import { randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { adminSecondStep, emailPattern, mailEnabled, sendCode } from './mail.mjs';

const minute = 60_000;
const maxAttempts = 5;
const proxyHops = Number(process.env.KADR_PROXY_HOPS || 0);
function clientAddress(req) {
  if (Number.isSafeInteger(proxyHops) && proxyHops > 0) {
    const value = req.headers['x-forwarded-for']?.split(',').at(-proxyHops)?.trim();
    if (value && isIP(value)) return value;
  }
  return req.socket.remoteAddress || 'local';
}

export function accounts({ db, get, run, transaction, body, json, fault, emailAddress, required, hash, random,
  passwordRecord, goodPassword, signIn, publicUser, authenticated, cookie }) {
  transaction(() => {
    if (!db.prepare('PRAGMA table_info(users)').all().some(column => column.name === 'email_verified')) {
      db.exec('ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0');
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS account_codes (
        id_hash TEXT PRIMARY KEY, digest TEXT NOT NULL, purpose TEXT NOT NULL, email TEXT NOT NULL,
        user_id TEXT REFERENCES users(id), signup TEXT, expires INTEGER NOT NULL, remaining INTEGER NOT NULL,
        UNIQUE (email, purpose)
      );
      CREATE INDEX IF NOT EXISTS account_codes_expiry ON account_codes(expires);
      CREATE TABLE IF NOT EXISTS account_limits (
        bucket TEXT PRIMARY KEY, hits INTEGER NOT NULL, expires INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS account_limits_expiry ON account_limits(expires);
    `);
    // Require a new sign-in when the second step is first switched on.
    if (!db.prepare('PRAGMA table_info(sessions)').all().some(column => column.name === 'second_step')) {
      db.exec('ALTER TABLE sessions ADD COLUMN second_step INTEGER NOT NULL DEFAULT 0');
    }
    if (adminSecondStep) db.exec("DELETE FROM sessions WHERE second_step = 0 AND user_id IN (SELECT id FROM users WHERE role = 'admin')");
  });

  function limit(ctx, key, max, window = 15 * minute) {
    const now = Date.now();
    const bucket = hash(key);
    const row = get(`
      INSERT INTO account_limits(bucket,hits,expires) VALUES (?,1,?)
      ON CONFLICT(bucket) DO UPDATE SET
        hits = CASE WHEN expires <= ? THEN 1 ELSE hits+1 END,
        expires = CASE WHEN expires <= ? THEN excluded.expires ELSE expires END
      RETURNING hits, expires
    `, bucket, now + window, now, now);
    if (row.hits > max) {
      const seconds = Math.max(1, Math.ceil((row.expires - now) / 1000));
      ctx.res.setHeader('Retry-After', seconds);
      throw fault(429, 'Слишком много запросов. Повторите через ' + seconds + ' с.');
    }
  }

  function password(value) {
    if (typeof value !== 'string' || value.length < 8 || value.length > 200 || !value.trim()) {
      throw fault(400, 'Введите пароль от 8 до 200 символов.');
    }
    return value;
  }

  function createAccount(ctx, email, data, verified) {
    const id = randomUUID();
    const result = run(`INSERT INTO users (id, name, email, password, role, email_verified)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(email) DO NOTHING`,
      id, data.name, email, data.password, data.role, Number(verified));
    if (!result.changes) throw fault(409, 'Аккаунт с такой почтой уже существует.');
    return signIn(ctx, get('SELECT * FROM users WHERE id = ?', id));
  }

  async function issue(ctx, purpose, email, userId = null, signup = null, previous = null) {
    if (!mailEnabled) throw fault(503, 'Отправка писем пока не настроена.');
    if (!emailPattern.test(email)) throw fault(400, 'Для этого адреса отправка писем недоступна.');
    limit(ctx, 'resend:' + purpose + ':' + email, 1, minute);
    limit(ctx, 'mail:' + email, 6);
    limit(ctx, 'outbound:' + clientAddress(ctx.req), 60);
    const challenge = random();
    const code = String(randomInt(100_000_000)).padStart(8, '0');
    const expires = Date.now() + 10 * minute;
    // The browser holds the random part. Neither it nor the code is stored in clear text.
    run(`INSERT INTO account_codes(id_hash,digest,purpose,email,user_id,signup,expires,remaining)
      VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(email,purpose) DO UPDATE SET id_hash=excluded.id_hash, digest=excluded.digest,
      user_id=excluded.user_id, signup=excluded.signup, expires=excluded.expires, remaining=excluded.remaining`,
      hash(challenge), hash(challenge + ':' + code), purpose, email, userId, signup, expires, maxAttempts);

    const failed = () => {
      console.error('Ошибка доставки кода. Проверьте подключение и настройки SMTP.');
      // The form still holds the old challenge after a failed resend. Allow retry only.
      const id = hash(challenge);
      run('UPDATE account_codes SET remaining = 0, id_hash = ? WHERE id_hash = ?', previous || id, id);
    };
    if (purpose === 'reset') {
      // Keep recovery responses independent of account existence and SMTP latency.
      if (userId) void sendCode(email, purpose, code).catch(failed).catch(() => {
        console.error('Не удалось аннулировать код восстановления.');
      });
    } else {
      try {
        await sendCode(email, purpose, code);
      } catch {
        failed();
        throw fault(503, 'Не удалось отправить письмо. Повторите через минуту.');
      }
    }
    return { challenge, purpose, expires, resendAt: Date.now() + minute };
  }

  function lookup(input) {
    const key = input.challenge;
    if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) return null;
    return get('SELECT * FROM account_codes WHERE id_hash = ? AND expires > ?', hash(key), Date.now());
  }

  const invalid = () => fault(400, 'Код неверный или истёк. Проверьте его или запросите новый.');
  function check(ctx, input, purpose) {
    const row = lookup(input);
    if (!row || row.purpose !== purpose || row.remaining <= 0) throw invalid();
    if (purpose === 'verify' && (!ctx.user || ctx.user.id !== row.user_id)) throw invalid();
    const code = typeof input.code === 'string' ? input.code.trim() : '';
    if (!/^\d{8}$/.test(code) ||
        !timingSafeEqual(Buffer.from(row.digest), Buffer.from(hash(input.challenge + ':' + code))) ||
        (purpose === 'reset' && !row.user_id)) {
      run('UPDATE account_codes SET remaining = remaining - 1 WHERE id_hash = ?', row.id_hash);
      throw invalid();
    }
    return row;
  }

  function consume(row) {
    const deleted = run('DELETE FROM account_codes WHERE id_hash = ? AND expires > ? AND remaining > 0', row.id_hash, Date.now());
    if (!deleted.changes) throw invalid();
  }

  function revoke(id) {
    run('DELETE FROM sessions WHERE user_id = ?', id);
    run('DELETE FROM account_codes WHERE user_id = ?', id);
  }

  function replacePassword(id, record, verified) {
    run('UPDATE users SET password = ?, email_verified = max(email_verified, ?) WHERE id = ?', record, Number(verified), id);
    revoke(id);
    return get('SELECT * FROM users WHERE id = ?', id);
  }

  return async function accountApi(ctx, path) {
    const { req, res } = ctx;
    const input = await body(req, 8192);
    const ip = clientAddress(req);
    run('DELETE FROM account_limits WHERE expires <= ?', Date.now());
    run('DELETE FROM account_codes WHERE expires <= ?', Date.now());
    limit(ctx, 'api:' + ip, 240);
    const ok = data => json(res, data);
    const challenge = async (...args) => json(res, await issue(ctx, ...args), 202);
    if (path === '/api/auth/register') {
      const email = emailAddress(input.email);
      const name = required(input.name, 90, 'Введите имя.');
      const role = input.role === 'photographer' ? 'photographer' : 'client';
      limit(ctx, 'register:' + ip, 40);
      if (get('SELECT id FROM users WHERE email = ?', email)) throw fault(409, 'Аккаунт с такой почтой уже существует.');
      const signup = { name, role, password: await passwordRecord(password(input.password)) };
      if (mailEnabled) return challenge('signup', email, null, JSON.stringify(signup));
      return json(res, { user: createAccount(ctx, email, signup, false) }, 201);
    }
    if (path === '/api/auth/login' || path === '/api/admin/login') {
      const email = emailAddress(input.email, true);
      const admin = path === '/api/admin/login';
      const key = 'login:' + (admin ? 'admin:' : 'site:') + email;
      limit(ctx, key, 8);
      const account = get('SELECT * FROM users WHERE email = ?', email);
      const valid = await goodPassword(input.password, account?.password || 'unknown:' + '0'.repeat(128));
      if (!valid || !account || (account.role === 'admin') !== admin ||
          !get('SELECT 1 FROM users WHERE id = ? AND password = ?', account.id, account.password)) {
        throw fault(401, 'Проверьте почту и пароль.');
      }
      run('DELETE FROM account_limits WHERE bucket = ?', hash(key));
      if (admin && adminSecondStep) return challenge('admin', email, account.id);
      return ok({ user: signIn(ctx, account) });
    }
    if (path === '/api/auth/forgot') {
      const email = emailAddress(input.email);
      const account = get("SELECT id FROM users WHERE email = ? AND role IN ('photographer','client')", email);
      return challenge('reset', email, account?.id);
    }
    if (path === '/api/auth/verify') {
      const user = authenticated(ctx);
      if (!user.email || user.demo_group || user.email_verified) throw fault(409, 'Подтверждение почты недоступно.');
      return challenge('verify', user.email, user.id);
    }
    if (path === '/api/auth/resend') {
      const row = lookup(input);
      if (!row || (row.purpose === 'verify' && ctx.user?.id !== row.user_id)) throw invalid();
      return challenge(row.purpose, row.email, row.user_id, row.signup, row.purpose === 'reset' ? null : row.id_hash);
    }
    if (path === '/api/auth/confirm' || path === '/api/admin/confirm') {
      const purpose = path === '/api/admin/confirm' ? 'admin' : input.purpose;
      if (!mailEnabled) throw invalid();
      if (path === '/api/admin/confirm' ? !adminSecondStep : !['signup', 'verify'].includes(purpose)) throw invalid();
      const row = check(ctx, input, purpose);
      const user = transaction(() => {
        consume(row);
        if (purpose === 'signup') return createAccount(ctx, row.email, JSON.parse(row.signup), true);
        const account = get('SELECT * FROM users WHERE id = ? AND email = ?', row.user_id, row.email);
        if (!account || (purpose === 'admin' && account.role !== 'admin')) throw invalid();
        run('UPDATE users SET email_verified = 1 WHERE id = ?', account.id);
        account.email_verified = 1;
        return purpose === 'admin' ? signIn(ctx, account, true) : publicUser(account);
      });
      return ok({ user });
    }
    if (path === '/api/auth/reset') {
      if (!mailEnabled) throw invalid();
      const row = check(ctx, input, 'reset');
      const record = await passwordRecord(password(input.password));
      transaction(() => {
        consume(row);
        if (!get("SELECT 1 FROM users WHERE id = ? AND email = ? AND role <> 'admin'", row.user_id, row.email)) throw invalid();
        replacePassword(row.user_id, record, true);
        run('DELETE FROM account_limits WHERE bucket = ?', hash('login:site:' + row.email));
      });
      if (ctx.user?.id === row.user_id) cookie(req, res, 'kadr_session', '', 0);
      return ok({ ok: true });
    }
    if (path === '/api/auth/change-password' || path === '/api/auth/logout-all') {
      const user = authenticated(ctx);
      if (user.demo_group) throw fault(403, 'Недоступно в демо-режиме.');
      if (path === '/api/auth/logout-all') {
        transaction(() => revoke(user.id));
        cookie(req, res, 'kadr_session', '', 0);
        return ok({ ok: true });
      }
      limit(ctx, 'change:' + user.id, 8);
      if (!(await goodPassword(input.currentPassword, user.password))) throw fault(400, 'Проверьте текущий пароль.');
      if (input.password === input.currentPassword) throw fault(400, 'Введите другой пароль.');
      const record = await passwordRecord(password(input.password));
      return ok({ user: transaction(() => {
        if (!get('SELECT 1 FROM sessions WHERE token = ? AND user_id = ? AND expires > ?', ctx.token, user.id, Date.now())) {
          throw fault(401, 'Войдите в аккаунт снова.');
        }
        const updated = replacePassword(user.id, record, false);
        return signIn(ctx, updated, user.role === 'admin' && adminSecondStep);
      }) });
    }
    throw fault(404, 'Страница не найдена.');
  };
}
