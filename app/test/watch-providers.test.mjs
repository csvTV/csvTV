import assert from 'node:assert/strict';
import test from 'node:test';
import { TmdbError, tmdbResourceKey } from '../src/tmdb-client.ts';
import { normalizeTmdb } from '../src/tmdb-data.ts';
import { TmdbService } from '../src/tmdb-service.ts';
import { providerLogoUrl, streamingProviders } from '../src/watch-providers.ts';
import { watchAvailability } from '../src/where-to-watch.ts';

const resource = {kind:'watch-providers', id:240};
const offer = (provider_id, provider_name, display_priority = 0) => ({
  provider_id, provider_name, display_priority, logo_path:'/fictional-logo.jpg',
});
const region = data => normalizeTmdb(resource, {id:240, results:{US:data}}).US;
const ids = providers => providers.map(provider => provider.id);

test('preview ranks actual streaming services, deduplicates plans, and excludes rental and purchase', () => {
  const offers = region({
    flatrate:[offer(9501,'Silver TV'),offer(8,'Netflix',7),offer(119,'Prime Video',2),offer(15,'Hulu',4),
      offer(1796,'Netflix Standard with Ads',1),offer(9501,'Silver TV')],
    ads:[offer(2100,'Prime Video with Ads'),offer(9501,'Silver TV')],
    free:[offer(9502,'Bright TV'),offer(9510,'Orchid Amazon Channel')],
    rent:[offer(9600,'Orchid Store')], buy:[offer(9600,'Orchid Store')],
  });
  const preview = ids(streamingProviders(offers));
  assert.deepEqual(preview,[119,15,8,9502,9510,9501]);
  assert.deepEqual(ids(offers.flatrate),[1796,119,15,8,9501]);
  assert.deepEqual(ids(offers.ads),[2100,9501]);
  assert.deepEqual(ids(offers.rent),[9600]);
  assert.deepEqual(ids(offers.buy),[9600]);
  assert.deepEqual(streamingProviders(undefined),[]);
  assert.deepEqual(streamingProviders(region({buy:[offer(9600,'Orchid Store')]})),[]);
  assert.deepEqual(ids(streamingProviders(region({ads:[offer(1796,'Netflix Standard with Ads')]}))),[1796]);
  assert.deepEqual(ids(streamingProviders(region({flatrate:[offer(386,'Peacock Premium'),offer(387,'Peacock Premium Plus')]}))),[386]);
});

test('current Paramount plans and equivalent regional labels count once; paid add-on channels remain separate', () => {
  const offers = region({flatrate:[
    offer(2303,'Paramount Plus Premium',4), offer(2616,'Paramount Plus Essential',2),
    offer(9501,'Silver TV',1), offer(9502,'Paramount Plus Amazon Channel',9),
  ]});
  assert.deepEqual(ids(streamingProviders(offers)),[2616,9501,9502]);
  assert.deepEqual(ids(offers.flatrate),[2616,2303,9501,9502]);
  const newIds = region({flatrate:[offer(9702,'Paramount+ Essential',0),offer(9701,'Paramount+',8),offer(9703,'Paramount+ Apple TV Channel',1)]});
  assert.deepEqual(ids(streamingProviders(newIds)),[9701,9703]);
  assert.deepEqual(streamingProviders(region({flatrate:[offer(9702,'Paramount+ Essential')]})).map(p=>p.name),['Paramount+ Essential']);
});

test('regional data accepts only the requested show, TMDB watch destination and TMDB image paths', () => {
  assert.equal(tmdbResourceKey(resource),'tv/240/watch/providers');
  assert.throws(() => tmdbResourceKey({...resource,id:-1}));
  const offers = region({flatrate:[{...offer(9501,'Silver TV'),logo_path:'/missing/fictional.jpg'}],
    link:'https://www.themoviedb.org/tv/240-fictional-show/watch?locale=US&extra=none'});
  assert.equal(offers.link,'https://www.themoviedb.org/tv/240/watch?locale=US');
  assert.equal(offers.flatrate[0].logoPath,null);
  assert.equal(providerLogoUrl('/fictional-logo.jpg'),'https://image.tmdb.org/t/p/w92/fictional-logo.jpg');
  for (const path of [null,'//other.example/icon.jpg','/folder/icon.jpg','/icon.jpg?x=1','/unsupported.svg']) {
    assert.equal(providerLogoUrl(path),null);
  }
  for (const link of ['https://example.com/tv/240/watch?locale=US','https://www.themoviedb.org/tv/241/watch?locale=US',
    'https://www.themoviedb.org/tv/240/watch?locale=GB','http://www.themoviedb.org/tv/240/watch?locale=US',
    'https://www.themoviedb.org/tv/240/watch/other','broken']) assert.equal(region({link}).link,null);
  assert.throws(() => normalizeTmdb(resource,{id:241,results:{}}));
  assert.throws(() => normalizeTmdb(resource,{id:240,results:[]}));
  assert.throws(() => region({flatrate:{}}));
  assert.throws(() => region({flatrate:[{provider_id:42}]}));
  assert.deepEqual(normalizeTmdb(resource,{id:240,results:{}}),{});
});

