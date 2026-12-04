import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {readCsv,writeCsv} from '../dist/csv.js';
import {createRelease} from '../package-release.mjs';
import {openChromium,until} from './offline-chromium.mjs';
import {holdRegionKeyRead,linkFixture,offlineProviders} from './offline-providers.mjs';
import {listen,stop} from './offline-site.mjs';
import {releaseServer,unpack} from './release-site.mjs';

const show = {show_id:45,show:'Lantern Radio'};
const regionLink = country => 'https://www.themoviedb.org/tv/45/watch?locale='+country;
const offer = (provider_id,provider_name,display_priority,logo_path='/p'+provider_id+'.jpg') =>
  ({provider_id,provider_name,display_priority,logo_path});
const north = offer(87001,'North Lantern Amazon Channel',0);
const weekend = offer(87003,'Weekend Rental',0);
const store = offer(87004,'Silver Store',1,null);
const netflix = offer(8,'Netflix',1), adPlan = offer(1796,'Netflix Standard with Ads',8);
const max = offer(1899,'HBO Max',2), maxChannel = offer(1825,'HBO Max Amazon Channel',2);
const starz = offer(43,'Starz',3), starzPrime = offer(1794,'Starz Amazon Channel',5);
const starzApple = offer(1855,'Starz Apple TV channel',6), starzRoku = offer(634,'Starz Roku Premium Channel',7);
const cinemaxPrime = offer(289,'Cinemax Amazon Channel',0,'/cinema.jpg');
const cinemaxApple = offer(2061,'Cinemax Apple TV channel',1,'/cinema.jpg');
const regions = {
  US:{link:regionLink('US'),flatrate:[starzApple,cinemaxPrime,netflix,maxChannel,starzRoku,cinemaxApple,starzPrime,starz],
    ads:[adPlan],free:[starzApple],rent:[weekend],buy:[store]},
  NZ:{link:regionLink('NZ'),ads:[north]},
  CA:{link:regionLink('CA'),buy:[store]},
  GB:{link:regionLink('GB'),flatrate:[max]},
};

const header = '.show-labels a.show-streaming';
const regionSelect = 'select[aria-label="Watch region"]';
const selector = css => 'document.querySelector('+JSON.stringify(css)+')';
function showGeometry() {
  function bounds(selector) {
    const {left,top,bottom,right,height,width} = document.querySelector(selector).getBoundingClientRect();
    return {left,top,bottom,right,height,width};
  }
  return {
    rating:bounds('.show-rating'),imdb:bounds('.show-labels .imdb-score'),
    favorite:bounds('.show-list-tag'),stream:bounds('.show-streaming'),
    icons:[...document.querySelectorAll('.show-streaming .watch-logo')].map(el => el.getBoundingClientRect().width),
    overflow:document.documentElement.scrollWidth-innerWidth,
  };
}

