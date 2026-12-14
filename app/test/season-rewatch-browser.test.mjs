import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createRelease} from '../package-release.mjs';
import {writeCsv} from '../dist/csv.js';
import {openChromium} from './offline-chromium.mjs';
import {linkFixture,offlineProviders} from './offline-providers.mjs';
import {listen,stop} from './offline-site.mjs';
import {releaseServer,unpack} from './release-site.mjs';

async function observeShow() {
  const {DeviceStore}=await import('/storage.js'),{MdbListService}=await import('/mdblist-service.js');
  const read=DeviceStore.prototype.showScreenState,ratings=MdbListService.prototype.read;
  const gate=Promise.withResolvers();
  const probe=window.rewatch={reads:0,held:0,release:gate.resolve};
  DeviceStore.prototype.showScreenState=function(...args) {
    probe.store=this;
    probe.reads++;
    return read.apply(this,args);
  };
  MdbListService.prototype.read=async function(...args) {
    const scores=await ratings.apply(this,args);
    if (probe.hold) {probe.held++;await gate.promise;}
    return scores;
  };
  probe.writeScore=async (id,tomatoes)=>{
    const {generation}=await probe.store.mdbListState();
    const scores={tomatoes,metacritic:null,myanimelist:null};
    return probe.store.writeMdbList(generation,{entries:new Map([[id,{fetchedAt:Date.now(),scores}]])});
  };
  location.hash='/show/45';
}

async function backgroundUpdates() {
  const probe=window.rewatch,store=probe.store;
  const button=document.querySelector('.show-season-add');
  button.scrollIntoView({block:'center'});
  const rect=button.getBoundingClientRect();
  probe.hold=true;
  probe.reads=0;
  const header=document.querySelector('.show-hero'),height=header.getBoundingClientRect().height;
  probe.shift=()=>Math.max(Math.abs(button.getBoundingClientRect().top-rect.top),Math.abs(header.getBoundingClientRect().height-height));
  const {generation}=await store.tmdbState();
  await store.writeTmdb(generation,{entries:{'tv/46/season/1':{value:null,fetchedAt:Date.now()}}});
  await probe.writeScore(46,82);
  // Include the coalesced TMDB refresh as well as the immediate critic notification.
  await new Promise(resolve=>setTimeout(resolve,450));
  return {reads:probe.reads,shift:probe.shift(),x:rect.left+rect.width/2,y:rect.top+rect.height/2};
}

test('a phone season + stays under the tap while post-sync ratings refresh and saves one rewatch', {timeout:75000},async t=>{
  const {bytes}=await createRelease(new URL('../dist/',import.meta.url)),server=releaseServer(await unpack(bytes));
  const origin='http://127.0.0.1:'+await listen(server),cloud=offlineProviders(origin);
  const profile=await mkdtemp(join(tmpdir(),'csvtv-season-rewatch-'));
  let browser;
  t.after(async()=>{try{await browser?.close();}finally{await stop(server);await rm(profile,{recursive:true,force:true,maxRetries:6,retryDelay:150});}});
  const watched=count=>writeCsv('watched',[1,2].map(episode=>({show_id:45,show:'The Listening House',season:1,
    episode,title:'Recording '+episode,episode_id:45010+episode,times_watched:count+2-episode})));
  await cloud.settings({tmdb_key:'fictional-offline-key',mdblist_key:'fictional-score-key'});
  await cloud.upload('watched.csv',watched(1));
  const open=()=>openChromium(profile,(event,send)=>{
    if (new URL(event.request.url).hostname!=='api.mdblist.com' || event.request.method!=='GET') return cloud.respond(event,send);
    const data={ids:{tmdb:45},type:'show',ratings:[{source:'tomatoes',value:75}]};
    return send('Fetch.fulfillRequest',{requestId:event.requestId,responseCode:200,
      responseHeaders:[{name:'Content-Type',value:'application/json'},{name:'Access-Control-Allow-Origin',value:origin}],
      body:Buffer.from(JSON.stringify(data)).toString('base64')});
  });
  browser=await open();
  const phone={width:320,height:740,deviceScaleFactor:1,mobile:true};
  await browser.send('Emulation.setDeviceMetricsOverride',phone);
  await browser.send('Emulation.setTouchEmulationEnabled',{enabled:true});
  await linkFixture(browser,origin,'/');
  await browser.navigate(origin+'/#/settings');
  const synced='document.querySelector(".sync-state")?.dataset.synced==="true"';
  await browser.waitFor(synced+' && document.querySelector("[data-offline-status]")?.textContent==="Ready to open offline."');
  await browser.evaluate('('+observeShow+')()');
  const score='document.querySelector(".show-labels .tomatoes-score")?.textContent';
  const count='document.querySelector(".show-season-count")?.textContent';
  await browser.waitFor(count+'==="1×" && '+score+'==="RT 75%" && document.querySelector(".show-extras")?.textContent.includes("No recommendations.")');
  await browser.evaluate('new Promise(resolve=>setTimeout(resolve,600))');
  const {reads,shift,x,y}=await browser.evaluate('('+backgroundUpdates+')()');
  assert.deepEqual({reads,shift},{reads:0,shift:0},'another title should leave the current show alone');
  await browser.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
  await browser.evaluate('rewatch.writeScore(45,87)');
  await browser.waitFor('rewatch.held>0','updated score waiting on local storage');
  await browser.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  assert.equal(await browser.evaluate('rewatch.shift()'),0,'the pending score moved the season button or resized the header');
  assert.equal(await browser.evaluate(score),'RT 75%');
  await browser.evaluate('rewatch.reads=0');
  await browser.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await browser.waitFor(count+'==="2×" && !document.querySelector(".undo-bar").hidden');
  assert.equal(await browser.evaluate(score),'RT 75%');
  assert.equal(await browser.evaluate('rewatch.reads'),1,'one tap should display the committed counts once');
  await browser.evaluate('rewatch.release()');
  await browser.waitFor(score+'==="RT 87%"');
  await browser.waitFor(synced);
  assert.equal(new TextDecoder().decode(cloud.files.get('/watched.csv').bytes),watched(2));
  await browser.close();
  browser=await open();
  await browser.send('Emulation.setDeviceMetricsOverride',phone);
  await browser.offline(true);
  await browser.navigate(origin+'/#/show/45');
  await browser.waitFor(count+'==="2×"','saved rewatch after reopening offline');
});
