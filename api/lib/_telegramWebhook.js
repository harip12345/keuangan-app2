import { createHash } from 'node:crypto';

const DEFAULT_WEBHOOK_URL = 'https://myfinanceapp.my.id/api/telegram-webhook';

export function webhookUrl() {
  const url = process.env.TELEGRAM_WEBHOOK_URL || DEFAULT_WEBHOOK_URL;
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.pathname !== '/api/telegram-webhook' || parsed.search || parsed.hash) {
    throw new Error('TELEGRAM_WEBHOOK_URL harus HTTPS dan berakhir /api/telegram-webhook');
  }
  return parsed.href;
}

export function webhookSecret() {
  if (process.env.TELEGRAM_WEBHOOK_SECRET) return process.env.TELEGRAM_WEBHOOK_SECRET;
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN belum di-set di Vercel');
  return createHash('sha256').update(`myfinanceapp:telegram-webhook:${token}`).digest('hex');
}

export async function telegramApi(method, body) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN belum di-set di Vercel');
  const resp = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {})
  });
  const data = await resp.json();
  if (!resp.ok || !data.ok) {
    const error = new Error(`Telegram ${method}: ${data.description || resp.status}`);
    error.status = data.error_code || resp.status;
    error.retryAfter = Number(data.parameters?.retry_after) || 0;
    throw error;
  }
  return data.result;
}

let state = null;
function webhookState() {
  const key = createHash('sha256').update(`${process.env.TELEGRAM_BOT_TOKEN}:${webhookUrl()}:${webhookSecret()}`).digest('hex');
  if(state?.key !== key) state = {key,info:null,expires:0,reading:null,repairing:null,retryAt:0};
  return state;
}
function checkCooldown(current) {
  if(current.retryAt <= Date.now()) return;
  const error = new Error('Telegram sedang membatasi permintaan.');
  error.status = 429;
  error.retryAfter = Math.ceil((current.retryAt-Date.now())/1000);
  throw error;
}
function rememberLimit(current,error) {
  if(error.status === 429) current.retryAt = Date.now() + Math.max(1,error.retryAfter)*1000;
}
async function readInfo(current,force=false) {
  if(!force && current.info && current.expires>Date.now()) return current.info;
  if(current.reading) return current.reading;
  checkCooldown(current);
  current.reading = (async()=>{
    try {
      const info = await telegramApi('getWebhookInfo');
      current.info=info; current.expires=Date.now()+30000;
      return info;
    } catch(error) {rememberLimit(current,error);throw error;}
    finally {current.reading=null;}
  })();
  return current.reading;
}
function describe(info,repaired=false) {
  return {ready:info.url===webhookUrl(),checked:true,pendingUpdates:info.pending_update_count||0,lastError:info.last_error_message||null,repaired};
}

// Opening settings only reads status; it must never re-register the webhook.
export async function getWebhookStatus() {
  try { return describe(await readInfo(webhookState())); }
  catch(error) {
    return {ready:false,checked:false,lastError:error.status===429
      ? `Telegram membatasi permintaan sementara. Coba lagi dalam ${Math.max(1,error.retryAfter)} detik.`
      : 'Status webhook belum dapat diperiksa. Coba lagi sebentar.',retryAfter:error.retryAfter||0};
  }
}

export async function ensureWebhook() {
  const current=webhookState();
  if(current.repairing) return current.repairing;
  current.repairing=(async()=>{
    const previous=await readInfo(current);
    if(previous.url===webhookUrl()) return describe(previous);
    checkCooldown(current);
    try {
      await telegramApi('setWebhook',{url:webhookUrl(),secret_token:webhookSecret(),allowed_updates:['message']});
      const info=await readInfo(current,true);
      if(info.url!==webhookUrl()) throw new Error('Webhook Telegram belum mengarah ke domain aplikasi');
      return describe(info,true);
    } catch(error) {rememberLimit(current,error);throw error;}
  })();
  try {return await current.repairing;} finally {current.repairing=null;}
}
