/* DaftarKar v15 — cloud sync adapter (Supabase)
   Local-first: the existing app remains usable offline. Cloud sync starts after sign-in.
*/
(function () {
  'use strict';
  const CONFIG_SCRIPT = './sync-config.js';
  const STATE_TABLE = 'daftarkar_user_state';
  const SYNCABLE_KEYS = [
    'qarz2', 'anbar-items-v1', 'inv-list', 'inv-draft', 'inv-seller',
    'inv-print', 'cust-notes', 'ui-prefs', 'mainTab', 'incomeCalcState_v1'
  ];
  const LOCAL_META = 'daftarkar-cloud-sync-meta-v1';
  let supabase = null, user = null, applyingCloud = false;
  let timer = null, poller = null, lastCloudAt = '', started = false;

  const $ = (tag, attrs = {}, children = []) => {
    const el = document.createElement(tag);
    Object.entries(attrs).forEach(([k, v]) => k === 'class' ? el.className = v : k === 'text' ? el.textContent = v : el.setAttribute(k, v));
    children.forEach(c => el.append(c));
    return el;
  };
  const meta = () => { try { return JSON.parse(localStorage.getItem(LOCAL_META) || '{}'); } catch { return {}; } };
  const setMeta = v => { try { localStorage.setItem(LOCAL_META, JSON.stringify(v)); } catch {} };
  const configReady = () => {
    const c = window.DAFTARKAR_SYNC_CONFIG || {};
    return /^https:\/\//.test(c.supabaseUrl || '') && !!c.supabaseAnonKey && !String(c.supabaseUrl).includes('YOUR_') && !String(c.supabaseAnonKey).includes('YOUR_');
  };

  function addStyles() {
    const style = $('style', {text: `
      #dkSyncBar{position:sticky;top:0;z-index:9998;background:#102f35;color:#fff;padding:9px 12px;display:flex;align-items:center;justify-content:space-between;gap:8px;font:13px system-ui;box-shadow:0 2px 8px #0002}
      #dkSyncBar .dk-left{display:flex;align-items:center;gap:8px;min-width:0}#dkSyncBar .dk-status{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      #dkSyncBar button{border:1px solid #ffffff66;background:#fff;color:#123b3b;border-radius:8px;padding:7px 12px;font-weight:700;cursor:pointer}
      #dkSyncShade{position:fixed;inset:0;background:#071b20bb;z-index:10000;display:grid;place-items:center;padding:16px;font-family:system-ui}
      #dkSyncPanel{background:#fff;color:#17272a;width:min(420px,100%);border-radius:18px;padding:22px;box-shadow:0 18px 70px #0005;direction:rtl}
      #dkSyncPanel h2{margin:0 0 8px;font-size:20px}#dkSyncPanel p{line-height:1.8;color:#526267;font-size:13px}
      #dkSyncPanel label{display:block;font-size:13px;margin:12px 0 5px}#dkSyncPanel input{box-sizing:border-box;width:100%;padding:12px;border:1px solid #cbd5d7;border-radius:9px;font:15px system-ui}
      #dkSyncPanel .dk-actions{display:flex;gap:8px;margin-top:16px;flex-wrap:wrap}#dkSyncPanel button{border:0;border-radius:9px;padding:11px 14px;background:#0f766e;color:#fff;font-weight:700;cursor:pointer}#dkSyncPanel button.secondary{background:#e8eeee;color:#203638}
      #dkSyncPanel button:disabled{opacity:.55;cursor:wait}#dkSyncMsg{font-size:12px;color:#a33;min-height:18px;margin-top:8px}
      @media(max-width:520px){#dkSyncBar{font-size:12px;padding:8px}#dkSyncBar button{padding:7px 9px}}
    `});
    document.head.append(style);
  }
  function showStatus(text, action = 'ورود / همگام‌سازی') {
    let bar = document.getElementById('dkSyncBar');
    if (!bar) {
      bar = $('div', {id:'dkSyncBar'});
      const left = $('div', {class:'dk-left'}, [$('span', {text:'☁'}), $('span', {class:'dk-status', id:'dkSyncStatus', text})]);
      const btn = $('button', {type:'button', id:'dkSyncAction', text:action});
      btn.addEventListener('click', () => user ? syncNow(true) : openAuth());
      bar.append(left, btn);
      document.body.prepend(bar);
    } else {
      const status = document.getElementById('dkSyncStatus'); if (status) status.textContent = text;
      const btn = document.getElementById('dkSyncAction'); if (btn) btn.textContent = action;
    }
  }
  function openAuth() {
    if (!configReady()) {
      showStatus('تنظیمات اتصال ابری کامل نشده؛ برنامه در حالت محلی فعال است.', 'راهنمای اتصال');
      alert('برای فعال شدن همگام‌سازی باید آدرس پروژه و کلید عمومی Supabase در فایل sync-config.js تنظیم شود. راهنما در فایل README_FA.md قرار دارد.');
      return;
    }
    if (document.getElementById('dkSyncShade')) return;
    const shade = $('div', {id:'dkSyncShade'}), panel = $('div', {id:'dkSyncPanel'});
    const title = $('h2', {text:'ورود به دفترکار ابری'});
    const intro = $('p', {text:'با یک حساب مشترک در ویندوز، آیفون و اندروید وارد شوید. اطلاعات روی همین دستگاه در دسترس می‌ماند و پس از اتصال اینترنت همگام می‌شود.'});
    const emailLabel = $('label', {text:'ایمیل'}), email = $('input', {type:'email',placeholder:'name@example.com',autocomplete:'email'});
    const passLabel = $('label', {text:'رمز عبور'}), pass = $('input', {type:'password',placeholder:'حداقل ۶ نویسه',autocomplete:'current-password'});
    const msg = $('div', {id:'dkSyncMsg'});
    const actions = $('div', {class:'dk-actions'});
    const login = $('button', {type:'button',text:'ورود'}), signup = $('button', {type:'button',class:'secondary',text:'ساخت حساب'}), cancel = $('button', {type:'button',class:'secondary',text:'بستن'});
    const run = async mode => {
      msg.textContent = ''; login.disabled = signup.disabled = true;
      try {
        let result;
        if (mode === 'signup') result = await supabase.auth.signUp({email:email.value.trim(),password:pass.value});
        else result = await supabase.auth.signInWithPassword({email:email.value.trim(),password:pass.value});
        if (result.error) throw result.error;
        if (mode === 'signup' && !result.data.session) {
          msg.style.color = '#16734c'; msg.textContent = 'حساب ساخته شد. ایمیل تأیید را بررسی کنید، سپس وارد شوید.';
          return;
        }
        shade.remove();
      } catch (e) { msg.textContent = e.message || 'ورود انجام نشد.'; }
      finally { login.disabled = signup.disabled = false; }
    };
    login.addEventListener('click', () => run('login')); signup.addEventListener('click', () => run('signup'));
    cancel.addEventListener('click', () => shade.remove());
    actions.append(login, signup, cancel); panel.append(title,intro,emailLabel,email,passLabel,pass,actions,msg); shade.append(panel); document.body.append(shade); email.focus();
  }

  function idbOpen(name, version) {
    return new Promise((resolve, reject) => { const r = indexedDB.open(name, version); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  }
  async function readStore(db, store) {
    if (!db.objectStoreNames.contains(store)) return [];
    return new Promise((resolve, reject) => { const r = db.transaction(store, 'readonly').objectStore(store).getAll(); r.onsuccess = () => resolve(r.result || []); r.onerror = () => reject(r.error); });
  }
  async function readMetaStore(db) {
    if (!db.objectStoreNames.contains('meta')) return [];
    return new Promise((resolve, reject) => {
      const tx = db.transaction('meta','readonly'), store = tx.objectStore('meta');
      if (!store.getAllKeys) { resolve([]); return; }
      const kr = store.getAllKeys(), vr = store.getAll();
      tx.oncomplete = () => resolve((kr.result || []).map((k,i)=>[k,vr.result[i]])); tx.onerror = () => reject(tx.error);
    });
  }
  async function snapshot() {
    const ls = {};
    SYNCABLE_KEYS.forEach(k => { const v = localStorage.getItem(k); if (v !== null) ls[k] = v; });
    let mohr = {orders:[], meta:[]};
    try { const db = await idbOpen('mohrsazi',2); mohr.orders = await readStore(db,'o'); mohr.meta = await readMetaStore(db); db.close(); } catch(e) { /* DB not created yet */ }
    return {schema:1, localStorage:ls, mohr};
  }
  async function writeStore(db, storeName, rows, keyPath) {
    if (!db.objectStoreNames.contains(storeName)) return;
    await new Promise((resolve,reject)=>{
      const tx=db.transaction(storeName,'readwrite'), store=tx.objectStore(storeName); store.clear();
      (rows||[]).forEach(row=>store.put(row)); tx.oncomplete=resolve; tx.onerror=tx.onabort=()=>reject(tx.error);
    });
  }
  async function applySnapshot(data) {
    if (!data || data.schema !== 1) throw new Error('ساختار اطلاعات ابری معتبر نیست.');
    applyingCloud = true;
    try {
      SYNCABLE_KEYS.forEach(k => localStorage.removeItem(k));
      Object.entries(data.localStorage || {}).forEach(([k,v])=>{ if (SYNCABLE_KEYS.includes(k) && typeof v === 'string') localStorage.setItem(k,v); });
      try {
        const db=await idbOpen('mohrsazi',2);
        await writeStore(db,'o',data.mohr?.orders || []);
        if (db.objectStoreNames.contains('meta')) {
          await new Promise((resolve,reject)=>{const tx=db.transaction('meta','readwrite'),st=tx.objectStore('meta');st.clear();(data.mohr?.meta||[]).forEach(([k,v])=>st.put(v,k));tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error);});
        }
        db.close();
      } catch(e) { console.warn('IndexedDB restore skipped',e); }
    } finally { applyingCloud = false; }
    location.reload();
  }
  async function fetchCloud() {
    const {data,error}=await supabase.from(STATE_TABLE).select('state,updated_at').eq('user_id',user.id).maybeSingle();
    if (error) throw error; return data;
  }
  async function pushCloud() {
    if (!user || !navigator.onLine || applyingCloud) return;
    const state=await snapshot(), stamp=new Date().toISOString();
    const {error}=await supabase.from(STATE_TABLE).upsert({user_id:user.id,state,updated_at:stamp},{onConflict:'user_id'});
    if(error) throw error;
    lastCloudAt=stamp; setMeta({lastCloudAt:stamp,pending:false});
    showStatus('همگام‌سازی انجام شد · '+new Date(stamp).toLocaleTimeString('fa-IR'), 'همگام‌سازی اکنون');
  }
  async function syncNow(manual=false) {
    if (!user) { openAuth(); return; }
    if (!navigator.onLine) { showStatus('آفلاین هستید؛ تغییرات روی دستگاه ذخیره می‌شود.','همگام‌سازی اکنون'); return; }
    try { showStatus('در حال همگام‌سازی…','در حال انجام'); await pushCloud(); }
    catch(e) { showStatus('همگام‌سازی ناموفق؛ اطلاعات محلی محفوظ است.','تلاش دوباره'); if(manual) alert('همگام‌سازی انجام نشد: '+(e.message||e)); }
  }
  function schedulePush() {
    if (applyingCloud || !user) return;
    setMeta({...meta(),pending:true});
    clearTimeout(timer); timer=setTimeout(()=>syncNow(false),1800);
  }
  async function onAuthenticated(nextUser) {
    user=nextUser;
    showStatus('در حال بررسی اطلاعات حساب…','همگام‌سازی');
    try {
      const cloud=await fetchCloud();
      if (cloud?.state) {
        lastCloudAt=cloud.updated_at || '';
        const localState=await snapshot();
        if (JSON.stringify(localState) !== JSON.stringify(cloud.state)) { await applySnapshot(cloud.state); return; }
      }
      // اولین ورود این حساب: داده‌های همین دستگاه مبنای اولیه می‌شود.
      await pushCloud();
    } catch(e) {
      showStatus('اتصال ابری برقرار نشد؛ اطلاعات محلی محفوظ است.','تلاش دوباره');
      console.error('Initial cloud sync failed',e);
    }
    showStatus('حساب متصل است؛ همگام‌سازی فعال','همگام‌سازی اکنون');
    if (!poller) poller=setInterval(checkRemote,12000);
  }
  async function checkRemote() {
    if (!user || !navigator.onLine || document.hidden) return;
    try {
      const cloud=await fetchCloud(); if(!cloud?.state || !cloud.updated_at) return;
      if (cloud.updated_at > lastCloudAt && !meta().pending) {
        lastCloudAt=cloud.updated_at; await applySnapshot(cloud.state);
      }
    } catch(e) { console.warn('Cloud polling failed',e); }
  }
  function hookLocalStorage() {
    const originalSet=Storage.prototype.setItem, originalRemove=Storage.prototype.removeItem, originalClear=Storage.prototype.clear;
    Storage.prototype.setItem=function(k,v){ originalSet.call(this,k,v); if(this===localStorage && SYNCABLE_KEYS.includes(String(k))) schedulePush(); };
    Storage.prototype.removeItem=function(k){ originalRemove.call(this,k); if(this===localStorage && SYNCABLE_KEYS.includes(String(k))) schedulePush(); };
    Storage.prototype.clear=function(){ originalClear.call(this); schedulePush(); };
    // IndexedDB writes used by the stamp-order module are included in the same cloud snapshot.
    const originalTx=IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction=function(){ const tx=originalTx.apply(this,arguments); try { if(this.name==='mohrsazi' && (arguments[1]==='readwrite' || arguments[1]==='versionchange') && arguments[0] && (Array.isArray(arguments[0]) ? arguments[0] : [arguments[0]]).some(n=>n==='o'||n==='meta')) tx.addEventListener('complete',schedulePush,{once:true}); } catch(e){} return tx; };
  }
  function init() {
    if (started) return; started=true; addStyles();
    if (!configReady()) { showStatus('نسخه وب آماده است؛ برای فعال‌سازی فضای ابری تنظیمات لازم است.','تنظیم اتصال'); return; }
    const script=document.createElement('script'); script.src='https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
    script.onload=async()=>{
      try {
        const c=window.DAFTARKAR_SYNC_CONFIG; supabase=window.supabase.createClient(c.supabaseUrl,c.supabaseAnonKey,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}});
        hookLocalStorage();
        const {data}=await supabase.auth.getSession();
        if(data.session) await onAuthenticated(data.session.user); else showStatus('برنامه آماده است؛ برای همگام‌سازی وارد حساب شوید.','ورود به حساب');
        supabase.auth.onAuthStateChange((_event,session)=>{
          if(session?.user) setTimeout(()=>onAuthenticated(session.user),0);
          else { user=null; if(poller){clearInterval(poller);poller=null;} showStatus('از حساب خارج شده‌اید؛ برنامه محلی همچنان در دسترس است.','ورود به حساب'); }
        });
        window.addEventListener('online',()=>{if(user)syncNow(false);});
        window.addEventListener('offline',()=>{if(user)showStatus('آفلاین؛ تغییرات روی دستگاه ذخیره می‌شوند.','در انتظار اینترنت');});
      } catch(e) { showStatus('راه‌اندازی همگام‌سازی انجام نشد؛ حالت محلی فعال است.',''); console.error(e); }
    };
    script.onerror=()=>showStatus('کتابخانه اتصال ابری بارگیری نشد؛ حالت محلی فعال است.',''); document.head.append(script);
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',init,{once:true}); else init();
})();
