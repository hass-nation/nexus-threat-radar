import { gsap } from 'gsap';

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * Stagger the terminal frame into view on first load. Returns a cleanup that
 * snaps every target back to its final state before killing the tween.
 */
export function animateBoot(root: ParentNode): () => void {
  if (prefersReducedMotion()) return () => {};
  const targets = Array.from(
    root.querySelectorAll<HTMLElement>(
      '.topbar, .col-left > .panel, .globe-viewport, .center-metrics, .charts-panel, .intel-panel, .bottom-strip',
    ),
  );
  if (targets.length === 0) return () => {};
  const tween = gsap.fromTo(
    targets,
    { autoAlpha: 0, y: 12 },
    {
      autoAlpha: 1,
      y: 0,
      duration: 0.5,
      ease: 'power2.out',
      stagger: 0.055,
      clearProps: 'opacity,visibility,transform,translate,rotate,scale',
    },
  );
  return () => {
    tween.progress(1);
    tween.kill();
  };
}

/** Animate an overlay panel after its conditional DOM node is inserted. */
export function animateOverlayPanel(panel: HTMLElement | null | undefined): void {
  if (!panel || prefersReducedMotion()) return;
  gsap.fromTo(
    panel,
    { autoAlpha: 0, y: 14, scale: 0.985 },
    {
      autoAlpha: 1,
      y: 0,
      scale: 1,
      duration: 0.28,
      ease: 'power2.out',
      clearProps: 'opacity,visibility,transform,translate,rotate,scale',
    },
  );
}

/** Animate the newly rendered intelligence tab pane. */
export function animateTabPane(pane: Element | null | undefined): void {
  if (!pane || prefersReducedMotion()) return;
  gsap.fromTo(
    pane,
    { autoAlpha: 0, y: 8 },
    {
      autoAlpha: 1,
      y: 0,
      duration: 0.24,
      ease: 'power2.out',
      clearProps: 'opacity,visibility,transform,translate,rotate,scale',
    },
  );
}
