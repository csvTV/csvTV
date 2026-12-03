export interface WatchProvider {
  id: number;
  name: string;
  logoPath: string | null;
  priority: number;
}

export const watchProviderFreshMs = 24 * 60 * 60 * 1000;

type OfferType = 'flatrate' | 'free' | 'ads' | 'rent' | 'buy';
export type WatchRegionOffers = Record<OfferType, WatchProvider[]> & {link: string | null};

export interface GroupedWatchProvider extends WatchProvider {
  direct: boolean;
  routes: string[];
  plans: string[];
  routePlans: Partial<Record<string,string[]>>;
}

// Preserve meaningful symbols such as the "+" in MGM+. Do not match on
// substrings: Apple TV Store and The Roku Channel are services in their own right.
function brandKey(name: string): string {
  return name.normalize('NFKD').toLowerCase().replace(/\p{M}/gu,'')
    .replaceAll('+','plus').replaceAll('&','and').replace(/[^\p{L}\p{N}]/gu,'') || name;
}

interface DirectService { name: string; plan: boolean; major: boolean }
const directIds = new Map<number, DirectService>();
const directNames = new Map<string, DirectService>();
function service(id: number, name: string, base: (number | string)[] = [], plans: (number | string)[] = [], major = true) {
  const add = (aliases: (number | string)[], plan: boolean) => {
    const identity = {name, plan, major};
    for (const alias of aliases) {
      if (typeof alias === 'number') directIds.set(alias, identity);
      else directNames.set(brandKey(alias), identity);
    }
  };
  add([id, name, ...base], false);
  add(plans, true);
}
service(8, 'Netflix', [], [1796, 'Netflix Standard with Ads']);
service(9, 'Amazon Prime Video', [119,'Prime Video'], [2100,613,'Prime Video with Ads','Amazon Prime Video with Ads','Amazon Prime Video Free with Ads']);
service(15, 'Hulu');
service(337, 'Disney+');
service(350, 'Apple TV', ['Apple TV+']);
service(1899, 'HBO Max', [384,'Max']);
service(43, 'STARZ');
service(386, 'Peacock', [], [387,'Peacock Premium','Peacock Premium Plus']);
service(531, 'Paramount+', [], [2303,2616,'Paramount+ Essential','Paramount+ Premium','Paramount Plus Basic with Ads']);
service(283, 'Crunchyroll');
service(73, 'Tubi', ['Tubi TV']);
service(300, 'Pluto TV');
service(34, 'MGM+', [], [], false);

const directService = (provider: WatchProvider) => directNames.get(brandKey(provider.name)) ?? directIds.get(provider.id);
const logoFilename = /^\/[a-z\d_-]+\.(?:jpg|jpeg|png|webp)$/i;

export function providerLogoUrl(path: string | null): string | null {
  return path && logoFilename.test(path) ? 'https://image.tmdb.org/t/p/w92' + path : null;
}

function invalid(): never { throw Error('TMDB returned invalid watch provider data.'); }
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}

export function watchProviderLink(value: unknown, id: number, country: string): string | null {
  if (typeof value !== 'string' || !Number.isSafeInteger(id) || id <= 0 || !/^[A-Z]{2}$/.test(country)) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  const [, tv, title, watch, ...suffix] = url.pathname.split('/');
  if (url.origin !== 'https://www.themoviedb.org' || url.username || url.password ||
      tv !== 'tv' || title?.split('-')[0] !== String(id) || watch !== 'watch' ||
      suffix.join('/') || (url.searchParams.has('locale') && url.searchParams.get('locale') !== country)) return null;
  // Only carry the title and its country forward, never arbitrary query parameters.
  return 'https://www.themoviedb.org/tv/' + id + '/watch?locale=' + country;
}

function compareProviders(a: WatchProvider, b: WatchProvider): number {
  const aMajor = Boolean(directService(a)?.major), bMajor = Boolean(directService(b)?.major);
  return Number(bMajor) - Number(aMajor) || a.priority - b.priority || a.name.localeCompare(b.name, 'en') || a.id - b.id;
}

function providers(raw: unknown): WatchProvider[] {
  if (raw == null) return [];
  if (!Array.isArray(raw)) return invalid();
  const byId = new Map<number, WatchProvider>();
  for (const value of raw) {
    const row = record(value);
    const id = row.provider_id, name = row.provider_name, priority = row.display_priority;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || typeof name !== 'string' || !name.trim()) return invalid();
    const provider = {id, name:name.trim(),
      logoPath:typeof row.logo_path === 'string' && logoFilename.test(row.logo_path) ? row.logo_path : null,
      priority:typeof priority === 'number' && Number.isSafeInteger(priority) && priority >= 0 ? priority : Number.MAX_SAFE_INTEGER};
    const previous = byId.get(id);
    if (!previous || compareProviders(provider, previous) < 0) byId.set(id, provider);
  }
  return [...byId.values()].sort(compareProviders);
}

export function normalizeWatchRegions(raw: unknown, id: number): Record<string, WatchRegionOffers> {
  const regions: Record<string, WatchRegionOffers> = {};
  for (const [country, value] of Object.entries(record(raw))) {
    if (!/^[A-Z]{2}$/.test(country)) continue;
    const region = record(value);
    regions[country] = {link:watchProviderLink(region.link, id, country),
      flatrate:providers(region.flatrate), free:providers(region.free), ads:providers(region.ads),
      rent:providers(region.rent), buy:providers(region.buy)};
  }
  return regions;
}

const channelRoutes = ['Prime Video Channels','Apple TV Channels','Roku Premium','U-Next','Canal+'] as const;
type ChannelRoute = typeof channelRoutes[number];
interface BrandOffer {
  provider: WatchProvider;
  key: string;
  name: string;
  route?: ChannelRoute;
  plan?: string;
}

