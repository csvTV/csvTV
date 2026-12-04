import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {writeCsv} from '../dist/csv.js';
import {createRelease} from '../package-release.mjs';
import {openChromium,until} from './offline-chromium.mjs';
import {linkFixture,offlineProviders} from './offline-providers.mjs';
import {listen,stop} from './offline-site.mjs';
import {releaseServer,unpack} from './release-site.mjs';

const show = id => ({show_id:id,show:'Broadcast '+String(id).padStart(3,'0')});
const ids = Array.from({length:76},(_,i)=>i+45);
const row = id => 'li:has(a.watch-row-show[href="#/show/'+id+'"])';
const query = css => 'document.querySelector('+JSON.stringify(css)+')';
const offer = (provider_id,provider_name,display_priority) => ({provider_id,provider_name,display_priority,logo_path:null});

// Real TMDB headers are irrelevant to the layout assertions. Seed the same persistent cache
// the Watchlist normally reads. Streaming offers still travel through the real UI and client.
async function seedSchedules(ids) {
  const {openDeviceStore}=await import('/storage.js');
  const {tmdbResourceKey}=await import('/tmdb-client.js');
  const db=await openDeviceStore();
  try {
    await db.whenWriter();
    db.connectProviderKeys(async()=>{ throw Error('Unexpected credential edit'); },Date.now);
    const {session}=await db.dropboxState();
    await db.loadProviderKeys(session,[{setting:'tmdb_key',value:'fictional-offline-key'}],()=>true);
    const fetchedAt=Date.now(), entries={};
    for(const id of ids) {
      const future=id===45, unknown=id===46;
      const show={show_id:id,show:'Broadcast '+String(id).padStart(3,'0'),posterPath:null,
        firstAirDate:future?'2099-02-05':'2010-03-03',status:future?'Planned':'Ended',
        seasons:[{season:1,episodeCount:3,name:'Season 1'}],
        lastAired:future?null:{season:1,episode:3,airDate:'2010-03-03'},
        nextEpisode:future?{season:1,episode:1,airDate:'2099-02-05'}:null,nextAirDate:future?'2099-02-05':null};
      entries[tmdbResourceKey({kind:'show',id})]={value:unknown?null:show,fetchedAt};
    }
    if (!await db.writeTmdb((await db.tmdbState()).generation,{entries})) throw Error('Could not seed the fictional schedules');
  } finally { await db.closeForUpdate(); }
}

