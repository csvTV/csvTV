import assert from 'node:assert/strict';
import test from 'node:test';
import { TmdbError, tmdbResourceKey } from '../src/tmdb-client.ts';
import { normalizeTmdb } from '../src/tmdb-data.ts';
import { TmdbService } from '../src/tmdb-service.ts';
import { groupedWatchProviders, providerLogoUrl, streamingProviders, watchProviderArtwork } from '../src/watch-providers.ts';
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

test('direct plans and channels share one brand while preserving restricted direct or reseller tiers', () => {
  const offers = region({flatrate:[
    offer(2303,'Paramount Plus Premium',4), offer(2616,'Paramount Plus Essential',2),
    offer(9501,'Silver TV',1), offer(9502,'Paramount Plus Amazon Channel',9),
  ]});
  const [paramount] = streamingProviders(offers);
  assert.deepEqual(ids(streamingProviders(offers)),[2616,9501]);
  assert.equal(paramount.name,'Paramount+');
  assert.deepEqual(paramount.plans,['Paramount Plus Essential','Paramount Plus Premium']);
  assert.deepEqual(paramount.routes,['Prime Video Channels']);
  assert.deepEqual(paramount.routePlans,{});
  assert.deepEqual(ids(offers.flatrate),[2616,2303,9501,9502]);
  const newIds = region({flatrate:[offer(9702,'Paramount+ Essential',0),offer(9701,'Paramount+',8),offer(9703,'Paramount+ Apple TV Channel',1)]});
  assert.deepEqual(ids(streamingProviders(newIds)),[9701]);
  assert.deepEqual(streamingProviders(newIds)[0].plans,[]);
  const restricted = streamingProviders(region({flatrate:[
    offer(9702,'Paramount+ Essential'), offer(9704,'Peacock Premium Plus Amazon Channel'),
    offer(9705,'Peacock Apple TV channel'),
  ]}));
  assert.deepEqual(restricted.find(p=>p.id===9702).plans,['Paramount+ Essential']);
  const peacock = restricted.find(p=>p.name==='Peacock');
  assert.equal(peacock.direct,false);
  assert.deepEqual(peacock.plans,[]);
  assert.deepEqual(peacock.routePlans,{'Prime Video Channels':['Peacock Premium Plus']});
  assert.deepEqual(peacock.routes,['Prime Video Channels','Apple TV Channels']);
});

test('one distinct service per preview slot, with the actual subscription routes for this country', () => {
  const data = {flatrate:[
    offer(8,'Netflix',1), offer(1825,'HBO Max Amazon Channel',2),
    offer(43,'Starz',3), offer(1794,'Starz Amazon Channel'), offer(1855,'Starz Apple TV channel'), offer(634,'Starz Roku Premium Channel'),
    offer(289,'Cinemax Amazon Channel'),offer(2061,'Cinemax Apple TV channel'),
  ]};
  const regions = normalizeTmdb(resource,{id:240,results:{US:data,CA:{flatrate:[
    {...offer(1899,'HBO Max'),logo_path:'/hbo.jpg'},
  ]}}});
  const cached = JSON.parse(JSON.stringify(regions));
  const art = watchProviderArtwork(cached);
  const preview = streamingProviders(cached.US,art);
  assert.deepEqual(preview.map(p=>p.name),['Netflix','HBO Max','STARZ','Cinemax']);
  assert.deepEqual(preview.map(p=>p.direct),[true,false,true,false]);
  assert.deepEqual(preview.map(p=>p.routes),[[],['Prime Video Channels'],['Prime Video Channels','Apple TV Channels','Roku Premium'],
    ['Prime Video Channels','Apple TV Channels']]);
  assert.equal(preview[1].logoPath,'/hbo.jpg');
  assert.equal(preview[3].logoPath,null,'Storefront artwork cannot represent an unknown brand logo');
  assert.deepEqual(groupedWatchProviders(cached.US.flatrate,art),preview);
  assert.deepEqual(streamingProviders(cached.CA,art).map(p=>[p.name,p.direct,p.routes]),[['HBO Max',true,[]]]);
  assert.deepEqual(cached,regions,'Existing raw caches are read unchanged');
});

