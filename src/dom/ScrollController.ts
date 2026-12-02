import type { IdReference } from '../core/types';
import { resolveTarget } from './TargetResolver';

/** Full containment; oversized targets cannot be made fully visible and time out safely. */
export function isTargetVisible(element: HTMLElement): boolean {
  const doc = element.ownerDocument;
  const view = doc.defaultView!;
  if (!element.isConnected || !element.getClientRects().length) return false;
  const box = element.getBoundingClientRect();
  let left = 0, top = 0, right = doc.documentElement.clientWidth, bottom = doc.documentElement.clientHeight;
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    const style = view.getComputedStyle(node);
    if (style.visibility !== 'visible' || Number(style.opacity) === 0 || style.contentVisibility === 'hidden') return false;
    if (node === element) continue;
    const rect = node.getBoundingClientRect();
    if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) {
      left = Math.max(left, rect.left + node.clientLeft);
      right = Math.min(right, rect.left + node.clientLeft + node.clientWidth);
    }
    if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
      top = Math.max(top, rect.top + node.clientTop);
      bottom = Math.min(bottom, rect.top + node.clientTop + node.clientHeight);
    }
  }
  return box.width > 0 && box.height > 0 && box.left >= left - 1 && box.right <= right + 1 && box.top >= top - 1 && box.bottom <= bottom + 1;
}

export class ScrollController {
  private cleanup: (() => void) | null = null;
  constructor(private readonly document: Document) {}

  /** Returns true only when asynchronous scrolling owns the completion callback. */
  start(reference: IdReference, done: (visible: boolean) => void): boolean {
    this.cancel();
    const result = resolveTarget(this.document, reference);
    if ('code' in result || isTargetVisible(result.element)) return false;
    const element = result.element;
    const view = this.document.defaultView!;
    const ancestors: HTMLElement[] = [];
    for (let node = element.parentElement; node; node = node.parentElement) ancestors.push(node);
    let frame: number | null = null;
    let timer: number | null = null;
    let stable = 0;
    let previous = '';
    let active = true;
    let started: number | null = null;
    const positions = ancestors.map(node => ({ node, left: node.scrollLeft, top: node.scrollTop, endLeft: 0, endTop: 0 }));
    const reducedMotion = view.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const finish = (notify: boolean, visible = false) => {
      if (!active) return;
      active = false;
      if (frame !== null) view.cancelAnimationFrame(frame);
      if (timer !== null) view.clearTimeout(timer);
      this.cleanup = null;
      if (notify) done(visible);
    };
    this.cleanup = () => finish(false);
    const tick = (now: number) => {
      if (!active) return;
      if (this.document.getElementById(reference.slice(1)) !== element || !element.isConnected) { finish(true); return; }
      started ??= now;
      const progress = reducedMotion ? 1 : Math.min(1, (now - started) / 350);
      const eased = 1 - (1 - progress) ** 3;
      for (const { node, left, top, endLeft, endTop } of positions) {
        if (left !== endLeft || top !== endTop) node.scrollTo({ left: left + (endLeft - left) * eased, top: top + (endTop - top) * eased, behavior: 'instant' });
      }
      const rect = element.getBoundingClientRect();
      const position = `${rect.x}:${rect.y}`;
      stable = position === previous ? stable + 1 : 0;
      previous = position;
      if (progress === 1 && stable >= 3 && isTargetVisible(element)) { finish(true, true); return; }
      frame = view.requestAnimationFrame(tick);
    };
    try {
      // Let native layout compute destinations (including scroll margins and nested
      // containers), then animate owned frames instead of an uncancellable compositor scroll.
      element.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });
      for (const position of positions) {
        position.endLeft = position.node.scrollLeft;
        position.endTop = position.node.scrollTop;
      }
      if (!reducedMotion) for (const { node, left, top } of positions) node.scrollTo({ left, top, behavior: 'instant' });
      timer = view.setTimeout(() => finish(true, isTargetVisible(element)), 2000);
      frame = view.requestAnimationFrame(tick);
    } catch { finish(false); return false; }
    return true;
  }
  cancel(): void { this.cleanup?.(); }
}