test('Watchlist shows regional streaming on the second line in both densities and resolves only nearby offers', {timeout:150000}, async t=>{
  const bytes=process.env.CSVTV_WATCHLIST_TEST_ZIP ? await readFile(process.env.CSVTV_WATCHLIST_TEST_ZIP) :
    (await createRelease(new URL('../dist/',import.meta.url))).bytes;
  const server=releaseServer(await unpack(bytes)), origin='http://127.0.0.1:'+await listen(server);
  const cloud=offlineProviders(origin), profile=await mkdtemp(join(tmpdir(),'csvtv-watchlist-streaming-'));
  const reads=new Map(), gate=Promise.withResolvers();
  const netflix=offer(8,'Netflix',1), adPlan=offer(1796,'Netflix Standard with Ads',9);
  const max=offer(1899,'HBO Max',2), starz=offer(43,'Starz',3), extra=offer(87001,'Lantern Plus',8);
  const rentals=offer(87002,'Weekend Rental',0);
  let browser;
  t.after(async()=>{
    gate.resolve();
    try { await browser?.close(); }
    finally { await stop(server); await rm(profile,{recursive:true,force:true,maxRetries:6,retryDelay:150}); }
  });
  await cloud.settings({tmdb_key:'fictional-offline-key',watch_region:'US'});
  await cloud.upload('lists.csv',writeCsv('lists',ids.filter(id=>id!==120).map(id=>({...show(id),list:'Watchlist'}))));
  await cloud.upload('watched.csv',writeCsv('watched',[{...show(120),season:1,episode:1,episode_id:12001,title:'Pilot',times_watched:1}]));
  async function respond(event,send) {
    const {request,requestId}=event, url=new URL(request.url);
    const json=body=>send('Fetch.fulfillRequest',{requestId,responseCode:200,responseHeaders:[
      {name:'Content-Type',value:'application/json'},{name:'Access-Control-Allow-Origin',value:origin}],
      body:Buffer.from(JSON.stringify(body)).toString('base64')});
    const header=/^\/3\/tv\/(\d+)$/.exec(url.pathname);
    if(request.method==='GET' && url.hostname==='api.themoviedb.org' && header && Number(header[1])!==46) {
      const id=Number(header[1]);
      const future=id===45;
      return json({id,name:show(id).show,first_air_date:future?'2099-02-05':'2010-03-03',status:future?'Planned':'Ended',
        seasons:[{season_number:1,episode_count:3,name:'Season 1'}],
        last_episode_to_air:future?null:{season_number:1,episode_number:3,air_date:'2010-03-03'},
        next_episode_to_air:future?{season_number:1,episode_number:1,air_date:'2099-02-05'}:null,
        keywords:{results:[]},external_ids:{imdb_id:null}});
    }
    if(request.method==='GET' && url.hostname==='api.themoviedb.org' && url.pathname==='/3/tv/120/season/1') {
      return json({id:120,season_number:1,name:'Season 1',episodes:[1,2,3].map(i=>({
        id:12000+i,episode_number:i,name:'Episode '+i,air_date:'2010-03-03',runtime:29}))});
    }
    const match=/^\/3\/tv\/(\d+)\/watch\/providers$/.exec(url.pathname);
    if(request.method!=='GET'||url.hostname!=='api.themoviedb.org'||!match) return cloud.respond(event,send);
    assert.equal(new Headers(request.headers).get('authorization'),'Bearer fictional-offline-key');
    const id=Number(match[1]); reads.set(id,(reads.get(id)??0)+1);
    await gate.promise;
    const link='https://www.themoviedb.org/tv/'+id+'/watch?locale=US';
    const us=id===46?{link,rent:[rentals],buy:[rentals]}:
      {link,flatrate:[netflix,max,starz,extra],ads:[adPlan],rent:[rentals]};
    const ca={link:link.replace('US','CA'),free:[extra]};
    return json({id,results:{US:us,CA:ca}});
  }
  browser=await openChromium(profile,respond);
  await linkFixture(browser,origin,'/');
  await browser.evaluate('('+seedSchedules+')('+JSON.stringify(ids)+')');
  await browser.send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  await browser.navigate(origin+'/#/watchlist');
  await browser.waitFor('document.querySelectorAll(".watch-row-show").length === '+ids.length+' && !document.querySelector("[data-pending-schedule]")');
  await until(()=>reads.size>0,'first visible streaming lookup');
  assert.ok(!reads.has(119)&&reads.size<12,'offscreen offers do not delay the Watchlist: '+[...reads.keys()]);
  assert.equal(await browser.evaluate(query(row(47)+' .watch-row-detail')+'.textContent'),'3 aired episodes to watch',
    'the main page remains usable while its provider replies are paused');
  gate.resolve();
  const streaming=id=>row(id)+' .watch-row-streaming';
  const reveal=async id=>{
    const center=query(row(id))+'.scrollIntoView({block:"center",behavior:"instant"})';
    await browser.evaluate(center);
    await browser.waitFor(query(streaming(id)+' .watch-more-count')+'?.textContent === "+1"','grouped streaming links on '+id);
    // Nearby rows gain or lose height when their offers arrive. Bring the settled row
    // back into view before hit testing a small viewport.
    await browser.evaluate('(async()=>{'+center+'; await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));})()');
  };
  await reveal(45); await until(()=>reads.has(46),'rental-only lookup');
  assert.equal(await browser.evaluate('!!'+query(streaming(46))),false);
  assert.equal(await browser.evaluate(query(row(46)+' .watch-row-detail')+'.textContent'),'Schedule unavailable');
  assert.equal(await browser.evaluate(query(row(45)+' time')+'.dateTime'),'2099-02-05');
  assert.deepEqual(await browser.evaluate('Array.from('+query(streaming(45))+'.querySelectorAll(".watch-logo"),icon=>icon.title)'),['Netflix','HBO Max','STARZ']);
  assert.match(await browser.evaluate(query(streaming(45))+'.getAttribute("aria-label")'),/Broadcast 045.*Netflix, HBO Max, STARZ and 1 more/);
  assert.equal(reads.has(119),false,'initial viewport did not fetch the far end of a long list');

  for(const width of [1440,390,320]) {
    const mobile=width<700;
    await browser.send('Emulation.setDeviceMetricsOverride',{width,height:mobile?800:900,deviceScaleFactor:1,mobile});
    await browser.send('Emulation.setTouchEmulationEnabled',{enabled:mobile});
    for(const density of [false,true]) {
      const compact=query('.watch-density');
      if(await browser.evaluate(compact+'.getAttribute("aria-pressed")')!==String(density)) await browser.click('.watch-density');
      await browser.waitFor(compact+'.getAttribute("aria-pressed") === '+JSON.stringify(String(density)));
      for(const id of [45,47,120]) {
        await reveal(id);
        const layout=await browser.evaluate('('+rowGeometry+')('+JSON.stringify(row(id))+')');
        assert.ok(layout.fits,'fits at '+width+' compact='+density+' row='+id+' '+JSON.stringify(layout));
        assert.ok(layout.sameLine,'offers align beside the status at '+width+' compact='+density+' row='+id+' '+JSON.stringify(layout));
        assert.deepEqual(layout.targets,[true,true,true],'show, streaming and removal retain separate targets at '+
          width+' compact='+density+' row='+id+' '+JSON.stringify(layout));
        assert.equal(layout.progress,id===120?'1/3':null);
      }
    }
  }
  await reveal(120);
  const more=await browser.evaluate(query(row(120)) + '.innerText');
  assert.match(more,/1 of 3 aired episodes/); assert.match(more,/2 left/);
  // An explicit sort gives this browser entry a saved visit, even in older releases.
  await browser.evaluate(`(() => {
    const sort=document.querySelector('[data-section="more-to-watch"] select');
    sort.value='title';sort.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await browser.waitFor('Boolean(history.state?.csvtvVisit)','Watchlist visit saved');
  for (const compact of [false,true]) {
    const hash=compact?'#/watchlist/more-to-watch':'#/watchlist';
    if (compact) {
      await browser.navigate(origin+'/'+hash);
      await browser.waitFor('document.activeElement === document.querySelector("[data-section=more-to-watch] h2")',
        'a fresh More to watch link opens at its section');
    }
    if (await browser.evaluate(query('.watch-density')+'.getAttribute("aria-pressed")')!==String(compact)) await browser.click('.watch-density');
    await browser.waitFor(query('.watch-density')+'.getAttribute("aria-pressed") === '+JSON.stringify(String(compact)));
    const id=96, target=row(id);
    await reveal(id);
    const before=await browser.evaluate(query(target)+'.getBoundingClientRect().top');
    assert.ok(await browser.evaluate('scrollY > innerHeight*2'),'return test starts well down the Watchlist');
    await browser.click(streaming(id));
    await browser.waitFor('location.hash === "#/show/96/watch" && document.querySelector("[data-offer=flatrate]")');
    if (!compact) {
      // Hold the read long enough for a visible frame on return. A warm route once
      // emptied the panel here for the duration of this IndexedDB operation.
      await browser.evaluate('('+holdNextVisitRead.toString()+')()');
      await browser.click('.phone-back');
      await browser.waitFor('window.visitReadHeld === true','saved Watchlist visit is loading');
      const content=await browser.evaluate(`(async()=>{
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const region=document.querySelector('#screen'),heading=region.querySelector('h1');
        if (!heading) return region.innerText.trim() || '(empty)';
        const r=heading.getBoundingClientRect();return r.bottom>0 && r.top<innerHeight ? heading.textContent : '(outside viewport)';
      })()`);
      await browser.evaluate('window.releaseVisitRead()');
      assert.equal(content,'Watchlist','Watchlist paints a heading while its saved visit is delayed');
    } else await browser.evaluate('history.back()');
    await browser.waitFor('location.hash === '+JSON.stringify(hash)+' && !document.querySelector("[data-pending-schedule]") && !!'+query(target));
    await browser.waitFor('Math.abs('+query(target)+'.getBoundingClientRect().top - ('+before+')) <= 8',
      'the same show returns at its previous vertical position ('+(compact?'Compact':'regular')+' view)');
    await browser.waitFor(query(streaming(id)+' .watch-more-count')+'?.textContent === "+1"','restored row finishes painting its offers');
    const geometry=await browser.evaluate('('+rowGeometry+')('+JSON.stringify(target)+')');
    assert.deepEqual(geometry.targets,[true,true,true],'the restored row is visible and touchable');
  }
  await browser.click('.phone-nav a[href="#/home"]');
  await browser.waitFor('location.hash === "#/home" && !!document.querySelector("#screen h1")');
  await browser.click('.phone-nav a[href="#/watchlist"]');
  await browser.waitFor('location.hash === "#/watchlist" && !!'+query(row(45))+' && !document.querySelector("[data-pending-schedule]")');
  assert.ok(await browser.evaluate('scrollY < 2'),'a fresh Watchlist navigation starts at the top');
  await reveal(45);
  await browser.evaluate(query(row(45)+' .watch-row-show')+'.focus()');
  await browser.press('Tab');
  assert.ok(await browser.evaluate(query(streaming(45))+'===document.activeElement'),'Tab from the show reaches its availability');
  await browser.press('Enter');
  await browser.waitFor('location.hash === "#/show/45/watch" && document.querySelector("[data-offer=flatrate]")');
  assert.ok(await browser.evaluate('document.querySelector("[data-offer=rent]").innerText.includes("Weekend Rental")'));
  await browser.evaluate(`(() => {
    const field=document.querySelector('select[aria-label="Watch region"]');
    field.value='CA'; field.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await browser.waitFor('document.querySelector("[data-offer=free]")?.innerText.includes("Lantern Plus")');
  const back=await browser.evaluate(`(() => {const el=[...document.querySelectorAll('button,a')].find(el=>el.getClientRects().length &&
    (el.textContent.trim()==='Back'||el.getAttribute('aria-label')==='Back')); if(el) el.focus(); return !!el;})()`);
  assert.ok(back); await browser.press('Enter');
  await browser.waitFor('location.hash === "#/watchlist" && !!document.querySelector(".watch-row-show")','Back returns to Watchlist');
  await browser.evaluate(query(row(45))+'.scrollIntoView({block:"center",behavior:"instant"})');
  await browser.waitFor(query(streaming(45)+' .watch-logo')+'?.title === "Lantern Plus" && '+
    query(streaming(46)+' .watch-logo')+'?.title === "Lantern Plus"','return uses the newly selected region, including its free-only offer');
  assert.equal(await browser.evaluate('!!'+query(streaming(45)+' .watch-more-count')),false);
  const point=await browser.evaluate('('+rowGeometry+')('+JSON.stringify(row(45))+').remove');
  await browser.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});
  await browser.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await browser.waitFor('!'+query(row(45))+' && location.hash === "#/watchlist"','touching the remove target only removes the selected show');
  assert.ok(await browser.evaluate('!!'+query(row(47))));
  assert.ok([...reads.values()].every(count=>count===1),'resizing, scrolling, repainting and Back reuse cached offers');
});

async function holdNextVisitRead() {
  const {DeviceStore}=await import('/storage.js');
  const original=DeviceStore.prototype.navigationVisit;
  DeviceStore.prototype.navigationVisit=async function(...args) {
    DeviceStore.prototype.navigationVisit=original;
    window.visitReadHeld=true;
    await new Promise(resolve=>{window.releaseVisitRead=resolve});
    return original.apply(this,args);
  };
}

function rowGeometry(selector) {
  const row=document.querySelector(selector), show=row.querySelector('.watch-row-show'), stream=row.querySelector('.watch-row-streaming');
  const status=row.querySelector('.watch-row-detail'), remove=row.querySelector('button'), bar=row.querySelector('progress');
  const r=row.getBoundingClientRect(), t=show.getBoundingClientRect(), s=status.getBoundingClientRect(), p=stream.getBoundingClientRect();
  function center(el) { const rect=el.getBoundingClientRect(); return {x:rect.left+rect.width/2,y:rect.top+rect.height/2}; }
  function hits(el) { const {x,y}=center(el);return el.contains(document.elementFromPoint(x,y)); }
  return {fits:document.documentElement.scrollWidth<=innerWidth && p.width>0 && p.right<=r.right+1 && s.left>=r.left-1,
    sameLine:t.bottom<=s.top+2 && p.left>=s.right-1 && Math.min(s.bottom,p.bottom)>Math.max(s.top,p.top),
    targets:[hits(show),hits(stream),hits(remove)],progress:bar?bar.value+'/'+bar.max:null,remove:center(remove),
    titleBottom:t.bottom,detail:[s.left,s.top,s.right,s.bottom],stream:[p.left,p.top,p.right,p.bottom]};
}