function brandOffer(provider: WatchProvider): BrandOffer {
  let name = provider.name.trim().replace(/\s+/g,' '), route: ChannelRoute | undefined;
  const channel = /^(.+) (Amazon|Amzon|Apple TV|Roku Premium) Channel$/i.exec(name);
  if (channel) {
    name = channel[1];
    route = /^am/i.test(channel[2]) ? 'Prime Video Channels'
      : /^apple/i.test(channel[2]) ? 'Apple TV Channels' : 'Roku Premium';
  } else if (/^Amazon Arthaus Channel$/i.test(name)) {
    name = 'Arthaus+'; route = 'Prime Video Channels';
  } else if (/^HBO Max on U-Next$/i.test(name)) {
    name = 'HBO Max'; route = 'U-Next';
  } else if (/^Filmtastic bei Canal\+$/i.test(name)) {
    name = 'Filmtastic'; route = 'Canal+';
  }
  const service = directNames.get(brandKey(name)) ?? (route ? undefined : directIds.get(provider.id));
  const canonical = service?.name ?? name;
  return {provider,key:brandKey(canonical),name:canonical,route,plan:service?.plan ? name : undefined};
}

/** Prefer the unqualified direct service, then a named direct plan, then a reseller. */
function compareOffers(a: BrandOffer, b: BrandOffer): number {
  return Number(!!a.route) - Number(!!b.route) || Number(!!a.plan) - Number(!!b.plan) ||
    a.provider.priority - b.provider.priority || a.provider.name.localeCompare(b.provider.name,'en') || a.provider.id - b.provider.id;
}

function collectArtwork(buckets: readonly (readonly WatchProvider[])[]): ReadonlyMap<string,string> {
  const direct = new Map<string,BrandOffer>();
  const marks = new Map<string,{brand: string | null; routes: Set<ChannelRoute>}>();
  for (const offers of buckets) {
    for (const provider of offers) {
      if (!provider.logoPath) continue;
      const offer = brandOffer(provider);
      let mark = marks.get(provider.logoPath);
      if (!mark) {
        mark = {brand:offer.key,routes:new Set()};
        marks.set(provider.logoPath,mark);
      } else if (mark.brand !== offer.key) mark.brand = null;
      if (offer.route) mark.routes.add(offer.route);
      else {
        const earlier = direct.get(offer.key);
        if (!earlier || compareOffers(offer,earlier) < 0) direct.set(offer.key,offer);
      }
    }
  }
  const art = new Map<string,string>();
  for (const [key,offer] of direct) art.set(key,offer.provider.logoPath!);
  // An add-on image can be a storefront graphic. Trust it only when distinct
  // storefronts agree on the file and no other brand in the response uses it.
  // Prefer more independent confirmations, then a stable path if tied.
  const agreed = [...marks].filter(([,mark])=>mark.brand !== null && mark.routes.size >= 2)
    .sort(([a,x],[b,y])=>y.routes.size - x.routes.size || a.localeCompare(b,'en'));
  for (const [path,mark] of agreed) {
    if (!art.has(mark.brand!)) art.set(mark.brand!,path);
  }
  return art;
}

const artworkCache = new WeakMap<Record<string,WatchRegionOffers>,ReadonlyMap<string,string>>();
/** Other countries can supply brand artwork. Their subscriptions never enter the local offer list. */
export function watchProviderArtwork(regions: Record<string,WatchRegionOffers> | undefined): ReadonlyMap<string,string> {
  if (!regions) return new Map();
  const saved = artworkCache.get(regions);
  if (saved) return saved;
  const buckets = Object.values(regions).flatMap(r=>[r.flatrate,r.free,r.ads,r.rent,r.buy]);
  const art = collectArtwork(buckets);
  artworkCache.set(regions,art);
  return art;
}

function restrictedPlans(offers: readonly BrandOffer[]): string[] {
  if (!offers.length || offers.some(offer=>!offer.plan)) return [];
  return [...new Set(offers.map(offer=>offer.plan!))].sort((a,b)=>a.localeCompare(b,'en'));
}

/** Group only this offer bucket. A storefront name indicates a subscription route, never direct availability. */
export function groupedWatchProviders(offers: readonly WatchProvider[], artwork = collectArtwork([offers])): GroupedWatchProvider[] {
  const brands = new Map<string,BrandOffer[]>();
  for (const provider of offers) {
    const offer = brandOffer(provider);
    const group = brands.get(offer.key);
    if (group) group.push(offer); else brands.set(offer.key,[offer]);
  }
  const result: GroupedWatchProvider[] = [];
  for (const [key,group] of brands) {
    group.sort(compareOffers);
    const first = group[0];
    const direct = group.filter(offer=>!offer.route);
    const routes = channelRoutes.filter(route=>group.some(offer=>offer.route === route));
    const routePlans: GroupedWatchProvider['routePlans'] = {};
    for (const route of routes) {
      const plans = restrictedPlans(group.filter(offer=>offer.route === route));
      if (plans.length) routePlans[route] = plans;
    }
    const logoPath = direct.find(offer=>offer.provider.logoPath)?.provider.logoPath ?? artwork.get(key) ?? null;
    result.push({...first.provider,name:first.name,logoPath,direct:!!direct.length,routes,plans:restrictedPlans(direct),routePlans});
  }
  return result.sort(compareProviders);
}

export function streamingProviders(region: WatchRegionOffers | undefined, artwork?: ReadonlyMap<string,string>): GroupedWatchProvider[] {
  return region ? groupedWatchProviders([...region.flatrate,...region.free,...region.ads],artwork) : [];
}
