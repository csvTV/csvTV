import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {readCsv,writeCsv} from '../dist/csv.js';
import {openChromium,until} from './offline-chromium.mjs';
import {linkFixture,offlineProviders} from './offline-providers.mjs';
import {listen,stop,testSite} from './offline-site.mjs';

// Hold the new list's winning read until the shell has superseded the editor's own refresh.
async function overlapListRefreshes(name) {
  const {DeviceStore} = await import('/tracker/storage.js');
  const read = DeviceStore.prototype.listPageRows, gate = Promise.withResolvers();
  const race = window.listFocusRace = {reads:0, superseded:false, release() {
    DeviceStore.prototype.listPageRows = read;
    gate.resolve();
  }};
  DeviceStore.prototype.listPageRows = async function(selected,signal,...rest) {
    if (selected === name && ++race.reads === 1) {
      signal.addEventListener('abort',()=>{ race.superseded = true; },{once:true});
      window.dispatchEvent(new Event('online'));
    }
    const result = await read.call(this,selected,signal,...rest);
    if (!signal.aborted) await Promise.race([gate.promise,new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))]);
    return result;
  };
}

test('Create an empty list, restore it on another device and add a TMDB search result with the keyboard', {timeout:90000},async t=>{
  const {server} = await testSite(), origin = 'http://127.0.0.1:'+await listen(server);
  const profiles = await mkdtemp(join(tmpdir(),'csvtv-list-search-')), cloud = offlineProviders(origin);
  const local = {show_id:45,show:'The Listening House'}, remote = {show_id:46,show:'Signal Park'};
  const listName = 'Rainy evenings and long weekends at the lighthouse by the sea';
  const catalogMatch = {show_id:47,show:'Listening Post'};
  await cloud.settings({tmdb_key:'fictional-offline-key'});
  await cloud.upload('watched.csv',writeCsv('watched',[{...local,season:1,episode:1,episode_id:45011,title:'Recording 1',times_watched:1}]));
  const queries = [];
  async function respond(params,send) {
    const {request,requestId} = params, url = new URL(request.url);
    if (url.hostname === 'api.themoviedb.org' && url.pathname === '/3/search/tv' && request.method === 'GET') {
      const term = url.searchParams.get('query');
      queries.push(term);
      const matches = [local,remote,catalogMatch].filter(show => show.show.toLowerCase().includes(term.toLowerCase()));
      const results = matches.map(show=>({id:show.show_id,name:show.show,first_air_date:'2019-10-01'}));
      return send('Fetch.fulfillRequest',{requestId,responseCode:200,
        responseHeaders:[{name:'Access-Control-Allow-Origin',value:origin},{name:'Content-Type',value:'application/json'}],
        body:Buffer.from(JSON.stringify({page:1,total_pages:1,results})).toString('base64')});
    }
    return cloud.respond(params,send);
  }
  let browser;
  t.after(async()=>{
    try { await browser?.close(); }
    finally { await stop(server); await rm(profiles,{recursive:true,force:true,maxRetries:6,retryDelay:150}); }
  });
  const visit = route => browser.navigate(origin+'/tracker/#/'+route);
  const remoteList = () => {
    const file = cloud.files.get('/lists.csv');
    return file ? readCsv('lists',file.bytes).rows.filter(row=>row.list===listName) : [];
  };
  async function signIn(name,width) {
    browser = await openChromium(join(profiles,name),respond);
    await browser.send('Emulation.setDeviceMetricsOverride',{width,height:800,deviceScaleFactor:1,mobile:width<600});
    await linkFixture(browser,origin);
    await visit('settings');
    await browser.waitFor('document.querySelector(".sync-state")?.dataset.synced === "true"');
    await visit('lists');
  }
  await signIn('desktop',1280);
  await browser.click('.list-new');
  await browser.send('Input.insertText',{text:listName});
  await browser.evaluate('('+overlapListRefreshes.toString()+')('+JSON.stringify(listName)+')');
  await browser.press('Enter');
  await browser.waitFor('window.listFocusRace.superseded && window.listFocusRace.reads >= 2','two overlapping list refreshes');
  await browser.evaluate('window.listFocusRace.release()');
  const chosen = 'document.querySelector("#chosen-list")?.textContent === '+JSON.stringify(listName);
  const field = '.lists-screen section input[type=search]';
  await browser.waitFor(chosen+' && !document.querySelector("dialog:modal")');
  assert.equal(await browser.evaluate('document.activeElement.matches('+JSON.stringify(field)+')'),true,
    'The new list should be ready to search as soon as its heading appears');
  await browser.evaluate('window.listFocusBeforeRefresh = document.querySelector(".list-new"); window.dispatchEvent(new Event("online"))');
  await browser.waitFor('!window.listFocusBeforeRefresh.isConnected','a background update of the list controls');
  assert.equal(await browser.evaluate('document.activeElement.matches('+JSON.stringify(field)+')'),true,
    'A queued refresh moved focus away from the new list search');
  assert.equal(await browser.evaluate('document.querySelectorAll(".list-shows li").length'),0);
  await visit('settings'); await browser.click('[data-sync]');
  await until(()=>remoteList().length===1,'the empty list to reach fictional Dropbox');
  await browser.close(); browser = undefined;

  await signIn('phone',320);
  await browser.waitFor(chosen);
  assert.equal(await browser.evaluate('document.querySelectorAll(".list-shows li").length'),0);
  const add = title => 'button[aria-label="Add '+title+' to '+listName+'"]';
  async function search(text) {
    await browser.evaluate('document.querySelector('+JSON.stringify(field)+').focus()');
    await browser.evaluate('document.querySelector('+JSON.stringify(field)+').select()');
    await browser.send('Input.insertText',{text});
  }
  await search('listening');
  await until(()=>queries.some(term=>term.toLowerCase()==='listening'),'the TMDB search for an existing Library show');
  await browser.waitFor('!!document.querySelector('+JSON.stringify(add(catalogMatch.show))+')');
  assert.equal(await browser.evaluate('document.querySelectorAll('+JSON.stringify(add(local.show))+').length'),1);
  await browser.evaluate('document.querySelector(".list-tools select").focus()');
  await browser.press('Home');
  await browser.waitFor('document.querySelector(".list-tools select").value === "high"','the longer Highest rated sort label');
  await search('signal');
  await browser.waitFor('!!document.querySelector('+JSON.stringify(add(remote.show))+')');
  for (const width of [1920,1280,900,899,844,601,600,390,375,320]) {
    await browser.send('Emulation.setDeviceMetricsOverride',{width,height:800,deviceScaleFactor:1,mobile:width<600});
    await browser.send('Emulation.setTouchEmulationEnabled',{enabled:width<900});
    await browser.waitFor('innerWidth === '+width);
    const layout = await browser.evaluate(`(() => {
      const bounds = selector => document.querySelector(selector).getBoundingClientRect();
      const heading = bounds('#chosen-list'), field = bounds('.list-search .tv-search-field');
      const sort = bounds('.list-tools select'), manage = bounds('.list-more'), results = bounds('.list-search-menu');
      const center = rect => rect.top+rect.height/2;
      const input = document.querySelector('.list-search input');
      const hint = document.createElement('span');
      const ink = getComputedStyle(input,'::placeholder');
      Object.assign(hint.style,{position:'absolute',visibility:'hidden',width:'max-content',
        fontFamily:ink.fontFamily,fontSize:ink.fontSize,fontWeight:ink.fontWeight,letterSpacing:ink.letterSpacing});
      hint.textContent = input.placeholder;
      input.after(hint);
      const hintWidth = hint.getBoundingClientRect().width;
      hint.remove();
      return {oneRow:Math.abs(center(field)-center(sort)) < 2 && Math.abs(center(sort)-center(manage)) < 2,
        ordered:field.right <= sort.left && sort.right <= manage.left,
        inputWidth:input.getBoundingClientRect().width, hintWidth, resultWidth:results.width,
        touchTargets:[field,sort,manage].every(box=>box.height>=44),
        headingBeside:heading.right <= field.left && heading.bottom > field.top,
        fits:results.left >= 0 && results.right <= innerWidth && results.top >= field.bottom &&
          manage.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth};
    })()`);
    assert.ok(layout.oneRow && layout.ordered && layout.fits,'Search, Sort, menu and suggestions must fit at '+width+'px');
    assert.ok(layout.hintWidth > 0 && layout.inputWidth >= layout.hintWidth + 2 && layout.resultWidth >= 200,
      'List search is too narrow at '+width+'px: '+JSON.stringify(layout));
    if (width < 900) assert.ok(layout.touchTargets,'Search, Sort and list actions should remain tappable at '+width+'px');
    if (width === 1920) assert.ok(layout.headingBeside,'A wide screen should keep search next to its list heading');
  }
  await browser.press('ArrowDown');
  assert.equal(await browser.evaluate('document.activeElement.matches('+JSON.stringify(add(remote.show))+')'),true);
  await browser.press('Escape');
  await browser.waitFor('document.activeElement.matches('+JSON.stringify(field)+') && !document.querySelector('+JSON.stringify(add(remote.show))+')?.getClientRects().length');
  await search('signal park');
  await browser.waitFor('!!document.querySelector('+JSON.stringify(add(remote.show))+')?.getClientRects().length');
  await browser.press('ArrowDown'); await browser.press('Enter');
  await browser.waitFor('document.querySelector(".list-shows strong")?.textContent === "Signal Park"');
  assert.equal(await browser.evaluate('document.querySelectorAll(".list-shows li").length'),1);
  await visit('settings'); await browser.click('[data-sync]');
  await until(()=>remoteList().some(row=>row.show_id===remote.show_id),'the new member to reach fictional Dropbox');
  assert.deepEqual(remoteList().filter(row=>row.show).map(row=>[row.show_id,row.show]),[[remote.show_id,remote.show]]);
  assert.deepEqual(readCsv('watched',cloud.files.get('/watched.csv').bytes).rows.map(row=>[row.show_id,row.times_watched]),[[local.show_id,1]]);
});

