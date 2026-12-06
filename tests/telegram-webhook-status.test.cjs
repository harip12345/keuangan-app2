const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
let sequence=0;
async function withApi(responder,callback) {
 const oldFetch=global.fetch;
 const env={...process.env};
 process.env.TELEGRAM_BOT_TOKEN='test-token';process.env.TELEGRAM_WEBHOOK_SECRET='test-secret';
 delete process.env.TELEGRAM_WEBHOOK_URL;
 const calls=[];
 global.fetch=async(url,options)=>{
  const method=url.split('/').at(-1);calls.push({method,body:JSON.parse(options.body)});
  return responder(method,calls);
 };
 try {await callback(await import('../api/lib/_telegramWebhook.js?test='+ ++sequence),calls);}
 finally {global.fetch=oldFetch;for(const key of ['TELEGRAM_BOT_TOKEN','TELEGRAM_WEBHOOK_SECRET','TELEGRAM_WEBHOOK_URL']) {if(env[key]===undefined)delete process.env[key];else process.env[key]=env[key];}}
}
const ok=result=>({ok:true,status:200,json:async()=>({ok:true,result})});
const url='https://myfinanceapp.my.id/api/telegram-webhook';
test('opening settings repeatedly only reads once and never calls setWebhook',async()=>{
 await withApi(()=>ok({url,pending_update_count:0}),async(api,calls)=>{
  const results=await Promise.all(Array.from({length:10},()=>api.getWebhookStatus()));
  await api.getWebhookStatus();await api.ensureWebhook();
  assert.equal(results.every(r=>r.ready),true);
  assert.deepEqual(calls.map(c=>c.method),['getWebhookInfo']);
 });
});
test('status reports missing webhook without attempting registration',async()=>{
 await withApi(()=>ok({url:''}),async(api,calls)=>{
  assert.equal((await api.getWebhookStatus()).ready,false);
  assert.deepEqual(calls.map(c=>c.method),['getWebhookInfo']);
 });
});
test('concurrent link requests repair missing webhook once',async()=>{
 let registered=false;
 await withApi(method=>{
  if(method==='setWebhook'){registered=true;return ok(true);}
  return ok({url:registered?url:''});
 },async(api,calls)=>{
  const results=await Promise.all(Array.from({length:10},()=>api.ensureWebhook()));
  assert.equal(results.every(r=>r.ready),true);
  assert.deepEqual(calls.map(c=>c.method),['getWebhookInfo','setWebhook','getWebhookInfo']);
  assert.equal(calls[1].body.secret_token,'test-secret');
 });
});
test('rate limit during repair respects retry_after without repeated setWebhook calls',async()=>{
 await withApi(method=>method==='getWebhookInfo'?ok({url:''}):({ok:false,status:429,json:async()=>({ok:false,error_code:429,description:'Too Many Requests',parameters:{retry_after:30}})}),async(api,calls)=>{
  for(let i=0;i<3;i++)await assert.rejects(api.ensureWebhook(),e=>e.status===429&&e.retryAfter===30);
  assert.equal(calls.filter(c=>c.method==='setWebhook').length,1);
 });
});
test('status rate limit returns a temporary status rather than losing account binding',async()=>{
 await withApi(()=>({ok:false,status:429,json:async()=>({ok:false,error_code:429,parameters:{retry_after:20}})}),async(api,calls)=>{
  const status=await api.getWebhookStatus();
  assert.equal(status.checked,false);assert.equal(status.retryAfter,20);
  assert.match(status.lastError,/20 detik/);
  await api.getWebhookStatus();assert.equal(calls.length,1);
 });
});
test('gen-link status keeps the linked account when Telegram cannot be checked',async()=>{
 const source=readFileSync('api/gen-link.js','utf8');
 const fn=source.slice(source.indexOf('export default async function handler')).replace('export default ','');
 let response;
 const res={setHeader(){},status(){return this;},json(data){response=data;return this;}};
 const context={process:{env:{TELEGRAM_BOT_TOKEN:'test-token'}},console,
  getDb:()=>({}),getAuth:()=>({verifyIdToken:async()=>({uid:'B'})}),
  getBindingByProfile:async()=>({name:'Account B'}),getWebhookStatus:async()=>({checked:false,ready:false,retryAfter:1}),
  tgGetMe:async()=>({username:'test_bot'}),
 };
 runInNewContext(fn,context);
 await context.handler({method:'POST',body:{action:'status',profileId:'B',idToken:'token'}},res);
 assert.equal(response.bound,true);assert.equal(response.name,'Account B');assert.equal(response.webhook.checked,false);
});
