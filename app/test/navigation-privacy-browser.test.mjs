import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createRelease} from '../package-release.mjs';
import {openChromium,until} from './offline-chromium.mjs';
import {linkFixture,offlineProviders,renewFixture} from './offline-providers.mjs';
import {listen,stop} from './offline-site.mjs';
import {releaseServer,unpack} from './release-site.mjs';

const marker='Fictional Echo Observatory';
const idle='document.querySelector("[data-cloud-reason]")?.textContent === "Synced" && document.querySelector("[data-sync]:enabled")';
const confirm='dialog:modal .destructive';
const waitingStatus='document.querySelector("dialog:modal .clear-device-review [role=status]:not([hidden])")';

async function openDevice(t, observeRequest) {
  const {bytes}=await createRelease(new URL('../dist/',import.meta.url));
  const files=await unpack(bytes);
  files.set('outside.html',Buffer.from('<!doctype html><title>Another document</title>'));
  const server=releaseServer(files), origin='http://127.0.0.1:'+await listen(server);
  const profile=await mkdtemp(join(tmpdir(),'csvtv-erased-history-'));
  let browser, cloud=offlineProviders(origin);
  t.after(async()=>{
    try { await browser?.close(); }
    finally { await stop(server); await rm(profile,{recursive:true,force:true,maxRetries:6,retryDelay:150}); }
  });
  await cloud.settings({tmdb_key:'fictional-offline-key'});
  await cloud.upload('lists.csv','list,show_id,show\r\nA first list,45,The Listening House\r\n'+marker+',45,The Listening House\r\n');
  browser=await openChromium(profile,async(event,send)=>{
    await observeRequest?.(event.request);
    return cloud.respond(event,send);
  });
  async function openSettings() {
    await browser.navigate(origin+'/#/settings');
    await browser.waitFor(idle,'Settings finished its startup sync');
  }
  await linkFixture(browser,origin,'/');
  await openSettings();
  return {browser,origin,cloud,openSettings,async linkNewAccount() {
    cloud=offlineProviders(origin);
    await cloud.settings({tmdb_key:'fictional-offline-key'});
    await renewFixture(browser,'/',false,'fictional-new-owner');
    await browser.waitFor('!!document.querySelector(".app-frame") && document.querySelector("#app").dataset.page!=="dropbox-setup"');
  }};
}

for(const page of ['library','lists'])test('Clear this device retires the previous '+page+' entry after a new account is linked', {timeout:60000},async t=>{
  const {browser,origin,openSettings,linkNewAccount}=await openDevice(t);
  await browser.click('a[href="#/'+page+'"]');
  const search="document.querySelector('main input[type=search]')";
  if(page==='library') {
    await browser.waitFor(search);
    await browser.evaluate(`const input=${search}; input.value=${JSON.stringify(marker)};input.dispatchEvent(new Event('input',{bubbles:true}));`);
  } else await browser.click('[data-list-focus="chip/'+marker+'"]');
  await browser.waitFor('typeof history.state?.csvtvVisit==="string"');
  assert.ok(!JSON.stringify(await browser.evaluate('history.state')).includes(marker));
  await browser.click('a[href="#/settings"]');
  await browser.waitFor('document.querySelector("#screen h1")?.textContent==="Settings"');
  await browser.evaluate(`(async()=>{
    const {DeviceStore}=await import('/storage.js'), read=DeviceStore.prototype.navigationVisit;
    const gate=Promise.withResolvers();
    DeviceStore.prototype.navigationVisit=async function(...args){
      DeviceStore.prototype.navigationVisit=read;
      window.finishVisitRead=gate.resolve;
      await gate.promise;
      return read.apply(this,args);
    };
    history.back();
  })()`);
  await browser.waitFor('typeof window.finishVisitRead==="function"');
  const waiting=await browser.evaluate(`(async()=>{
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    return document.querySelector("#screen h1")?.textContent;
  })()`);
  assert.equal(waiting,page==='library'?'Library':'Lists','the destination paints before its private visit is available');
  await browser.click('a[href="#/settings"]');
  await browser.evaluate('window.finishVisitRead()');
  await browser.waitFor('document.querySelector("#screen h1")?.textContent==="Settings"');
  await browser.evaluate('history.back()');
  if(page==='library') await browser.waitFor(search+'?.value==='+JSON.stringify(marker));
  else await browser.waitFor('document.querySelector("#screen")?.textContent.includes('+JSON.stringify(marker)+')');
  const history=await browser.send('Page.getNavigationHistory');
  const entry=history.entries[history.currentIndex];
  await browser.evaluate('addEventListener("pageshow",e=>{window.returnedFromCache=e.persisted;})');
  await browser.navigate(origin+'/outside.html');
  await openSettings();
  await browser.click('[data-clear-device]:enabled');
  await browser.click(confirm+':enabled');
  await browser.waitFor('document.querySelector("#app").dataset.page==="dropbox-setup"');
  await linkNewAccount();
  await browser.send('Page.navigateToHistoryEntry',{entryId:entry.id});
  await browser.waitFor('location.hash==="#/'+page+'" && document.querySelector("#app")?.dataset.page==="'+page+'"');
  if(page==='library'){
    await browser.waitFor(search);
    assert.equal(await browser.evaluate(search+'.value'),'');
  }else await browser.waitFor('document.querySelector("main")?.textContent.includes("No custom lists yet")');
  assert.ok(!JSON.stringify(await browser.evaluate('history.state')).includes(marker));
  assert.ok(!(await browser.evaluate('document.querySelector("main").textContent')).includes(marker));
  t.diagnostic('Browser restored previous document from memory: '+Boolean(await browser.evaluate('window.returnedFromCache')));
});

