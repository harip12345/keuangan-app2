const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const source=readFileSync('app.html','utf8');
const start=source.indexOf('async function deleteTrxSelection(');
const end=source.indexOf('function deleteSelectedTrx(',start);
function setup(count,{failAt=0,loanId=null}={}) {
 const store=new Map(Array.from({length:count},(_,i)=>['t'+i,{type:i===loanId?'loan':'expense',amount:100}]));
 const paths=[];let commits=0;
 const context={currentProfileId:'B',DB_COLLECTION:'keuangan_v2',
  db:{collection(name){paths.push(name);return {doc(profile){paths.push(profile);return {collection(name){paths.push(name);return {doc(id){return {id}}}}}}}},
   async runTransaction(callback){const writes=[];const result=await callback({
    async get(ref){return {exists:store.has(ref.id),data:()=>store.get(ref.id)}},delete(ref){writes.push(ref.id)}
   });if(++commits===failAt)throw new Error('Network error');writes.forEach(id=>store.delete(id));return result;}
  }
 };
 runInNewContext(source.slice(start,end),context);
 return {store,paths,context,get commits(){return commits;}};
}
test('hanya transaksi terpilih di profil aktif dihapus',async()=>{
 const app=setup(3);
 const result=await app.context.deleteTrxSelection(['t0','t2'],'B');
 assert.equal(result.error,null);assert.deepEqual([...result.deleted],['t0','t2']);
 assert.equal(app.store.has('t1'),true);assert.deepEqual(app.paths,['keuangan_v2','B','transactions']);
});
test('hapus lebih dari 500 transaksi menggunakan bagian terbatas',async()=>{
 const app=setup(550);
 const result=await app.context.deleteTrxSelection([...app.store.keys()],'B');
 assert.equal(result.deleted.length,550);assert.equal(app.store.size,0);assert.equal(app.commits,3);
});
test('kegagalan bagian berikutnya melaporkan hasil nyata dan mempertahankan sisanya',async()=>{
 const app=setup(450,{failAt:2});
 const result=await app.context.deleteTrxSelection([...app.store.keys()],'B');
 assert.equal(result.deleted.length,200);assert.match(result.error.message,/Network/);assert.equal(app.store.size,250);
});
test('pinjaman tidak terhapus meskipun ID-nya masuk pilihan',async()=>{
 const app=setup(3,{loanId:1});
 const result=await app.context.deleteTrxSelection(['t0','t1'],'B');
 assert.match(result.error.message,/Utang Piutang/);assert.equal(app.store.size,3);assert.equal(result.deleted.length,0);
});
test('ganti profil menghentikan penghapusan',async()=>{
 const app=setup(2);app.context.currentProfileId='A';
 const result=await app.context.deleteTrxSelection(['t0'],'B');
 assert.match(result.error.message,/Akun berubah/);assert.equal(app.store.size,2);assert.equal(app.commits,0);
});
test('transaksi yang sudah dihapus perangkat lain tidak menyebabkan hitungan palsu',async()=>{
 const app=setup(1);
 const result=await app.context.deleteTrxSelection(['t0','missing'],'B');
 assert.equal(result.error,null);assert.deepEqual([...result.deleted],['t0']);
});
