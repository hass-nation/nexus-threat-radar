// Keyboard focus helpers for modal dialogs.
//
// `installFocusTrap` keeps Tab / Shift+Tab inside one dialog, focuses the
// first control when the dialog opens, and returns focus to the element that
// was active before on cleanup. The index math is a pure function so it can
// be unit-tested without a DOM.

export const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/** Next index for Tab / Shift+Tab inside a list of `count` controls. */
export function nextFocusIndex(count: number, current: number, shift: boolean): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return shift ? count - 1 : 0;
  return shift ? (current - 1 + count) % count : (current + 1) % count;
}

/** Focusable descendants of a container, in tab order. */
export function focusableIn(container: HTMLElement | null | undefined): HTMLElement[] {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) =>
      !element.hasAttribute('disabled') &&
      element.getAttribute('aria-hidden') !== 'true' &&
      element.tabIndex !== -1 &&
      (element.offsetParent !== null || element === document.activeElement),
  );
}

/**
 * Trap Tab inside `container`. Returns a cleanup function that removes the
 * listener and restores focus to the previously active element.
 */
export function installFocusTrap(container: HTMLElement | null | undefined): () => void {
  if (!container || typeof document === 'undefined') return () => undefined;
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Tab') return;
    const items = focusableIn(container);
    if (items.length === 0) {
      event.preventDefault();
      container.focus();
      return;
    }
    const active = items.indexOf(document.activeElement as HTMLElement);
    if (active === -1) {
      event.preventDefault();
      items[0].focus();
      return;
    }
    const next = nextFocusIndex(items.length, active, event.shiftKey);
    // Let the browser move focus normally only when the next control exists
    // inside the dialog; wrap at the ends.
    if (event.shiftKey && active === 0) {
      event.preventDefault();
      items[next].focus();
    } else if (!event.shiftKey && active === items.length - 1) {
      event.preventDefault();
      items[0].focus();
    }
  };
  container.addEventListener('keydown', onKeyDown);
  const first = focusableIn(container)[0];
  if (first) {
    first.focus({ preventScroll: true });
  } else {
    container.focus({ preventScroll: true });
  }
  return () => {
    container.removeEventListener('keydown', onKeyDown);
    if (previous && typeof previous.focus === 'function' && document.contains(previous)) {
      previous.focus({ preventScroll: true });
    }
  };
}