test('A tab retired by a database upgrade replaces its previous Library search with the reload control', {timeout:60000},async t=>{
  const {browser}=await openDevice(t);
  await browser.click('a[href="#/library"]');
  const search="document.querySelector('main input[type=search]')";
  await browser.waitFor(search);
  await browser.evaluate(`const input=${search};input.value=${JSON.stringify(marker)};input.dispatchEvent(new Event('input',{bubbles:true}));`);
  await browser.waitFor('typeof history.state?.csvtvVisit==="string"');
  await browser.evaluate(`(async()=>{
    const names=await indexedDB.databases(), current=names.find(database=>database.name==='csvTV');
    await new Promise((resolve,reject)=>{
      const next=indexedDB.open(current.name,current.version+1);
      next.onsuccess=()=>{next.result.close();resolve();};
      next.onerror=()=>reject(next.error);
    });
  })()`);
  await browser.waitFor('document.querySelector(".tab-state button")?.textContent==="Reload"');
  assert.equal(await browser.evaluate(search+'?.value==='+JSON.stringify(marker)),false,
    'A tab that cannot observe a subsequent record erase must retire its private display');
  assert.equal(await browser.evaluate('document.activeElement===document.querySelector(".tab-state button")'),true);
});

async function holdSyncInReview(t, updateRemote) {
  const reply=Promise.withResolvers();
  t.after(reply.resolve);
  let pause=false, held=false, revocations=0;
  const {browser,cloud}=await openDevice(t,async request=>{
    const path=new URL(request.url).pathname;
    if(request.method!=='POST') return;
    if(path==='/2/auth/token/revoke') revocations++;
    if(pause && !held && path==='/2/files/list_folder') {
      held=true;
      await reply.promise;
    }
  });
  await browser.click('[data-clear-device]:enabled');
  await browser.waitFor('document.querySelector("'+confirm+':enabled")','initial review is ready');
  await browser.evaluate('window.originalReview=document.querySelector("dialog:modal")');
  await updateRemote?.(cloud);
  pause=true;
  await browser.offline(true);
  await browser.offline(false);
  await until(()=>held,'background sync waiting for the fictional Dropbox listing');
  await browser.waitFor('document.querySelector("'+confirm+':disabled") && '+waitingStatus+'?.innerText.includes("Waiting for Dropbox")',
    'the open review disables confirmation and explains the wait');
  assert.ok(await browser.evaluate(waitingStatus+'.getClientRects().length > 0'),'the waiting message is visible');
  await browser.evaluate('document.querySelector("'+confirm+'").click()');
  assert.ok(await browser.evaluate('originalReview.open'),'a disabled confirm cannot erase the device');
  assert.equal(revocations,0);
  async function clearFromKeyboard() {
    await browser.evaluate('document.querySelector("'+confirm+'").focus()');
    await browser.press('Enter');
    await browser.waitFor('document.querySelector("#app").dataset.page==="dropbox-setup"');
    assert.equal(revocations,1,'the confirmed local clear revoked the fictional grant once');
    assert.ok(new TextDecoder().decode(cloud.files.get('/lists.csv').bytes).includes(marker),'device cleanup retains the Dropbox lists');
  }
  return {browser,cloud,resume:reply.resolve,revocations:()=>revocations,clearFromKeyboard};
}

test('Clear this device reenables the same confirmation after an unchanged Dropbox sync', {timeout:60000},async t=>{
  const {browser,resume,clearFromKeyboard}=await holdSyncInReview(t);
  resume();
  await browser.waitFor('originalReview===document.querySelector("dialog:modal") && document.querySelector("'+confirm+':enabled") && !'+waitingStatus,
    'the same review resumes and its waiting message disappears');
  await clearFromKeyboard();
});

test('Clear this device requires a fresh review when a Dropbox sync changes the record', {timeout:60000},async t=>{
  const remoteRating='show_id,show,rating\r\n45,The Listening House,8\r\n';
  const {browser,cloud,resume,revocations,clearFromKeyboard}=await holdSyncInReview(t,cloud=>cloud.upload('ratings.csv',remoteRating));
  resume();
  await browser.waitFor('!originalReview.open && document.querySelector("[data-device-result]")?.textContent.includes("review")',
    'a newly downloaded rating invalidates the original review');
  assert.equal(revocations(),0);
  await browser.click('[data-clear-device]:enabled');
  await browser.waitFor('originalReview!==document.querySelector("dialog:modal") && document.querySelector("'+confirm+':enabled")');
  await clearFromKeyboard();
  assert.equal(new TextDecoder().decode(cloud.files.get('/ratings.csv').bytes),remoteRating);
});

test('Clear this device can be cancelled during sync and Settings explains the disabled button', {timeout:60000},async t=>{
  const {browser,resume,revocations}=await holdSyncInReview(t);
  await browser.press('Escape');
  await browser.waitFor('!document.querySelector("dialog:modal") && document.querySelector("[data-clear-device]:disabled") && document.querySelector("[data-device-wait]:not([hidden])")?.innerText.includes("Waiting for Dropbox")');
  resume();
  await browser.waitFor(idle+' && document.querySelector("[data-clear-device]:enabled") && document.querySelector("[data-device-wait]").hidden',
    'Settings enables the launcher and dismisses the wait message');
  assert.equal(revocations(),0,'cancelling leaves the linked account on this device');
});
