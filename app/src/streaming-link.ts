import { routeHref } from './navigation.ts';
import type { ScreenContext } from './screen-context.ts';
import type { MetadataView } from './tmdb-service.ts';
import { providerLogoUrl, streamingProviders, watchProviderArtwork, watchProviderFreshMs, type WatchProvider } from './watch-providers.ts';
import { watchRegionName } from './watch-regions.ts';

type Listing = MetadataView<'watch-providers'>;
type KeyStatus = Awaited<ReturnType<ScreenContext['service']['keyStatus']>>;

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

export function providerLogo(doc: Document, provider: WatchProvider) {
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

export function showStreamingLink(doc: Document, ctx: ScreenContext, id: number,
    row?: {title:string; display:(link:HTMLAnchorElement|null)=>void}) {
  const link = doc.createElement('a');
  const destination = {page:'where-to-watch' as const,id};
  link.href = routeHref(destination);
  if (row) link.className = 'watch-row-streaming';
  else {
    link.className = 'show-streaming';
    link.dataset.focus = 'where-to-watch';
    link.textContent = 'Where to watch';
  }
  link.onclick = event => {
    if (event.button || event.ctrlKey || event.shiftKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    ctx.go(destination);
  };
  let previous = '';
  const source = watchAvailability(ctx,id,(region,view) => {
    const availability = view?.value ?? undefined;
    const providers = streamingProviders(availability?.[region],watchProviderArtwork(availability)), first = providers.slice(0,3);
    const label = 'Where to watch' + (row ? ' ' + row.title : '') + ' in ' + watchRegionName(region) +
      (first.length ? ': ' + first.map(item=>item.name).join(', ') : '') +
      (providers.length > 3 ? ' and ' + (providers.length - 3) + ' more' : '');
    const signature = JSON.stringify([label,first.map(item=>item.logoPath)]);
    if (signature === previous) return;
    previous = signature;
    link.title = label + ' · Availability data from JustWatch';
    link.setAttribute('aria-label',label);
    if (!first.length) {
      if (row) row.display(null);
      else link.textContent = 'Where to watch';
      return;
    }
    link.replaceChildren(...first.map(item=>providerLogo(doc,item)));
    if (providers.length > first.length) {
      const more = doc.createElement('span');
      more.className = 'watch-more-count';
      more.textContent = '+' + (providers.length - first.length);
      link.append(more);
    }
    row?.display(link);
  });
  return {link, select:source.select, refresh:source.refresh, dispose:source.dispose};
}
