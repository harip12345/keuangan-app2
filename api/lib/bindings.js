import { getDb, BOT_COLLECTION } from './firebaseAdmin.js';

const BINDINGS_DOC = 'bot_bindings';
const PENDING_COLLECTION = 'pending_codes';
const CODE_TTL_MS = 10 * 60 * 1000;

export async function getBindings() {
  const doc = await getDb().collection(BOT_COLLECTION).doc(BINDINGS_DOC).get();
  return doc.exists ? (doc.data().list || []) : [];
}

export async function getBindingByChat(chatId) {
  const list = await getBindings();
  return list.find((b) => String(b.chatId) === String(chatId)) || null;
}

export async function getBindingByProfile(profileId) {
  const list = await getBindings();
  return list.find((b) => b.profileId === profileId) || null;
}

export async function setBinding(profileId, chatId, name) {
  const db = getDb();
  const ref = db.collection(BOT_COLLECTION).doc(BINDINGS_DOC);
  return db.runTransaction(async tx => {
    const snapshot = await tx.get(ref);
    const list = snapshot.exists ? (snapshot.data().list || []) : [];
    const binding = { profileId, chatId: String(chatId), name, platform: 'telegram', boundAt: Date.now() };
    const next = list.filter(b => b.profileId !== profileId && String(b.chatId) !== String(chatId));
    tx.set(ref, {list:[...next,binding]}, {merge:true});
    return binding;
  });
}

// Consume the single-use code and replace both sides of the link together.
// A valid code proves access to the destination app account; this private chat
// proves access to Telegram. The former app account is not needed to switch.
export async function redeemPendingBinding(code, chatId, fallbackName = 'User') {
  if(!/^\d{6}$/.test(String(code || ''))) return {status:'missing'};
  const db = getDb();
  const pendingRef = db.collection(PENDING_COLLECTION).doc(String(code));
  const bindingsRef = db.collection(BOT_COLLECTION).doc(BINDINGS_DOC);
  return db.runTransaction(async tx => {
    const pendingSnapshot = await tx.get(pendingRef);
    if(!pendingSnapshot.exists) return {status:'missing'};
    const pending = pendingSnapshot.data();
    if(!Number.isFinite(pending.expiresAt) || Date.now() >= pending.expiresAt) {
      tx.delete(pendingRef);
      return {status:'expired'};
    }
    if(typeof pending.profileId !== 'string' || !pending.profileId) return {status:'missing'};
    const snapshot = await tx.get(bindingsRef);
    const list = snapshot.exists ? (snapshot.data().list || []) : [];
    const previous = list.find(b => String(b.chatId) === String(chatId));
    const binding = {profileId:pending.profileId,chatId:String(chatId),name:pending.name || fallbackName,platform:'telegram',boundAt:Date.now()};
    const next = list.filter(b => b.profileId !== binding.profileId && String(b.chatId) !== binding.chatId);
    tx.set(bindingsRef,{list:[...next,binding]},{merge:true});
    tx.delete(pendingRef);
    return {status:'linked',binding,switched:!!previous && previous.profileId !== binding.profileId};
  });
}

export async function removeBinding(chatId) {
  const db = getDb();
  const ref = db.collection(BOT_COLLECTION).doc(BINDINGS_DOC);
  return db.runTransaction(async tx => {
    const snapshot = await tx.get(ref);
    const list = snapshot.exists ? (snapshot.data().list || []) : [];
    const next = list.filter(b => String(b.chatId) !== String(chatId));
    if(next.length === list.length) return false;
    tx.set(ref,{list:next},{merge:true});
    return true;
  });
}

export async function removeBindingByProfile(profileId) {
  const db = getDb();
  const ref = db.collection(BOT_COLLECTION).doc(BINDINGS_DOC);
  return db.runTransaction(async tx => {
    const snapshot = await tx.get(ref);
    const list = snapshot.exists ? (snapshot.data().list || []) : [];
    const next = list.filter(b => b.profileId !== profileId);
    if(next.length === list.length) return false;
    tx.set(ref,{list:next},{merge:true});
    return true;
  });
}

export async function createPending(profileId, name) {
  const db = getDb();
  const col = db.collection(PENDING_COLLECTION);
  let code = '';
  for (let i = 0; i < 10; i++) {
    code = String(Math.floor(100000 + Math.random() * 900000));
    const existing = await col.doc(code).get();
    if (!existing.exists) break;
  }
  const expiresAt = Date.now() + CODE_TTL_MS;
  await col.doc(code).set({ profileId, name, expiresAt });
  return { code, expiresAt };
}

export async function getPending(code) {
  if (!code) return null;
  const doc = await getDb().collection(PENDING_COLLECTION).doc(String(code)).get();
  return doc.exists ? doc.data() : null;
}

export async function deletePending(code) {
  if (!code) return;
  await getDb().collection(PENDING_COLLECTION).doc(String(code)).delete().catch(() => {});
}
