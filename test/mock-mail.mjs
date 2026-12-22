// Loaded only by the isolated test server. No external delivery.
import nodemailer from 'nodemailer';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

nodemailer.createTransport = () => ({
  async sendMail(mail) {
    if (mail.to.address === 'delivery-failed@example.test') throw new Error('test SMTP failure');
    appendFileSync(join(process.env.KADR_DATA_DIR, 'test-mail.jsonl'), JSON.stringify(mail) + '\n', { mode: 0o600 });
  },
});