test('the packaged Show and Where to watch group brands, retain regional access routes and reopen offline', {timeout:90000}, async t => {
  const {bytes} = await createRelease(new URL('../dist/',import.meta.url));
  const server = releaseServer(await unpack(bytes));
  const origin = 'http://127.0.0.1:'+await listen(server), cloud = offlineProviders(origin);
  const profile = await mkdtemp(join(tmpdir(),'csvtv-streaming-'));
  const releaseOffers = Promise.withResolvers();
  let browser,lookups=0;
  t.after(async () => {
    releaseOffers.resolve();
    try { await browser?.close(); }
    finally { await stop(server); await rm(profile,{recursive:true,force:true,maxRetries:6,retryDelay:150}); }
  });
  await cloud.upload('ratings.csv',writeCsv('ratings',[{...show,rating:6}]));
  await cloud.upload('lists.csv',writeCsv('lists',[{...show,list:'Favorites'}]));
  await cloud.settings({tmdb_key:'fictional-offline-key',imdb_source:'omdb',omdb_key:'fictional-imdb-key',watch_region:'US'});
  async function respond(event,send) {
    const {requestId,request} = event, url = new URL(request.url);
    function reply(bytes,type,status=200) {
      return send('Fetch.fulfillRequest',{requestId,responseCode:status,responseHeaders:[
        {name:'Content-Type',value:type},{name:'Access-Control-Allow-Origin',value:origin},
      ],body:Buffer.from(bytes).toString('base64')});
    }
    if (request.method !== 'GET') return cloud.respond(event,send);
    let body;
    if (url.hostname === 'api.themoviedb.org' && url.pathname === '/3/tv/45/watch/providers') {
      assert.equal(new Headers(request.headers).get('authorization'),'Bearer fictional-offline-key');
      lookups++;
      await releaseOffers.promise;
      body = {id:45,results:regions};
    } else if (url.hostname === 'api.themoviedb.org' && url.pathname === '/3/tv/45') {
      body = {id:45,name:show.show,status:'Ended',overview:'Recorded after dark.',first_air_date:'2020-01-01',
        seasons:[{season_number:1,name:'Season 1',episode_count:2}],keywords:{results:[]},external_ids:{imdb_id:'tt0000045'}};
    } else if (url.hostname === 'api.themoviedb.org' && url.pathname === '/3/tv/45/external_ids') {
      body = {id:45,imdb_id:'tt0000045'};
    } else if (url.hostname === 'www.omdbapi.com') {
      body = {Response:'True',Type:'series',Title:show.show,imdbID:'tt0000045',imdbRating:'7.4'};
    } else if (url.hostname === 'image.tmdb.org') {
      assert.equal(new Headers(request.headers).has('authorization'),false);
      if (url.pathname.endsWith('/p87003.jpg')) return reply('missing','text/plain',404);
      return reply('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#568"/></svg>','image/svg+xml');
    } else return cloud.respond(event,send);
    return reply(JSON.stringify(body),'application/json');
  }
  browser = await openChromium(profile,respond);
  await browser.send('Fetch.enable',{patterns:['*.dropboxapi.com','api.themoviedb.org','image.tmdb.org','www.omdbapi.com']
    .map(host=>({urlPattern:'https://'+host+'/*'}))});
  await linkFixture(browser,origin,'/');
  await browser.navigate(origin+'/#/show/45');
  await browser.waitFor(selector('.show-title-block h1')+'?.textContent === "Lantern Radio" && '+selector('.show-rating')+'?.textContent === "6/10"');
  await until(()=>lookups===1,'provider lookup started before the show was left');
  releaseOffers.resolve();
  const nameList = () => browser.evaluate('Array.from(document.querySelectorAll(".show-streaming .watch-logo"),el=>el.title)');
  const ready = () => browser.waitFor(selector('.show-streaming .watch-more-count')+'?.textContent === "+1" && '+
    selector('.show-labels .imdb-score')+'?.textContent === "7.4"','three prioritized streaming services and additional count');
  async function openDetail(input='keyboard', waitForRegion=true) {
    if (input==='keyboard') {
      await browser.evaluate(selector(header)+'.focus()'); await browser.press('Enter');
    } else {
      const point = await browser.evaluate(`(() => {
        const badge = document.querySelector('.show-streaming .watch-more-count'), rect = badge.getBoundingClientRect();
        const x=(rect.left+rect.right)/2, y=(rect.top+rect.bottom)/2;
        if (!badge.contains(document.elementFromPoint(x,y))) throw Error('Overflow control is covered');
        return {x,y};
      })()`);
      if (input==='touch') {
        await browser.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});
        await browser.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      } else {
        await browser.send('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
        await browser.send('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});
      }
    }
    await browser.waitFor('location.hash === "#/show/45/watch" && '+selector('main h1')+'?.textContent === "Where to watch" && '+
      (waitForRegion ? selector(regionSelect)+'?.disabled === false' : selector(regionSelect)),'open the availability page via '+input);
  }
  async function back() {
    const control = await browser.evaluate(`(() => {
      const el = [...document.querySelectorAll('button,a')].find(el=>el.getClientRects().length && (el.textContent.trim()==='Back' || el.getAttribute('aria-label')==='Back'));
      if (!el) return false;
      el.focus(); return true;
    })()`);
    assert.ok(control,'Back is available on the detail page');
    await browser.press('Enter');
    await browser.waitFor('location.hash === "#/show/45" && '+selector(header)+'?.getClientRects().length','Back returns to the show');
  }
  async function selectRegion(code,exists) {
    await browser.evaluate(`(() => {const el=${selector(regionSelect)}; el.value=${JSON.stringify(code)};
      if (el.value!==${JSON.stringify(code)}) throw Error('Region missing');
      el.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await browser.waitFor(selector(regionSelect)+'?.value === '+JSON.stringify(code)+' && !'+selector(regionSelect)+'.disabled && '+
      selector('main')+'.innerText.includes('+JSON.stringify(exists)+')','selected offers for '+code);
  }
  await ready();
  assert.equal(await browser.evaluate(selector(header)+'.hash'),'#/show/45/watch');
  assert.deepEqual(await nameList(),['Netflix','HBO Max','STARZ']);
  assert.match(await browser.evaluate(selector(header)+'.getAttribute("aria-label")'),/Netflix, HBO Max, STARZ and 1 more/);
  await browser.waitFor(`[...document.querySelectorAll('.show-streaming .watch-logo img')].filter(img=>
    img.naturalWidth>0 && img.src.startsWith('https://image.tmdb.org/t/p/')).length===3`,'all three TMDB logos load under the release policy');
  for (const width of [1440,390,320]) {
    const phone = width < 700;
    await browser.send('Emulation.setDeviceMetricsOverride',{width,height:810,deviceScaleFactor:1,mobile:phone});
    await browser.send('Emulation.setTouchEmulationEnabled',{enabled:phone});
    const {rating,imdb,favorite,stream,icons,overflow} = await browser.evaluate('('+showGeometry+')()');
    const lastRating = phone ? rating : imdb;
    const sameRow = (a,b) => a.top < b.bottom && b.top < a.bottom;
    assert.ok(overflow <= 1,'No horizontal scrolling at '+width);
    assert.ok(icons.length===3 && icons.every(n=>n>0 && n===icons[0]),'Three equally sized logos at '+width);
    assert.ok(sameRow(lastRating,favorite) && favorite.left>=lastRating.right-1,
      'Favorites follows '+(phone?'the personal rating':'IMDb')+' at '+width);
    assert.ok(sameRow(favorite,stream) ? stream.left>=favorite.right-1 : phone && stream.top>=favorite.bottom-1,
      'Streaming follows Favorites, wrapping when the phone runs out of room at '+width);
    if (phone) assert.ok(imdb.top>=stream.bottom-1,'External ratings have their own row after streaming at '+width);
    if (phone) {
      // A real tap must reach the native picker while its availability read is pending.
      await browser.evaluate('('+holdRegionKeyRead+')()');
      let second;
      try {
        await openDetail('touch',false);
        await browser.waitFor('window.regionKeyReadStarted');
        const point=await browser.evaluate(`(() => {const field=${selector(regionSelect)}, r=field.getBoundingClientRect();
          return {x:${width===390?'r.left+22':'r.right-12'},y:r.top+r.height/2};})()`);
        await browser.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});
        await browser.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
        assert.equal(await browser.evaluate(selector(regionSelect)+'.matches(":open")'),true,
          'one tap opens the country picker at '+width+'px while availability is still loading');
        if (width===390) {
          // The first choice is already at IndexedDB when its completion is delayed.
          // A second choice must still be usable and survive both outstanding replies.
          await browser.evaluate('('+holdFirstRegionSave+')()');
          try {
            await browser.press('ArrowDown'); await browser.press('Enter');
            await browser.waitFor('window.firstRegionSaved','first country committed before its reply');
            assert.ok(await browser.evaluate('document.activeElement==='+selector(regionSelect)),'the first save retained focus');
            second=await browser.evaluate(selector(regionSelect)+'.options['+selector(regionSelect)+'.selectedIndex+1].value');
            await browser.press('ArrowDown');
            await browser.waitFor(selector(regionSelect)+'.value==='+JSON.stringify(second));
          } finally {await browser.evaluate('window.finishFirstRegionSave()');}
        } else await browser.press('Escape');
      } finally {await browser.evaluate('window.releaseRegionKeyRead()');}
      if (second) {
        await browser.waitFor(selector('main')+'.innerText.includes("No offers listed for ") && '+selector(regionSelect)+'.value==='+JSON.stringify(second));
        await until(()=>readCsv('settings',cloud.files.get('/settings.csv').bytes).rows.some(r=>r.setting==='watch_region'&&r.value===second),
          'the latest country is saved after two rapid choices');
        await selectRegion('US','Silver Store');
      }
    } else {
      await openDetail('mouse');
      await browser.evaluate(selector(regionSelect)+'.focus()'); await browser.press('Space');
      await browser.waitFor(selector(regionSelect)+'.matches(":open")','keyboard opens the desktop country picker');
      await browser.press('Escape');
    }
    await browser.waitFor(selector('section[data-offer]')+'?.getClientRects().length','regional offers');
    const sections = await browser.evaluate(`Object.fromEntries([...document.querySelectorAll('section[data-offer]')].map(section =>
      [section.querySelector('h2').textContent,[...section.querySelectorAll('li')].map(row =>
        [row.querySelector('strong').textContent,row.querySelector('small')?.textContent ?? null])]))`);
    assert.deepEqual(Object.keys(sections).sort(),['Buy','Free','Free with ads','Rent','Subscription'].sort());
    assert.deepEqual(sections.Subscription,[
      ['Netflix','Direct'],
      ['HBO Max','Only via Prime Video Channels'],
      ['STARZ','Direct · Also via Prime Video Channels, Apple TV Channels, and Roku Premium'],
      ['Cinemax','Via Prime Video Channels and Apple TV Channels'],
    ],'four distinct services retain every reported subscription route');
    assert.deepEqual(sections.Free,[['STARZ','Only via Apple TV Channels']],'a paid direct offer cannot imply free direct access');
    assert.deepEqual(sections['Free with ads'],[['Netflix','Direct · Netflix Standard with Ads']]);
    assert.deepEqual(sections.Rent,[['Weekend Rental',null]]);
    assert.deepEqual(sections.Buy,[['Silver Store',null]]);
    assert.equal(await browser.evaluate(selector('section[data-offer=flatrate] .watch-logo[title="HBO Max"] img')+'.src'),
      'https://image.tmdb.org/t/p/w92/p1899.jpg','HBO Max uses brand artwork even when only listed through Prime Video Channels');
    assert.equal(await browser.evaluate(selector('section[data-offer=flatrate] .watch-logo[title="Cinemax"] img')+'.src'),
      'https://image.tmdb.org/t/p/w92/cinema.jpg','matching brand artwork from two independent storefronts appears once');
    await browser.waitFor(`[...document.querySelectorAll('section[data-offer=rent] .watch-logo')].some(el=>el.textContent==='W')
      && document.querySelector('section[data-offer=buy] .watch-logo')?.textContent==='S'`,'failed and missing logos have readable fallbacks');
    const columns = await browser.evaluate(`getComputedStyle(document.querySelector('.watch-groups ul')).gridTemplateColumns.split(' ').length`);
    assert.equal(columns,phone?1:2,'Readable provider listing at '+width);
    assert.ok(await browser.evaluate(`[...document.querySelectorAll('.watch-groups small')].every(note =>
      note.scrollWidth <= note.clientWidth + 1 && note.getBoundingClientRect().right <= note.closest('li').getBoundingClientRect().right)`),
      'all access descriptions fit inside their service rows at '+width);
    assert.ok(await browser.evaluate('document.querySelector("main").innerText.includes("JustWatch")'));
    assert.ok(await browser.evaluate('!!'+selector('main a[href="'+regionLink('US')+'"]')));
    assert.ok(await browser.evaluate('document.documentElement.scrollWidth <= innerWidth'),'Full page fits at '+width);
    await back(); await ready();
  }
  await openDetail(); await selectRegion('NZ','North Lantern');
  assert.equal(await browser.evaluate(selector('section[data-offer=ads] .watch-logo')+'.textContent'),'N',
    'a lone storefront image cannot replace the missing North Lantern brand image');
  await back();
  await browser.waitFor(selector(header+' .watch-logo')+'?.title === "North Lantern"','one regional streaming service');
  assert.deepEqual(await nameList(),['North Lantern']);
  assert.equal(await browser.evaluate('!!document.querySelector(".show-streaming .watch-more-count")'),false);
  await openDetail(); await selectRegion('CA','Silver Store'); await back();
  assert.deepEqual(await nameList(),[],'Purchase-only service is never shown as streaming');
  await openDetail(); await selectRegion('FR','No offers listed for France');
  assert.equal(await browser.evaluate('document.querySelectorAll("section[data-offer]").length'),0);
  await browser.send('Page.reload',{});
  await browser.waitFor(selector(regionSelect)+'?.value === "FR" && '+selector('main')+'?.innerText.includes("No offers listed for France")',
    'direct detail route remembers the chosen region after reopening');
  await until(()=>readCsv('settings',cloud.files.get('/settings.csv').bytes).rows.some(r=>r.setting==='watch_region' && r.value==='FR'),
    'region preference reaches the fictional Dropbox');
  assert.equal(lookups,1,'navigation, screen resize and country changes reuse one provider response');
  await selectRegion('US','Silver Store');
  await browser.navigate(origin+'/#/settings');
  await browser.waitFor('navigator.serviceWorker.controller && '+selector('[data-offline-status]')+'?.textContent.includes("Ready to open offline")');
  await browser.close(); browser = undefined;
  browser = await openChromium(profile,respond);
  await browser.offline(true);
  await browser.navigate(origin+'/#/show/45/watch');
  await browser.waitFor(selector(regionSelect)+'?.value === "US" && '+selector('section[data-offer=flatrate]')+'?.innerText.includes("Only via Prime Video Channels")',
    'bookmarked availability page works offline after a full browser restart');
  assert.equal(await browser.evaluate(selector('.watch-show-title')+'.innerText'),show.show);
  assert.equal(lookups,1,'a cold offline reopening uses saved offers');
});
async function holdFirstRegionSave() {
  const {DeviceStore}=await import('/storage.js');
  const save=DeviceStore.prototype.selectDisplayPreference,gate=Promise.withResolvers();
  window.firstRegionSaved=false;
  DeviceStore.prototype.selectDisplayPreference=async function(key,...args) {
    if (key!=='watchRegion') return save.call(this,key,...args);
    DeviceStore.prototype.selectDisplayPreference=save;
    await save.call(this,key,...args);
    window.firstRegionSaved=true;
    await gate.promise;
  };
  window.finishFirstRegionSave=()=>{DeviceStore.prototype.selectDisplayPreference=save;gate.resolve();};
}
