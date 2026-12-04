import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {openChromium} from './offline-chromium.mjs';
import {linkFixture,offlineProviders} from './offline-providers.mjs';
import {listen,stop,testSite} from './offline-site.mjs';

test('Watchlist titles respond to mouse hover and taps while touch scrolling leaves them plain', {timeout:60000}, async t => {
  const {server} = await testSite(), origin = 'http://127.0.0.1:' + await listen(server);
  const profile = await mkdtemp(join(tmpdir(),'csvtv-watchlist-titles-'));
  const cloud = offlineProviders(origin);
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally { await stop(server); await rm(profile,{recursive:true,force:true,maxRetries:6,retryDelay:150}); }
  });
  const rows = Array.from({length:32},(_,i) => 'Watchlist,'+(i+1)+',Broadcast '+String(i+1).padStart(2,'0'));
  await cloud.upload('lists.csv',['list,show_id,show',...rows].join('\r\n')+'\r\n');
  browser = await openChromium(profile,cloud.respond);
  await browser.send('Emulation.setDeviceMetricsOverride',{width:390,height:800,deviceScaleFactor:1,mobile:false});
  await linkFixture(browser,origin);
  await browser.navigate(origin+'/tracker/#/watchlist');
  const selector = '.watch-row-show[href="#/show/16"]';
  const link = 'document.querySelector('+JSON.stringify(selector)+')';
  const title = link+'.querySelector("strong")';
  const underlined = '['+link+','+title+'].some(node => getComputedStyle(node).textDecorationLine.includes("underline"))';
  await browser.waitFor('document.querySelectorAll("[data-section=upcoming] .watch-row-show").length === 32 && document.querySelector(".sync-state")?.dataset.synced === "true"');
  async function pointAtTitle() {
    return browser.evaluate(`(async () => {
      const title = ${title};
      title.scrollIntoView({block:'center',behavior:'instant'});
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const box = title.getBoundingClientRect(), x = box.left + 5, y = box.top + box.height/2;
      if (!title.closest('a').contains(document.elementFromPoint(x,y))) throw Error('Show title is covered');
      return {x,y};
    })()`);
  }
  const cursor = await pointAtTitle();
  await browser.send('Input.dispatchMouseEvent',{type:'mouseMoved',...cursor});
  await browser.waitFor(underlined,'mouse hover underlines the title at phone width');

  // On a touchscreen laptop the mouse stays put while a finger scrolls a different row under it.
  const scrollStart = await browser.evaluate('scrollY');
  await browser.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[cursor]});
  for (const delta of [30,60,90,120,150]) {
    await browser.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:cursor.x,y:cursor.y-delta}]});
  }
  await browser.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await browser.waitFor('scrollY > '+(scrollStart+50),'the finger scrolls while the mouse stays still');
  const other = 'document.querySelector(\'.watch-row-show:hover:not([href="#/show/16"])\')';
  await browser.waitFor(other,'another Watchlist row moves under the stationary mouse');
  const otherDecoration = 'getComputedStyle('+other+'.querySelector("strong")).textDecorationLine';
  assert.equal(await browser.evaluate(otherDecoration),'none','touch scrolling underlined the new row under the stationary mouse');
  await browser.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:cursor.x+2,y:cursor.y});
  await browser.waitFor(other+' && '+otherDecoration+' === "underline"','moving the mouse on the same row restores hover');

  await browser.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:1});
  await browser.send('Emulation.setDeviceMetricsOverride',{width:390,height:800,deviceScaleFactor:1,mobile:true});
  await browser.send('Emulation.setTouchEmulationEnabled',{enabled:true});
  await browser.waitFor('matchMedia("(hover: none) and (pointer: coarse)").matches');

  // Some touch browsers keep :hover on a link through a swipe. Exercise that state deterministically.
  await browser.send('DOM.enable');
  await browser.send('CSS.enable');
  const {root} = await browser.send('DOM.getDocument');
  const {nodeId} = await browser.send('DOM.querySelector',{nodeId:root.nodeId,selector});
  await browser.send('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:['hover']});
  const start = await pointAtTitle(), before = await browser.evaluate('scrollY');
  await browser.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[start]});
  assert.equal(await browser.evaluate(underlined),false,'touch contact underlined a title');
  for (const delta of [30,70,110]) {
    await browser.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:start.x,y:start.y-delta}]});
  }
  await browser.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await browser.waitFor('scrollY > '+(before+20),'swiping the title scrolls Watchlist');
  assert.equal(await browser.evaluate('location.hash'),'#/watchlist');
  assert.equal(await browser.evaluate(underlined),false,'the title remained underlined after scrolling');
  await browser.send('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:[]});
  await browser.evaluate(link+'.closest("li").querySelector("button").focus()');
  await browser.press('Tab',{shift:true});
  assert.ok(await browser.evaluate(link+'.matches(":focus-visible")'),'backward Tab reaches the show link');
  assert.equal(await browser.evaluate(underlined),true,'keyboard focus still identifies the show title');
  const tap = await pointAtTitle();
  await browser.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[tap]});
  await browser.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await browser.waitFor('location.hash === "#/show/16" && document.querySelector(".show-page")','tapping the title opens the show');
});
