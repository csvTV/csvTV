export interface WatchProvider {
  id: number;
  name: string;
  logoPath: string | null;
  priority: number;
}

export const watchProviderFreshMs = 24 * 60 * 60 * 1000;

type OfferType = 'flatrate' | 'free' | 'ads' | 'rent' | 'buy';
export type WatchRegionOffers = Record<OfferType, WatchProvider[]> & {link: string | null};

// A direct subscription can appear under several plans. A separately sold channel
// or store keeps its own identity, even if its name mentions one of these services.
interface DirectService { id: number; plan: boolean }
const directIds = new Map<number, DirectService>();
const directNames = new Map<string, DirectService>();
function service(id: number, base: (number | string)[], plans: (number | string)[] = []) {
  const add = (aliases: (number | string)[], plan: boolean) => {
    const identity = {id, plan};
    for (const alias of aliases) {
      if (typeof alias === 'number') directIds.set(alias, identity);
      else directNames.set(alias.toLowerCase(), identity);
    }
  };
  add([id, ...base], false);
  add(plans, true);
}
service(8, ['Netflix'], [1796, 'Netflix Standard with Ads']);
service(9, [119, 'Prime Video', 'Amazon Prime Video'], [2100, 613, 'Prime Video with Ads', 'Amazon Prime Video with Ads', 'Amazon Prime Video Free with Ads']);
service(15, ['Hulu']);
service(337, ['Disney+', 'Disney Plus']);
service(350, ['Apple TV', 'Apple TV+']);
service(1899, [384, 'HBO Max', 'Max']);
service(386, ['Peacock', 'Peacock Premium'], [387, 'Peacock Premium Plus']);
service(531, ['Paramount+', 'Paramount Plus'], [2303, 2616, 'Paramount+ Essential', 'Paramount Plus Essential', 'Paramount+ Premium', 'Paramount Plus Premium']);
service(283, ['Crunchyroll']);
service(73, ['Tubi TV', 'Tubi']);
service(300, ['Pluto TV']);

const directService = (provider: WatchProvider) => directIds.get(provider.id) ?? directNames.get(provider.name.toLowerCase());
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
  const aMajor = Boolean(directService(a)), bMajor = Boolean(directService(b));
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

/** One row per streaming service. The full page retains the actual plan in each offer group. */
export function streamingProviders(region: WatchRegionOffers | undefined): WatchProvider[] {
  if (!region) return [];
  const services = new Map<number, WatchProvider>();
  for (const provider of [...region.flatrate, ...region.free, ...region.ads].sort(compareProviders)) {
    const identity = directService(provider), id = identity?.id ?? provider.id;
    const previous = services.get(id);
    if (!previous || (directService(previous)?.plan && !identity?.plan)) services.set(id, provider);
  }
  return [...services.values()].sort(compareProviders);
}
