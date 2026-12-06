const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

function setup({expired=false,failCommit=false}={}) {
 const original=[{profileId:'A',chatId:'1',name:'A'},{profileId:'B',chatId:'2',name:'B'},{profileId:'C',chatId:'3',name:'C'}];
 const store=new Map([
  ['keuangan_v2/bot_bindings',{list:original}],
  ['pending_codes/123456',{profileId:'B',name:'Gmail B',expiresAt:Date.now()+(expired?-1000:60000)}],
 ]);
 let queue=Promise.resolve();
 const db={
  collection(col){return {doc(id){return {path:col+'/'+id,async get(){return {exists:store.has(this.path),data:()=>store.get(this.path)}}};}};},
  runTransaction(callback){
   const operation=queue.then(async()=>{
    const writes=[];
    const result=await callback({
     async get(ref){assert.equal(writes.length,0,'all reads precede writes');return {exists:store.has(ref.path),data:()=>structuredClone(store.get(ref.path))};},
     set(ref,data){writes.push(()=>store.set(ref.path,structuredClone(data)));},
     delete(ref){writes.push(()=>store.delete(ref.path));},
    });
    if(failCommit)throw new Error('Commit failed');
    writes.forEach(write=>write());return result;
   });
   queue=operation.catch(()=>{});return operation;
  }
 };
 const context={getDb:()=>db,BOT_COLLECTION:'keuangan_v2',Date};
 const source=readFileSync('api/lib/bindings.js','utf8').replace(/^import .*;\r?\n/m,'').replace(/export /g,'');
 runInNewContext(source,context);
 return {context,store,list:()=>store.get('keuangan_v2/bot_bindings').list};
}

test('kode akun B memindahkan Telegram 1 dari A tanpa perlu login atau unlink A',async()=>{
 const app=setup();
 const result=await app.context.redeemPendingBinding('123456',1);
 assert.equal(result.status,'linked');assert.equal(result.switched,true);
 assert.equal(result.binding.name,'Gmail B');
 assert.equal(app.list().some(b=>b.profileId==='A'),false);
 assert.equal(app.list().some(b=>b.chatId==='2'),false);
 assert.deepEqual(app.list().map(b=>[b.profileId,b.chatId]),[['C','3'],['B','1']]);
 assert.equal(app.store.has('pending_codes/123456'),false);
 assert.equal((await app.context.getBindingByChat(1)).profileId,'B');
 assert.equal(await app.context.getBindingByProfile('A'),null);
 assert.equal((await app.context.getBindingByProfile('B')).chatId,'1');
 assert.equal(await app.context.removeBindingByProfile('A'),false,'old profile cannot unlink new profile');
 assert.equal((await app.context.getBindingByChat(1)).profileId,'B');
});

test('kode hanya dapat dipakai sekali meskipun dua chat mencoba bersamaan',async()=>{
 const app=setup();
 const results=await Promise.all([app.context.redeemPendingBinding('123456',1),app.context.redeemPendingBinding('123456',4)]);
 assert.equal(results.filter(r=>r.status==='linked').length,1);
 assert.equal(results.filter(r=>r.status==='missing').length,1);
 assert.equal(app.list().filter(b=>b.profileId==='B').length,1);
});

test('kode kedaluwarsa atau salah tidak mengganti akun yang sudah terhubung',async()=>{
 const app=setup({expired:true});
 assert.equal((await app.context.redeemPendingBinding('123456',1)).status,'expired');
 for(const code of ['000000','123','abc','123456']) assert.equal((await app.context.redeemPendingBinding(code,1)).status,'missing');
 assert.equal((await app.context.getBindingByChat(1)).profileId,'A');
 assert.equal(app.list().length,3);
});

test('gagal commit mempertahankan tautan lama dan kode agar dapat dicoba lagi',async()=>{
 const app=setup({failCommit:true});
 await assert.rejects(app.context.redeemPendingBinding('123456',1),/Commit failed/);
 assert.equal(app.store.has('pending_codes/123456'),true);
 assert.equal((await app.context.getBindingByChat(1)).profileId,'A');
});

test('penautan ulang ke akun yang sama tidak membuat duplikat',async()=>{
 const app=setup();
 const result=await app.context.redeemPendingBinding('123456',2);
 assert.equal(result.switched,false);
 assert.equal(app.list().filter(b=>b.profileId==='B').length,1);
 assert.equal(app.list().filter(b=>b.chatId==='2').length,1);
});

test('dua perubahan tautan berbeda tidak menghilangkan tautan satu sama lain',async()=>{
 const app=setup();
 await Promise.all([app.context.setBinding('D',4,'D'),app.context.removeBindingByProfile('A')]);
 assert.deepEqual(app.list().map(b=>b.profileId),['B','C','D']);
});
