import { routeHref } from './navigation.ts';
import { poster } from './poster.ts';
import type { Screen, ScreenContext } from './screen-context.ts';
import { recordedShowTitle } from './shows.ts';
import type { MetadataView } from './tmdb-service.ts';
import { renderTmdbState } from './tmdb-settings.ts';
import { groupedWatchProviders, providerLogoUrl, streamingProviders, watchProviderArtwork, watchProviderFreshMs,
  watchProviderLink, type GroupedWatchProvider, type WatchProvider, type WatchRegionOffers } from './watch-providers.ts';
import { watchRegionCodes, watchRegionName } from './watch-regions.ts';

type Listing = MetadataView<'watch-providers'>;
type KeyStatus = Awaited<ReturnType<ScreenContext['service']['keyStatus']>>;
const groups = [
  ['flatrate','Subscription'], ['free','Free'], ['ads','Free with ads'], ['rent','Rent'], ['buy','Buy'],
] as const;

/** Keep cached offers visible during renewal. A change of region only selects another
 * part of the same response; it never needs another TMDB request. */
export function watchAvailability(ctx: ScreenContext, id: number, render: (region: string, listing?: Listing) => void) {
  let closed = false, request = 0, reading = 0, signature = '', region = '';
  let checkedAt = 0, checkAgainAt = 0;
  let listing: Listing | undefined, pending: Promise<void> | undefined;
  const paint = () => { if (!closed && region) render(region, listing); };
  function select(code: string) {
    if (region !== code) { region = code; paint(); }
  }
  return {
    select(code: string) { ++reading; select(code); },
    async refresh(key?: KeyStatus, force = false, localRegion?: string) {
      const ticket = ++reading;
      const [code, access] = await Promise.all([localRegion ?? ctx.watchRegion(), key ?? ctx.service.keyStatus()]);
      if (closed || ticket !== reading) return;
      const {service} = ctx;
      const online = service.environment.online(), now = service.environment.now();
      const next = [access.generation, access.status, service.store.role, service.store.providerCacheGeneration, online].join('/');
      const canFetch = access.status === 'ready' && service.store.role === 'writer' && online;
      select(code);
      if (next === signature && pending) return pending;
      // A reader follows the writer's cache fills and deletions. Its view() only reads
      // local metadata. A writer waits for the exact expiry time or an explicit retry.
      if (next === signature && !force && canFetch && now >= checkedAt && now < checkAgainAt) return;
      signature = next;
      const current = ++request;
      checkedAt = now;
      checkAgainAt = now + 60_000;
      pending = service.view({kind:'watch-providers',id}, cached => {
        if (!closed && current === request && cached.value) {
          listing = {value:cached.value,status:'cached',fetchedAt:cached.fetchedAt}; paint();
        }
      }).then(result => {
        if (closed || current !== request) return;
        listing = result;
        checkedAt = service.environment.now();
        checkAgainAt = result.status === 'ready' && result.fetchedAt !== undefined ? result.fetchedAt + watchProviderFreshMs
          : Math.max(checkedAt + 60_000, result.retryAt ?? 0);
        paint();
      }).catch(error => {
        if (!closed && current === request) throw error;
      }).finally(() => { if (current === request) pending = undefined; });
      return pending;
    },
    dispose() { closed = true; },
  };
}

function logo(doc: Document, provider: WatchProvider) {
  const frame = doc.createElement('span');
  frame.className = 'watch-logo';
  frame.title = provider.name;
  frame.setAttribute('aria-hidden','true');
  const fallback = () => { frame.textContent = Array.from(provider.name)[0] ?? '·'; };
  const url = providerLogoUrl(provider.logoPath);
  if (!url) fallback();
  else {
    const image = doc.createElement('img');
    image.alt = '';
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    image.addEventListener('error',fallback,{once:true});
    image.src = url;
    frame.append(image);
  }
  return frame;
}

