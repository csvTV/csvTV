import { poster } from './poster.ts';
import type { Screen, ScreenContext } from './screen-context.ts';
import { recordedShowTitle } from './shows.ts';
import { providerLogo, watchAvailability } from './streaming-link.ts';
export { watchAvailability } from './streaming-link.ts';
import { renderTmdbState } from './tmdb-settings.ts';
import { groupedWatchProviders, watchProviderArtwork,
  watchProviderLink, type GroupedWatchProvider, type WatchProvider, type WatchRegionOffers } from './watch-providers.ts';
import { watchRegionCodes, watchRegionName } from './watch-regions.ts';

const groups = [
  ['flatrate','Subscription'], ['free','Free'], ['ads','Free with ads'], ['rent','Rent'], ['buy','Buy'],
] as const;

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
  item.append(providerLogo(doc,provider),copy);
  return item;
}

export function mountWhereToWatchScreen(root: HTMLElement, ctx: ScreenContext, id: number): Screen {
  const doc = root.ownerDocument, {service} = ctx;
  const page = doc.createElement('article');
  page.className = 'where-to-watch';
  page.innerHTML = `<h1>Where to watch</h1><header class="watch-show">
    <div class="watch-show-title"><strong></strong></div>
    <select class="watch-region" aria-label="Watch region"><option value="" disabled hidden>Country</option></select></header>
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
  select.value = ''; link.hidden = true;
  root.replaceChildren(page);
  renderTmdbState(status,'loading');
  let closed = false, localRegion: string | undefined;
  let reading = 0, selection = 0, writes = 0;
  let previous = '';
  const actions = { onSettings:() => ctx.go({page:'settings'}), canAccessKeys:ctx.canAccessKeys,
    onRetry:() => { void ctx.run(()=>refresh(true)); } };
  const source = watchAvailability(ctx,id,(region,view) => {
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
  async function refresh(force = false) {
    const ticket = ++reading;
    const code = localRegion ?? await ctx.watchRegion();
    if (closed || ticket !== reading) return;
    if (select.value !== code) select.value = code;
    source.select(code);
    await source.refresh(undefined,force,code);
  }
  select.onchange = () => {
    const code = select.value;
    if (closed || !code) return;
    localRegion = code;
    const choice = ++selection;
    void ctx.run(() => refresh());
    if (service.store.role !== 'writer') return;
    void ctx.run(async () => {
      if (closed || choice !== selection || service.store.role !== 'writer') return;
      writes++;
      try {
        await ctx.setWatchRegion(code);
      } catch (error) {
        if (choice === selection) throw error;
      } finally {
        if (--writes === 0 && !closed && service.store.role === 'writer') {
          localRegion = undefined;
          await refresh();
        }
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
  return {ready:Promise.all([identity(),refresh()]).then(()=>{}),
    refresh() {
      if (!writes && service.store.role === 'writer') localRegion = undefined;
      return refresh();
    },
    dispose() { closed = true; source.dispose(); page.remove(); }};
}
