export interface RowPosition { id:number; top:number; y:number; keyboard:boolean }

export function captureRowPosition(win:Window, id:number, row:HTMLElement, link:Element): RowPosition {
  return {id,top:row.getBoundingClientRect().top,y:win.scrollY,
    keyboard:link.matches(':focus-visible') && !row.ownerDocument.documentElement.hasAttribute('data-touch-input')};
}

export function validRowPosition(position:RowPosition, id:number|undefined) {
  return position.id === id && Number.isSafeInteger(id) && Number.isFinite(position.top) &&
    Number.isFinite(position.y) && position.y >= 0;
}

/** Restore the row's viewport offset, even if sorting, wrapping or rotation moved it. */
export function restoreRowPosition(win:Window, position:RowPosition, row?:HTMLElement|null) {
  if (!row) { win.scrollTo(0,position.y); return; }
  const rect = row.getBoundingClientRect();
  const layout = win.getComputedStyle(row.ownerDocument.documentElement);
  const viewport = win.visualViewport;
  const usableTop = (viewport?.offsetTop ?? 0) + (parseFloat(layout.scrollPaddingTop) || 0);
  const usableBottom = (viewport?.offsetTop ?? 0) + (viewport?.height ?? win.innerHeight) -
    (parseFloat(layout.scrollPaddingBottom) || 0);
  const visible = Math.min(position.top + rect.height, usableBottom) - Math.max(position.top, usableTop);
  const top = visible >= Math.min(44,rect.height,usableBottom - usableTop) ? position.top :
    usableTop + Math.max(0,(usableBottom - usableTop - rect.height) / 2);
  const delta = rect.top - top;
  if (Math.abs(delta) > 1) win.scrollBy(0,delta);
}