export function showStreamingLink(doc: Document, ctx: ScreenContext, id: number) {
  const link = doc.createElement('a');
  const destination = {page:'where-to-watch' as const,id};
  link.href = routeHref(destination);
  link.className = 'show-streaming';
  link.dataset.focus = 'where-to-watch';
  link.textContent = 'Where to watch';
  link.onclick = event => {
    if (event.button || event.ctrlKey || event.shiftKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    ctx.go(destination);
  };
  let previous = '';
  const source = watchAvailability(ctx,id,(region,view) => {
    const availability = view?.value ?? undefined;
    const providers = streamingProviders(availability?.[region],watchProviderArtwork(availability)), first = providers.slice(0,3);
    const label = 'Where to watch in ' + watchRegionName(region) +
      (first.length ? ': ' + first.map(item=>item.name).join(', ') : '') +
      (providers.length > 3 ? ' and ' + (providers.length - 3) + ' more' : '');
    const signature = JSON.stringify([label,first.map(item=>item.logoPath)]);
    if (signature === previous) return;
    previous = signature;
    link.title = label + ' · Availability data from JustWatch';
    link.setAttribute('aria-label',label);
    if (!first.length) { link.textContent = 'Where to watch'; return; }
    link.replaceChildren(...first.map(item=>logo(doc,item)));
    if (providers.length > first.length) {
      const more = doc.createElement('span');
      more.className = 'watch-more-count';
      more.textContent = '+' + (providers.length - first.length);
      link.append(more);
    }
  });
  return {link, refresh:source.refresh, dispose:source.dispose};
}

const listNames = new Intl.ListFormat('en',{type:'conjunction'});

function accessDescription(provider: GroupedWatchProvider): string {
  const {direct, plans, routes, routePlans} = provider;
  const storefronts = listNames.format(routes.map(route => {
    const availablePlans = routePlans[route];
    return availablePlans?.length ? route + ' (' + listNames.format(availablePlans) + ')' : route;
  }));
  if (!direct) return (routes.length === 1 ? 'Only via ' : 'Via ') + storefronts;
  const directAccess = plans.length ? 'Direct · ' + listNames.format(plans) : 'Direct';
  return routes.length ? directAccess + ' · Also via ' + storefronts : directAccess;
}

function offerRow(doc: Document, provider: WatchProvider, detail?: string) {
  const item = doc.createElement('li'), copy = doc.createElement('div'), name = doc.createElement('strong');
  name.textContent = provider.name;
  copy.append(name);
  if (detail) {
    const subtitle = doc.createElement('small');
    subtitle.textContent = detail;
    copy.append(subtitle);
  }
  item.append(logo(doc,provider),copy);
  return item;
}

export function mountWhereToWatchScreen(root: HTMLElement, ctx: ScreenContext, id: number): Screen {
  const doc = root.ownerDocument, {service} = ctx;
  const page = doc.createElement('article');
  page.className = 'where-to-watch';
  page.innerHTML = `<h1>Where to watch</h1><header class="watch-show">
    <div class="watch-show-title"><strong></strong></div>
    <label class="view-choice"><select aria-label="Watch region"></select></label></header>
    <div class="watch-status"></div><div class="watch-groups"></div>
    <footer><span>Availability data from JustWatch</span><a target="_blank" rel="noopener noreferrer">View on TMDB ↗</a></footer>`;
  const titleHost = page.querySelector<HTMLElement>('.watch-show-title')!;
  const title = titleHost.querySelector('strong')!;
  const status = page.querySelector<HTMLElement>('.watch-status')!;
  const offers = page.querySelector<HTMLElement>('.watch-groups')!;
  const link = page.querySelector('footer a') as HTMLAnchorElement;
  const select = page.querySelector('select')!;
  const countries = watchRegionCodes.map(code=>({code,label:watchRegionName(code)})).sort((a,b)=>a.label.localeCompare(b.label));
  for (const country of countries) {
    const option = doc.createElement('option');
    option.value = country.code; option.textContent = country.label; select.append(option);
  }
  select.selectedIndex = -1; select.disabled = true; link.hidden = true;
  root.replaceChildren(page);
  renderTmdbState(status,'loading');
  let closed = false, localRegion: string | undefined, saving = false;
  let selection = 0;
  let previous = '';
  const actions = { onSettings:() => ctx.go({page:'settings'}), canAccessKeys:ctx.canAccessKeys,
    onRetry:() => { void ctx.run(()=>source.refresh(undefined,true,localRegion)); } };
  const source = watchAvailability(ctx,id,(region,view) => {
    select.disabled = saving;
    select.value = region;
    if (!view) return;
    const regional: WatchRegionOffers | undefined = view.value?.[region];
    const artwork = watchProviderArtwork(view.value ?? undefined);
    const signature = JSON.stringify([region,view.status,view.reason,regional,Array.from(artwork)]);
    if (signature === previous) return;
    previous = signature;
    const sections = doc.createDocumentFragment();
    for (const [kind,label] of groups) {
      const items = regional?.[kind];
      if (!items?.length) continue;
      const section = doc.createElement('section'), heading = doc.createElement('h2'), list = doc.createElement('ul');
      section.dataset.offer = kind; heading.textContent = label;
      if (kind === 'rent' || kind === 'buy') list.append(...items.map(provider=>offerRow(doc,provider)));
      else list.append(...groupedWatchProviders(items,artwork).map(provider=>offerRow(doc,provider,accessDescription(provider))));
      section.append(heading,list); sections.append(section);
    }
    offers.replaceChildren(sections);
    const watchLink = watchProviderLink(regional?.link,id,region);
    if (watchLink) { link.href = watchLink; link.hidden = false; }
    else { link.removeAttribute('href'); link.hidden = true; }
    if (view.value && !offers.childElementCount) {
      renderTmdbState(status,'empty',{emptyMessage:'No offers listed for ' + watchRegionName(region) + '.'});
    } else renderTmdbState(status,view.status,actions);
    if (view.value && view.reason) {
      const note = doc.createElement('div');
      if (view.reason === 'unavailable') {
        renderTmdbState(note,'unavailable',{...actions,unavailableMessage:'Showing saved availability.'});
      } else {
        note.className = 'secondary'; note.textContent = 'Showing saved availability.';
      }
      status.append(note);
    }
  });
  select.onchange = () => {
    const code = select.value;
    if (closed || saving || !code) return;
    localRegion = code; source.select(code);
    const choice = ++selection;
    if (service.store.role !== 'writer') return;
    saving = true; select.disabled = true;
    void ctx.run(async () => {
      try {
        if (!closed && choice === selection && service.store.role === 'writer') await ctx.setWatchRegion(code);
      }
      finally {
        saving = false; localRegion = undefined;
        if (!closed) { select.disabled = false; await source.refresh(); }
      }
    });
  };
  async function identity() {
    const cached = await service.read({kind:'show',id});
    if (closed) return;
    const [show,images] = await Promise.all([cached ?? service.view({kind:'show',id}),service.read({kind:'configuration'})]);
    if (closed) return;
    title.textContent = show.value?.show || recordedShowTitle((await service.store.tmdbRows(id,false)).tables) || 'Show ' + id;
    if (!closed && show.value?.posterPath) titleHost.prepend(poster(doc,show.value,images?.value ?? null));
  }
  return {ready:Promise.all([identity(),source.refresh()]).then(()=>{}),
    refresh() {
      if (!saving && service.store.role === 'writer') localRegion = undefined;
      return source.refresh(undefined,false,localRegion);
    },
    dispose() { closed = true; source.dispose(); page.remove(); }};
}