test('full page, region changes, empty results and offline reopen reuse the regional cache', async () => {
  let now = Date.UTC(2026,0,10), online = true, calls = 0, broken = false;
  const entries = new Map();
  const authority = {generation:1n,token:'fictional-test',refused:null};
  const store = {role:'writer',tmdbState:async()=>authority,currentTmdbGeneration:async generation=>generation===1n,
    tmdbEntry:async key=>entries.get(key), writeTmdb:async (_generation,change,_now,active)=>{
      assert.ok(active()); for (const [key, entry] of Object.entries(change.entries)) entries.set(key,entry); return true;
    }};
  const client = {async request(request) {
    calls++;
    if (broken) throw new TmdbError('unreachable');
    return {id:request.id,results:request.id === 240 ? {US:{ads:[offer(9501,'Silver TV')]},GB:{}} : {}};
  }};
  const open = () => new TmdbService(store, client, {now:()=>now,online:()=>online,visible:()=>true});
  const service = open();
  const first = await Promise.all([service.view(resource),service.view(resource)]);
  assert.equal(calls,1);
  assert.equal(first[0].fetchedAt,now);
  assert.deepEqual(ids(first[0].value.US.ads),[9501]);
  now += 86_400_000 - 1;
  assert.deepEqual((await service.view(resource)).value.GB.buy,[]);
  assert.equal(calls,1);
  now += 1; broken = true;
  let painted;
  const stale = await service.view(resource,cached=>{painted = cached.value;});
  assert.deepEqual(painted,first[0].value);
  assert.deepEqual(stale.value,painted);
  assert.equal(stale.reason,'unavailable');
  assert.equal(calls,2);
  online = false;
  const offline = await open().view(resource);
  assert.deepEqual(offline.value,first[0].value);
  assert.equal(offline.reason,'offline');
  assert.equal((await open().view({...resource,id:241})).status,'offline');
  assert.equal(calls,2);
  online = true; broken = false;
  assert.deepEqual((await service.view({...resource,id:241})).value,{});
  assert.deepEqual((await open().view({...resource,id:241})).value,{});
  assert.equal(calls,3);
});

test('open screens renew at cache age, honor cooldowns, and follow a writer filling or clearing availability', async () => {
  const day = 86_400_000;
  const fetchedAt = Date.UTC(2026,0,8,23,59);
  let now = fetchedAt + 3_600_000, calls = 0, country = 'US';
  let response = {status:'ready',value:{US:{}},fetchedAt};
  const store = {role:'writer',providerCacheGeneration:0};
  const access = {generation:1n,status:'ready'}, paints = [];
  const ctx = {watchRegion:async()=>country,service:{store,environment:{now:()=>now,online:()=>true},
    keyStatus:async()=>access,view:async()=>{ calls++; return response; }}};
  const source = watchAvailability(ctx,240,(region,view)=>paints.push([region,view]));
  await source.refresh();
  country = 'GB';
  now = fetchedAt + day - 1;
  await source.refresh();
  assert.equal(calls,1);
  assert.deepEqual(paints.at(-1),['GB',response]);
  now++;
  response = {status:'cached',reason:'unavailable',value:{US:{}},fetchedAt,retryAt:now + 90_000};
  await source.refresh();
  await source.refresh();
  now += 89_999;
  await source.refresh();
  assert.equal(calls,2);
  now++;
  response = {status:'ready',value:{US:{}},fetchedAt:now};
  await source.refresh();
  assert.equal(calls,3);
  now -= day;
  await source.refresh();
  assert.equal(calls,4,'Clock rollback requires checking the retained entry');
  store.providerCacheGeneration++;
  await source.refresh();
  assert.equal(calls,5,'Cache reset bypasses the in-memory freshness deadline');
  store.role = 'reader';
  response = {status:'cached',reason:'read-only',value:{GB:{}}};
  await source.refresh();
  assert.deepEqual(paints.at(-1),['GB',response]);
  response = {status:'read-only',reason:'read-only',value:null};
  await source.refresh();
  assert.deepEqual(paints.at(-1),['GB',response]);
  source.dispose();
});
