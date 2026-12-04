import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {writeCsv} from '../dist/csv.js';
import {createRelease} from '../package-release.mjs';
import {openChromium,until} from './offline-chromium.mjs';
import {linkFixture,offlineProviders} from './offline-providers.mjs';
import {listen,stop} from './offline-site.mjs';
import {releaseServer,unpack} from './release-site.mjs';

test('background Dropbox receipts retain Watchlist rows and a remote removal updates only the affected row', {timeout:120000},async t=>{
  const release=await createRelease(new URL('../dist/',import.meta.url));
  const server=releaseServer(await unpack(release.bytes)),origin='http://127.0.0.1:'+await listen(server);
  const profile=await mkdtemp(join(tmpdir(),'csvtv-watchlist-sync-'));
  const provider=offlineProviders(origin);
  const rows=Array.from({length:50},(_,i)=>({show_id:i+50,show:'Field Station '+(i+50),list:'Watchlist'}));
  let browser;
  t.after(async()=>{await browser?.close();await stop(server);await rm(profile,{recursive:true,force:true});});
  await provider.upload('lists.csv',writeCsv('lists',rows));
  browser=await openChromium(profile,provider.respond);
  await linkFixture(browser,origin,'/');
  await browser.navigate(origin+'/#/watchlist');
  const settled='!document.querySelector("[data-pending-schedule]")';
  await browser.waitFor(settled+' && document.querySelectorAll(".watch-row-show").length===50 && document.querySelector(".sync-state").dataset.synced==="true"');
  await browser.evaluate('('+captureController+')()');
  await browser.waitFor('window.testDropbox && !window.testDropbox.busy');
  await browser.evaluate('('+observeRows+')()');

  // This changes the Dropbox revision, even though it contains the same memberships.
  // Alternate line endings also cover a file that was re-saved outside csvTV.
  const csv=writeCsv('lists',rows).replace(/\r?\n/g,'\r\n');
  await provider.upload('lists.csv',csv);
  await browser.evaluate('window.testDropbox.exclusive("sync",()=>window.testDropbox.syncFiles(false,undefined,{automatic:true}))');
  await browser.waitFor('window.rowProbe.receipts>0','an actual Dropbox receipt');
  assert.deepEqual(await browser.evaluate('window.rowProbe.check()'),{changed:0,focused:true,scroll:true});
  assert.equal(await browser.evaluate('window.rowProbe.reads'),0,'a receipt does not reread the displayed Watchlist');

  await provider.upload('lists.csv',writeCsv('lists',rows.slice(0,-1)));
  await browser.evaluate('window.testDropbox.exclusive("sync",()=>window.testDropbox.syncFiles(false,undefined,{automatic:true}))');
  await until(async()=>await browser.evaluate(settled+' && !document.querySelector(".watch-row-show[href=\'#/show/99\']") && window.rowProbe.renders>0'),'remote membership removal finishes rendering');
  assert.deepEqual(await browser.evaluate('window.rowProbe.check()'),{changed:1,focused:true,scroll:true});

  await browser.evaluate('document.querySelector(\'a[href="#/home"]\').click()');
  await browser.waitFor('!!document.querySelector("[data-home-watchlist] a")');
  await browser.evaluate(`(() => {
    const store=window.testDropbox.store,read=store.homeRecord.bind(store);
    window.homeReads=0;
    store.homeRecord=(...args)=>{window.homeReads++;return read(...args);};
  })()`);
  await browser.evaluate('window.testDropbox.exclusive("sync",()=>window.testDropbox.syncFiles(false,undefined,{automatic:true}))');
  await browser.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  assert.equal(await browser.evaluate('window.homeReads'),0,'a signed-in Home does not reread its record for sync status alone');
});

async function captureController() {
  const {DropboxController}=await import('/dropbox-controller.js');
  const original=DropboxController.prototype.refresh;
  DropboxController.prototype.refresh=function(...args) {
    window.testDropbox=this;
    DropboxController.prototype.refresh=original;
    return original.apply(this,args);
  };
  window.dispatchEvent(new Event('offline'));
}

async function observeRows() {
  const store=window.testDropbox.store;
  const anchors=[...document.querySelectorAll('.watch-row-show')],focused=anchors[25];
  focused.scrollIntoView({block:'center'});
  focused.focus({preventScroll:true});
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  const before=scrollY;
  const probe=window.rowProbe={reads:0,receipts:0,renders:0,check:()=>({
    changed:anchors.filter(a=>!a.isConnected).length,focused:document.activeElement===focused,scroll:Math.abs(scrollY-before)<2,
  })};
  const read=store.watchlistMembers.bind(store);
  store.watchlistMembers=(...args)=>{probe.reads++;return read(...args);};
  new MutationObserver(()=>{probe.renders++;}).observe(document.querySelector('[data-section="more-to-watch"] .watch-lead'),{childList:true});
  store.addEventListener('recordchange',e=>{if(e.detail.syncWrite&&!e.detail.tables.length)probe.receipts++;});
}
