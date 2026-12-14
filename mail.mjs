const env = process.env;
export const emailPattern = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
export const adminSecondStep = env.KADR_ADMIN_2FA === '1';
const settings = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM'];
export const mailEnabled = settings.some(key => env[key]) || env.KADR_MAIL_REQUIRED === '1' || adminSecondStep;
let transport;
if (mailEnabled) {
  const port = Number(env.SMTP_PORT || 465);
  if (!env.SMTP_HOST || !env.SMTP_USER || !env.SMTP_PASS || !emailPattern.test(env.SMTP_FROM || '') ||
      !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Проверьте SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS и SMTP_FROM. См. README.md.');
  }
  const { default: nodemailer } = await import('nodemailer');
  transport = nodemailer.createTransport({
    host: env.SMTP_HOST, port, secure: port === 465, requireTLS: true,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
    disableFileAccess: true, disableUrlAccess: true,
  });
}

const purposes = {
  signup: 'для регистрации', verify: 'для подтверждения почты',
  reset: 'для восстановления пароля', admin: 'для входа в панель администратора',
};

export async function sendCode(email, purpose, code) {
  const subject = 'Ракурс · Код ' + purposes[purpose];
  const text = [
    'Ваш код ' + purposes[purpose] + ' в «Ракурсе»', '', code, '',
    'Введите код в том окне, в котором его запросили. Код действует 10 минут.',
    'Никому не сообщайте его. Если вы не запрашивали код, проигнорируйте письмо.',
  ].join('\n');
  await transport.sendMail({
    from: { name: 'Ракурс', address: env.SMTP_FROM }, to: { address: email }, subject, text,
  });
}

if (process.argv[2] === '--check-mail') {
  if (!transport) {
    console.error('Укажите параметры SMTP в окружении. См. README.md.');
    process.exitCode = 1;
  } else {
    try {
      await transport.verify();
      console.log('Подключение к SMTP и авторизация прошли успешно. Письмо не отправлялось.');
    } catch {
      console.error('Нет подключения к SMTP. Проверьте адрес, порт, TLS, логин и пароль приложения.');
      process.exitCode = 1;
    } finally { transport.close(); }
  }
}
