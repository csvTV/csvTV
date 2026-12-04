import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createRelease} from '../package-release.mjs';
import {readCsv,writeCsv} from '../dist/csv.js';
import {openChromium} from './offline-chromium.mjs';
import {linkFixture,offlineProviders} from './offline-providers.mjs';
import {listen,stop} from './offline-site.mjs';
import {releaseServer,unpack} from './release-site.mjs';

test('A caught-up show returns for an announced season and moves to More to watch when it airs', {timeout:150000}, async t => {
  const {bytes} = await createRelease(new URL('../dist/',import.meta.url));
  const server = releaseServer(await unpack(bytes)), origin = 'http://127.0.0.1:'+await listen(server);
  const directory = await mkdtemp(join(tmpdir(),'csvtv-started-show-'));
  const cloud = offlineProviders(origin), show = {show_id:45,show:'The Listening House'};
  const watched = [1,2].map(n => ({...show,season:1,episode:n,episode_id:45010+n,title:'Recording '+n,times_watched:n}));
  const ratings = [{...show,rating:8}];
  await cloud.settings({tmdb_key:'fictional-offline-key'});
  await cloud.upload('watched.csv',writeCsv('watched',watched));
  await cloud.upload('ratings.csv',writeCsv('ratings',ratings));
  const personalLists = ['Favorites','Weekend viewing'].map(list=>({...show,list}));
  await cloud.upload('lists.csv',writeCsv('lists',[...personalLists,{...show,list:'Following upcoming'}]));

  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally { await stop(server); await rm(directory,{recursive:true,force:true,maxRetries:6,retryDelay:150}); }
  });
  const visit = route => browser.navigate(origin+'/#/'+route);
  const synced = 'document.querySelector(".sync-state")?.dataset.synced === "true"';
  async function signIn(profile,respond) {
    browser = await openChromium(join(directory,profile),respond);
    await linkFixture(browser,origin,'/');
    await visit('settings'); await browser.waitFor(synced);
  }
  const premiere = '2099-10-01';
  async function checkQueues(expected) {
    const upcoming = expected === 'upcoming' ? ['#/show/45'] : [];
    const more = expected === 'more' ? ['#/show/45'] : [];
    await visit('watchlist');
    const lead = 'document.querySelector(\'[data-section="more-to-watch"] .watch-lead\')?.textContent';
    await browser.waitFor(lead+' && '+lead+' !== "Loading…"');
    const ids = selector => browser.evaluate('Array.from(document.querySelectorAll('+JSON.stringify(selector)+'),a=>a.hash)');
    assert.deepEqual(await ids('.watchlist-screen [data-section="upcoming"] .watch-row-show'),upcoming);
    assert.deepEqual(await ids('.watchlist-screen [data-section="available"] .watch-row-show,.watchlist-screen [data-pending-schedule] a'),[]);
    assert.deepEqual(await ids('[data-section="more-to-watch"] .watch-row-show'),more);
    if (upcoming.length) assert.equal(await browser.evaluate('document.querySelector("[data-section=upcoming] time")?.dateTime'),premiere);
    if (more.length) assert.equal(await browser.evaluate('document.querySelector(".more-watch-rows .watch-row-end").textContent'),'1 left');
    await visit('home');
    await browser.waitFor('document.querySelector("[data-more-count]")?.textContent === '+JSON.stringify(more.length?'1 show':'0 shows')+
      ' && document.querySelector("[data-watchlist-count]")?.textContent === '+JSON.stringify(upcoming.length?'1 show':'0 shows'));
    assert.deepEqual(await ids('[data-home-watchlist] a'),upcoming);
    assert.deepEqual(await ids('[data-more] a'),more);
  }
  await signIn('one-season',cloud.respond);
  await visit('show/45');
  await browser.waitFor('document.querySelector(".show-actions .primary")?.textContent === "Watched again"');
  await checkQueues('none');
  await browser.close(); browser = undefined;

  // Earlier versions could remove the Watchlist membership after the first watch.
  await cloud.upload('lists.csv',writeCsv('lists',personalLists));
  function providerWithNewSeason(aired) {
    const air_date = aired ? '2021-10-01' : premiere;
    const detail = {season_number:2,name:'Season 2',episodes:[{id:45021,episode_number:1,name:'New broadcast',air_date,runtime:30}]};
    return async (params,send) => {
      const {request,requestId} = params, url = new URL(request.url);
      if (request.method === 'GET' && url.pathname === '/3/tv/45/season/2') {
        return send('Fetch.fulfillRequest',{requestId,responseCode:200,
          responseHeaders:[{name:'Access-Control-Allow-Origin',value:origin},{name:'Content-Type',value:'application/json'}],
          body:Buffer.from(JSON.stringify(detail)).toString('base64')});
      }
      return cloud.respond(params,async (command,reply) => {
        if (request.method === 'GET' && url.pathname === '/3/tv/45') {
          const header = JSON.parse(Buffer.from(reply.body,'base64'));
          header.status = aired ? 'Ended' : 'Returning Series';
          header.seasons.push({season_number:2,name:detail.name,episode_count:1,air_date});
          if (aired) header.last_episode_to_air = {season_number:2,episode_number:1,air_date};
          if (url.searchParams.get('append_to_response')?.split(',').includes('season/2')) header['season/2'] = detail;
          reply = {...reply,body:Buffer.from(JSON.stringify(header)).toString('base64')};
        }
        return send(command,reply);
      });
    };
  }
  await signIn('announced',providerWithNewSeason(false));
  await visit('show/45');
  await browser.waitFor('document.querySelector(".show-actions .primary")?.textContent === "Watched again"');
  await checkQueues('upcoming');
  async function hideReturn() {
    await visit('watchlist');
    await browser.click('[data-watchlist-remove="45"]');
    await browser.waitFor('!document.querySelector(\'[data-section="upcoming"] .watch-row-show\') && document.querySelector(".undo-bar:not([hidden]) [data-undo]")');
  }
  await hideReturn();
  await browser.click('.undo-bar [data-undo]');
  await browser.waitFor('document.querySelector(\'[data-section="upcoming"] .watch-row-show\')');
  await checkQueues('upcoming');
  await hideReturn();
  await visit('settings'); await browser.waitFor(synced);
  const remote = name => readCsv(name,cloud.files.get('/'+name+'.csv').bytes).rows;
  assert.ok(remote('lists').some(row=>row.show_id===45 && row.list==='Hidden from upcoming'));
  await browser.close(); browser = undefined;
  await signIn('opted-out',providerWithNewSeason(false));
  await visit('show/45');
  await browser.waitFor('document.querySelector(".show-actions .primary")?.textContent === "Watched again"');
  await checkQueues('none');
  await browser.close(); browser = undefined;

  await signIn('two-seasons',providerWithNewSeason(true));
  await visit('show/45/season/2');
  await browser.waitFor('document.querySelector(".episode-name")?.textContent === "New broadcast"');
  await visit('show/45');
  await browser.waitFor('document.querySelector(".show-actions .primary")?.textContent === "Finish"');
  assert.equal(await browser.evaluate('!!document.querySelector(".show-watchlist")'),false);
  await checkQueues('more');
  await visit('show/45'); await browser.click('.show-actions .primary');
  await browser.waitFor('document.querySelector(".show-actions .primary")?.textContent === "Watched again"');
  await checkQueues('none');
  await visit('settings'); await browser.waitFor(synced);
  assert.deepEqual(remote('watched'),[...watched,{...show,season:2,episode:1,episode_id:45021,title:'New broadcast',times_watched:1}]);
  assert.deepEqual(remote('ratings'),ratings);
  for (const list of ['Favorites','Weekend viewing']) assert.ok(remote('lists').some(row=>row.show_id===45 && row.list===list));
});
