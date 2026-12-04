import type { ScreenContext } from './screen-context.ts';
import { showStreamingLink } from './streaming-link.ts';

type Preview = ReturnType<typeof showStreamingLink>;
interface Tile {
  item: HTMLLIElement;
  meta: HTMLElement;
  id: number;
  title: string;
  preview?: Preview;
}

/** Keep visible links across Watchlist repaints. An offscreen collection must never
 * compete with the active screen for a whole Watchlist's worth of TMDB requests. */
export function watchlistStreaming(doc: Document, ctx: ScreenContext, rowChanged:()=>void) {
  const tiles = new Map<string,Tile>(), observed = new Map<Element,Tile>();
  const nearby = new Set<Tile>(), queue = new Set<Tile>(), running = new Set<Tile>();
  const readContext = () => Promise.all([ctx.watchRegion(),ctx.service.keyStatus()] as const);
  let context: ReturnType<typeof readContext> | undefined, closed = false;
  const win = doc.defaultView!;
  const Observer = win.IntersectionObserver;
  const observer = Observer && new Observer(entries => {
    for (const entry of entries) {
      const tile = observed.get(entry.target);
      if (!tile) continue;
      if (entry.isIntersecting) { nearby.add(tile); queue.add(tile); }
      else { nearby.delete(tile); queue.delete(tile); }
    }
    drain();
  }, {rootMargin:'160px 0px'});
  let frame: number | undefined;
  function checkViewport() {
    if (frame !== undefined) return;
    frame = win.requestAnimationFrame(() => {
      frame = undefined;
      for (const tile of tiles.values()) {
        const rect = tile.item.getBoundingClientRect();
        if (rect.bottom >= -160 && rect.top <= win.innerHeight + 160) {
          if (!nearby.has(tile)) { nearby.add(tile); queue.add(tile); }
        } else { nearby.delete(tile); queue.delete(tile); }
      }
      drain();
    });
  }
  if (!observer) {
    win.addEventListener('scroll',checkViewport,{passive:true});
    win.addEventListener('resize',checkViewport);
  }

  async function load(tile: Tile) {
    const shared = context ??= readContext();
    const [region,key] = await shared;
    if (closed || context !== shared || !nearby.has(tile) || !tile.item.isConnected) return;
    tile.preview ??= showStreamingLink(doc,ctx,tile.id,{title:tile.title,display(link) {
      if (link) {
        if (link.parentElement !== tile.meta) { tile.meta.append(link); rowChanged(); }
      } else {
        const previous = tile.preview?.link;
        if (previous === doc.activeElement) tile.item.querySelector<HTMLElement>('.watch-row-show')?.focus({preventScroll:true});
        if (previous?.parentElement) { previous.remove(); rowChanged(); }
      }
    }});
    await tile.preview.refresh(key,false,region);
  }
  function drain() {
    for (const tile of queue) {
      if (closed || running.size >= 3) break;
      if (running.has(tile)) continue;
      queue.delete(tile);
      running.add(tile);
      // A failure in supplementary artwork does not block the watch record.
      void load(tile).catch(() => {}).finally(() => {
        running.delete(tile); drain();
      });
    }
  }
  function refresh() {
    context = undefined;
    for (const tile of nearby) queue.add(tile);
    drain();
  }
  function regionChanged() {
    const shared = context = readContext();
    void shared.then(([region]) => {
      if (closed || context !== shared) return;
      for (const tile of nearby) { tile.preview?.select(region); queue.add(tile); }
      drain();
    }).catch(() => {});
  }
  const readerChange = () => { if (ctx.service.store.role === 'reader') refresh(); };
  ctx.service.store.addEventListener('tmdbbrowse',readerChange);
  ctx.service.store.addEventListener('watchregionchange',regionChanged);

  return {
    track(section:string, id:number, title:string, item:HTMLLIElement, meta:HTMLElement) {
      const key = section + '/' + id;
      let tile = tiles.get(key);
      if (tile) {
        observer?.unobserve(tile.item);
        observed.delete(tile.item);
        nearby.delete(tile); queue.delete(tile);
        if (tile.title !== title) { tile.preview?.dispose(); tile.preview = undefined; }
        Object.assign(tile,{title,item,meta});
        if (tile.preview?.link.parentElement) meta.append(tile.preview.link);
      } else {
        tile = {id,title,item,meta};
        tiles.set(key,tile);
      }
      observed.set(item,tile);
      observer?.observe(item);
    },
    finish() {
      for (const [key,tile] of tiles) {
        if (!tile.item.isConnected) {
          observer?.unobserve(tile.item);
          tile.preview?.dispose();
          nearby.delete(tile); queue.delete(tile); observed.delete(tile.item); tiles.delete(key);
        }
      }
      if (!observer) checkViewport();
      refresh();
    },
    dispose() {
      closed = true;
      ctx.service.store.removeEventListener('tmdbbrowse',readerChange);
      ctx.service.store.removeEventListener('watchregionchange',regionChanged);
      win.removeEventListener('scroll',checkViewport);
      win.removeEventListener('resize',checkViewport);
      if (frame !== undefined) win.cancelAnimationFrame(frame);
      observer?.disconnect();
      for (const tile of tiles.values()) tile.preview?.dispose();
      tiles.clear(); nearby.clear(); queue.clear(); observed.clear();
    },
  };
}