test('channel identity recognizes explicit storefronts, retains Unicode names and keeps other services distinct', () => {
  const source = ['Arthaus+','Amazon Arthaus Channel','Arthaus+ Apple TV channel','HBO Max on U-Next','Filmtastic bei Canal+',
    'Outside TV Features Amzon Channel','Outside TV Features','Channel 4','The Roku Channel','Prime Video',
    'Apple TV Amazon Channel','Apple TV Store','MGM','MGM Plus Roku Premium Channel','MGM+ Amazon Channel',
    '灯台 Amazon Channel','灯台','山川 Amazon Channel'];
  const grouped = groupedWatchProviders(region({flatrate:source.map((s,i)=>offer(9800+i,s))}).flatrate);
  const byName = name=>grouped.find(p=>p.name===name);
  assert.equal(grouped.length,13);
  assert.deepEqual(byName('Arthaus+').routes,['Prime Video Channels','Apple TV Channels']);
  assert.deepEqual(byName('Outside TV Features').routes,['Prime Video Channels']);
  assert.equal(byName('Outside TV Features').direct,true);
  assert.deepEqual(byName('灯台').routes,['Prime Video Channels']);
  assert.equal(byName('灯台').direct,true);
  assert.equal(byName('山川').direct,false);
  for (const direct of ['Channel 4','The Roku Channel','Amazon Prime Video','Apple TV Store','MGM']) assert.deepEqual(byName(direct).routes,[]);
  for (const [name,routes] of [['HBO Max',['U-Next']],['Filmtastic',['Canal+']],['Apple TV',['Prime Video Channels']],
    ['MGM+',['Prime Video Channels','Roku Premium']]]) {
    assert.equal(byName(name).direct,false);
    assert.deepEqual(byName(name).routes,routes);
  }
});

test('a channel-only service uses its own independently corroborated logo, including after a cache reopen', () => {
  const logo = (id,name,path)=>({...offer(id,name),logo_path:path});
  const us = {flatrate:[
    logo(289,'Cinemax Amazon Channel','/cinemax.jpg'),logo(2061,'Cinemax Apple TV channel','/cinemax.jpg'),
    logo(9500,'Lightship Amzon Channel','/store.jpg'),logo(9501,'Lightship Roku Premium Channel','/store.jpg'),
    logo(9502,'Skyward Amazon Channel','/shared.jpg'),logo(9503,'Skyward Apple TV channel','/shared.jpg'),
    logo(9504,'Eastfield Amazon Channel','/shared.jpg'),
    logo(9505,'Orchid Amazon Channel','/orchid.jpg'),logo(9506,'Orchid Amazon Channel','/orchid.jpg'),
    logo(9507,'Northern Arc Amazon Channel','/distributor.jpg'),logo(9508,'Northern Arc Apple TV channel','/distributor.jpg'),
  ]};
  const results = {US:us,CA:{buy:[logo(9510,'Apple TV Store','/store.jpg')],flatrate:[
    logo(9511,'Northern Arc','/brand.jpg'),logo(9505,'Orchid Amazon Channel','/orchid.jpg'),
  ]}};
  const regions = JSON.parse(JSON.stringify(normalizeTmdb(resource,{id:240,results})));
  const art = watchProviderArtwork(regions);
  const services = new Map(streamingProviders(regions.US,art).map(p=>[p.name,p]));
  assert.equal(services.get('Cinemax').logoPath,'/cinemax.jpg');
  assert.equal(services.get('Lightship').logoPath,null,'A store uses the same image elsewhere');
  assert.equal(services.get('Skyward').logoPath,null,'Another channel brand uses the file');
  assert.equal(services.get('Orchid').logoPath,null,'Repeated rows from the same storefront are only one source');
  assert.equal(services.get('Northern Arc').logoPath,'/brand.jpg','Direct brand artwork takes precedence');
  assert.ok([...services.values()].every(p=>!p.direct));
});

test('separate offer types retain their own eligibility and a rental cannot enter the preview', () => {
  const rows = region({flatrate:[offer(9501,'Signal Bay Amazon Channel')],free:[offer(9502,'Signal Bay')],
    ads:[offer(9503,'Signal Bay Apple TV channel')],rent:[offer(9504,'Film Store')],buy:[offer(9505,'Other Store')]});
  const grouped = key=>groupedWatchProviders(rows[key]).map(p=>[p.name,p.direct,p.routes]);
  assert.deepEqual(grouped('flatrate'),[['Signal Bay',false,['Prime Video Channels']]]);
  assert.deepEqual(grouped('free'),[['Signal Bay',true,[]]]);
  assert.deepEqual(grouped('ads'),[['Signal Bay',false,['Apple TV Channels']]]);
  assert.deepEqual(streamingProviders(rows).map(p=>p.name),['Signal Bay']);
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