test('An empty Watchlist accepts saved and catalog shows but explains ineligible results', {timeout:90000},async t=>{
  const {server} = await testSite(), origin = 'http://127.0.0.1:'+await listen(server);
  const profile = await mkdtemp(join(tmpdir(),'csvtv-watchlist-search-')), cloud = offlineProviders(origin);
  const started = {show_id:45,show:'The Listening House'}, remote = {show_id:46,show:'Signal Park'};
  const dropped = {show_id:47,show:'Ferry Lane'}, local = {show_id:48,show:'Harbor Lights'};
  await cloud.settings({tmdb_key:'fictional-offline-key'});
  await cloud.upload('watched.csv',writeCsv('watched',[{...started,season:1,episode:1,episode_id:45011,title:'Recording 1',times_watched:1}]));
  await cloud.upload('ratings.csv',writeCsv('ratings',[{...local,rating:8}]));
  await cloud.upload('lists.csv',writeCsv('lists',[{...dropped,list:'Dropped'}]));
  const queries = [];
  async function respond(params,send) {
    const url = new URL(params.request.url);
    if (params.request.method !== 'GET' || url.hostname !== 'api.themoviedb.org') return cloud.respond(params,send);
    let body;
    if (url.pathname === '/3/search/tv') {
      const term = url.searchParams.get('query').toLowerCase();
      queries.push(term);
      const results = [started,remote,dropped].filter(row=>row.show.toLowerCase().includes(term))
        .map(row=>({id:row.show_id,name:row.show}));
      body = {page:1,total_pages:1,results};
    } else {
      const known = [dropped,local].find(row=>url.pathname === '/3/tv/'+row.show_id);
      if (!known) return cloud.respond(params,send);
      body = {id:known.show_id,name:known.show,status:'Planned',seasons:[],keywords:{results:[]},external_ids:{imdb_id:null}};
    }
    return send('Fetch.fulfillRequest',{requestId:params.requestId,responseCode:200,
      responseHeaders:[{name:'Access-Control-Allow-Origin',value:origin},{name:'Content-Type',value:'application/json'}],
      body:Buffer.from(JSON.stringify(body)).toString('base64')});
  }
  let browser;
  t.after(async()=>{
    try { await browser?.close(); }
    finally { await stop(server); await rm(profile,{recursive:true,force:true,maxRetries:6,retryDelay:150}); }
  });
  const visit = route=>browser.navigate(origin+'/tracker/#/'+route);
  const searchBox = '.watchlist-screen .list-tools input[type=search]';
  const field = 'document.querySelector('+JSON.stringify(searchBox)+')';
  const result = id=>'document.querySelector(\'.list-search-menu:not([hidden]) button[data-show="'+id+'"]\')';
  const queued = id=>'document.querySelector(\'[data-watchlist-remove="'+id+'"]\')';
  async function search(show,status) {
    await browser.waitFor(field+'?.matches(":enabled")');
    await browser.evaluate(field+'.focus(); '+field+'.select()');
    await browser.send('Input.insertText',{text:show.show});
    const target = result(show.show_id);
    await browser.waitFor(target+'?.textContent === '+JSON.stringify(status),show.show+' search result is '+status);
    assert.equal(await browser.evaluate(target+'.disabled'),status !== 'Add');
  }
  async function signIn(name) {
    browser = await openChromium(join(profile,name),respond);
    await linkFixture(browser,origin);
    await visit('settings');
    await browser.waitFor('document.querySelector(".sync-state")?.dataset.synced === "true"');
    await visit('watchlist');
  }
  await signIn('desktop');
  await browser.waitFor(field+'?.matches(":enabled")');
  assert.equal(await browser.evaluate('document.querySelectorAll("[data-watchlist-remove]").length'),0);
  await search(started,'Started');
  await search(dropped,'Dropped');
  await search(local,'Add'); // This rated show has no catalog search result.
  await browser.press('ArrowDown');
  assert.equal(await browser.evaluate('document.activeElement === '+result(local.show_id)),true);
  await browser.press('Enter');
  await browser.waitFor(queued(local.show_id));
  await search(local,'Added');
  await browser.press('Escape');
  assert.equal(await browser.evaluate('document.activeElement === '+field+' && '+field+'.getAttribute("aria-expanded") === "false"'),true);

  await browser.send('Emulation.setDeviceMetricsOverride',{width:320,height:720,deviceScaleFactor:1,mobile:true});
  await browser.send('Emulation.setTouchEmulationEnabled',{enabled:true});
  await search(remote,'Add');
  assert.ok(queries.includes(remote.show.toLowerCase()),'A catalog-only show must come from TMDB');
  const layout = await browser.evaluate(`(() => {
    const field = document.querySelector('.watchlist-screen .tv-search-field').getBoundingClientRect();
    const compact = document.querySelector('.watchlist-screen .watch-density').getBoundingClientRect();
    const menu = document.querySelector('.list-search-menu').getBoundingClientRect();
    const item = ${result(remote.show_id)}.getBoundingClientRect();
    return {oneRow:field.right <= compact.left && field.top < compact.bottom && field.bottom > compact.top,
      fits:menu.left >= 0 && menu.right <= innerWidth && menu.top >= field.bottom && document.documentElement.scrollWidth <= innerWidth,
      x:item.x+item.width/2,y:item.y+item.height/2};
  })()`);
  assert.ok(layout.oneRow && layout.fits,'Watchlist search, Compact and the open suggestions must fit at 320px');
  // WebKit can move focus to main during a touch-generated mousedown before delivering the result click.
  await browser.evaluate(`window.addEventListener('mousedown',event => {
    if (!event.defaultPrevented && event.target.closest('.list-search-menu button')) {
      event.preventDefault();
      document.querySelector('main').focus({preventScroll:true});
    }
  },{once:true})`);
  await browser.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:layout.x,y:layout.y}]});
  await browser.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await browser.waitFor(queued(remote.show_id));
  await search(remote,'Added');
  const heading = await browser.evaluate(`(() => {
    const box = document.querySelector('.watchlist-screen h1').getBoundingClientRect();
    return {x:box.left+5,y:box.top+box.height/2};
  })()`);
  await browser.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[heading]});
  await browser.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await browser.waitFor(field+'.getAttribute("aria-expanded") === "false"','an outside tap closes search results');
  await visit('show/45');
  await browser.waitFor('document.querySelector(".show-actions .primary")?.textContent === "Finish"');
  await browser.click('.show-actions .primary');
  await browser.waitFor('document.querySelector(".show-actions .primary")?.textContent === "Watched again"');
  await visit('watchlist');
  await search(started,'Watched');
  await visit('settings'); await browser.click('[data-sync]');
  const saved = () => readCsv('lists',cloud.files.get('/lists.csv').bytes).rows;
  await until(()=>saved().filter(row=>row.list==='Watchlist').length===2,'both Watchlist adds to reach fictional Dropbox');
  assert.deepEqual(saved().map(row=>[row.show_id,row.list]).sort(),[[46,'Watchlist'],[47,'Dropped'],[48,'Watchlist']]);
  await browser.close(); browser = undefined;

  await signIn('fresh');
  await browser.waitFor(queued(remote.show_id)+' && '+queued(local.show_id));
  await search(remote,'Added');
  await search(dropped,'Dropped');
});
