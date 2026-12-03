import type { CriticScores } from './mdblist-service.ts';
import type { MalEntry } from './mal-file.ts';
import type { ScreenContext } from './screen-context.ts';
import type { ImdbHeaders } from './storage.ts';

export interface ShowRatings {
  critics?: Map<number, CriticScores>;
  imdb?: Map<number, number>;
  mal?: Map<number, MalEntry[]>;
}

/** Read independent score caches alongside the screen's own record. Paint each as it arrives. */
export function readDisplayRatings(ctx: Pick<ScreenContext, 'critics'|'imdb'|'mal'>, ids: number[], previous?: ShowRatings,
  options?: {read?: () => Promise<ImdbHeaders | undefined>; signal:AbortSignal}) {
  const scores: ShowRatings = ids.length ? {...previous} : {};
  let validUntil = Infinity, complete = true;
  let listener: ((scores: ShowRatings, source?: keyof ShowRatings) => void) | undefined;
  function read<K extends keyof ShowRatings>(source: K, work: Promise<ShowRatings[K]> | undefined) {
    if (!work) { delete scores[source]; return; }
    return work.then(value => { scores[source] = value; listener?.(scores,source); },
      () => { complete = false; delete scores[source]; listener?.(scores,source); });
  }
  const settled = Promise.all(ids.length ? [
    read('critics', ctx.critics?.read(ids,options?.signal)),
    read('imdb', ctx.imdb?.readShows(ids, deadline => { validUntil = Math.min(validUntil,deadline); },options?.read,options?.signal)),
    read('mal', ctx.mal?.read(ids,options?.signal)),
  ] : []);
  return { settled: settled.then(() => ({complete,validUntil,scores})),
    render(update: (scores: ShowRatings, source?: keyof ShowRatings) => void) { listener = update; update(scores); } };
}


function appendCriticMarks(parent: HTMLElement, scores?: CriticScores) {
  if (!scores || (scores.tomatoes === null && scores.metacritic === null)) return;
  const doc = parent.ownerDocument;
  const group = doc.createElement('span');
  group.className = 'critic-marks';
  if (scores.tomatoes !== null) {
    const mark = doc.createElement('span');
    const fresh = scores.tomatoes >= 60;
    mark.className = 'tomatoes-score';
    mark.title = 'Rotten Tomatoes ' + scores.tomatoes + '% · ' + (fresh ? 'Fresh' : 'Rotten');
    const initials = doc.createElement('abbr');
    initials.className = 'rt-initials';
    initials.dataset.band = fresh ? 'coral' : 'green';
    initials.title = 'Rotten Tomatoes';
    initials.textContent = 'RT';
    mark.append(initials, ' ' + scores.tomatoes + '%');
    group.append(mark);
  }
  if (scores.metacritic !== null) {
    const mark = doc.createElement('span');
    mark.className = 'metacritic-score';
    mark.dataset.band = scores.metacritic >= 61 ? 'green' : scores.metacritic >= 40 ? 'yellow' : 'red';
    mark.textContent = String(scores.metacritic);
    mark.title = 'Metacritic ' + scores.metacritic + '/100';
    group.append(mark);
  }
  parent.append(group);
}

export function appendImdbRating(parent: HTMLElement, rating?: number) {
  if (rating === undefined) return;
  const doc = parent.ownerDocument;
  const mark = doc.createElement('span');
  mark.className = 'imdb-score';
  const figure = rating.toFixed(1);
  mark.title = 'IMDb ' + figure + '/10';
  const star = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  star.setAttribute('viewBox', '0 0 16 16');
  star.setAttribute('aria-hidden', 'true');
  star.innerHTML = '<path d="m8 0.8 2.1 4.4 4.9.7-3.5 3.4.8 4.9L8 11.9l-4.3 2.3.8-4.9L1 5.9l4.9-.7z"/>';
  mark.append(star, figure);
  parent.append(mark);
}

export function appendMalRating(parent: HTMLElement, value: number, decimals: 1 | 2) {
  const mark = parent.ownerDocument.createElement('span');
  mark.className = 'myanimelist-score';
  mark.textContent = value.toFixed(decimals);
  mark.title = 'MyAnimeList ' + mark.textContent + '/10';
  parent.append(mark);
}

/** Search supplies a job score or null for the MDBList fallback. Omitting MAL keeps the Show header series-wide. */
export function appendShowRatings(parent: HTMLElement, scores?: CriticScores, imdb?: number, malJobScore?: number | null) {
  const group = parent.ownerDocument.createElement('span');
  group.className = 'outside-scores';
  appendCriticMarks(group, scores);
  appendImdbRating(group, imdb);
  if (malJobScore != null) appendMalRating(group, malJobScore, 2);
  else if (malJobScore === null && scores?.myanimelist != null) appendMalRating(group, scores.myanimelist, 1);
  if (group.childElementCount) parent.append(group);
}
