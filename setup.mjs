import { createHmac } from 'node:crypto';

const { BOT_TOKEN: t } = process.env;
const fileBase = 'https://api.telegram.org/file/bot' + t + '/';
const secret = t && createHmac('sha256', t).update('telegram-webhook').digest('hex');

async function tg(method, data) {
  const r = await fetch('https://api.telegram.org/bot' + t + '/' + method, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const j = await r.json();
  if (!j.ok) throw new Error(j.description);
  return j.result;
}


if (!t) throw new Error('Задай BOT_TOKEN');
const url = new URL(process.argv[2]);
if (url.protocol !== 'https:') throw new Error('Нужен HTTPS');
try {
  await tg('setWebhook', { url: url.origin + '/api/bot', secret_token: secret,
    allowed_updates: ['message'], max_connections: 1 });
  console.log('Webhook установлен');
} catch {
  console.error('Ошибка регистрации webhook');
  process.exitCode = 1;
}
