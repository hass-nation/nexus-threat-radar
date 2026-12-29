import Lenis from 'lenis';
import { prefersReducedMotion } from './motion';

const DESKTOP_QUERY = '(min-width: 1181px)';

/**
 * Wheel events over these areas belong to their own scroll box, modal or the
 * dedicated terminal screen, so Lenis must leave them to the browser. This
 * keeps the terminal panel wall scrollable at widths where Lenis smooths the
 * whole page.
 */
const BASE_NATIVE_SELECTOR =
  '.modal-backdrop, .alert-feed, .sql-table-scroll, .top-readouts, .term-screen';

function nativeScrollCheck(extra: string[]): (node: HTMLElement) => boolean {
  const selector = [BASE_NATIVE_SELECTOR, ...extra].join(', ');
  return (node: HTMLElement) => Boolean(node.closest?.(selector));
}

/**
 * Smooth wheel scrolling for the desktop dashboard columns and for the whole
 * page on the narrower responsive layout. Touch scrolling stays native.
 */
export function setupSmoothScroll(): () => void {
  if (typeof window === 'undefined' || prefersReducedMotion()) return () => {};

  let instances: Lenis[] = [];

  const destroy = (): void => {
    for (const instance of instances) {
      try {
        instance.destroy();
      } catch {
        // Teardown is best-effort; the DOM may already be gone.
      }
    }
    instances = [];
  };

  const build = (): void => {
    destroy();
    if (window.matchMedia(DESKTOP_QUERY).matches) {
      const columns = document.querySelector<HTMLElement>('.col-left');
      if (columns) {
        instances.push(
          new Lenis({
            wrapper: columns,
            content: columns,
            autoRaf: true,
            // Content height changes when tabs or alerts update; read it live.
            naiveDimensions: true,
            duration: 0.95,
            smoothWheel: true,
            wheelMultiplier: 0.9,
            prevent: nativeScrollCheck([]),
          }),
        );
      }
      const tabContent = document.querySelector<HTMLElement>('.tab-content');
      if (tabContent) {
        instances.push(
          new Lenis({
            wrapper: tabContent,
            content: tabContent,
            autoRaf: true,
            // Content height changes when tabs or alerts update; read it live.
            naiveDimensions: true,
            duration: 0.95,
            smoothWheel: true,
            wheelMultiplier: 0.9,
            prevent: nativeScrollCheck([]),
          }),
        );
      }
    } else {
      instances.push(
        new Lenis({
          autoRaf: true,
          duration: 1.05,
          smoothWheel: true,
          wheelMultiplier: 1,
          prevent: nativeScrollCheck(['.tab-content', '.world-map', '.globe-viewport']),
        }),
      );
    }
  };

  build();

  let resizeTimer: number | undefined;
  const onResize = (): void => {
    if (resizeTimer !== undefined) window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      resizeTimer = undefined;
      build();
    }, 220);
  };
  window.addEventListener('resize', onResize);

  return () => {
    window.removeEventListener('resize', onResize);
    if (resizeTimer !== undefined) window.clearTimeout(resizeTimer);
    destroy();
  };
}
