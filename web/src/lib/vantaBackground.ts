import { prefersReducedMotion } from './motion';

interface VantaEffect {
  destroy(): void;
}

type VantaNetFactory = (options: Record<string, unknown>) => VantaEffect;

/** The UMD bundle exports the factory either directly or under `.default`. */
function resolveVantaNet(module: unknown): VantaNetFactory {
  const raw = module as { default?: unknown };
  if (typeof module === 'function') return module as VantaNetFactory;
  if (raw && typeof raw.default === 'function') {
    return raw.default as VantaNetFactory;
  }
  if (raw && typeof (raw.default as { default?: unknown } | undefined)?.default === 'function') {
    return (raw.default as { default: VantaNetFactory }).default;
  }
  throw new Error('Vanta NET factory export was not found');
}

/**
 * Start the Vanta.js NET background on the dedicated host element. It is a
 * decorative layer: no pointer capture, no controls, and it is skipped when the
 * user prefers reduced motion or when WebGL is unavailable.
 *
 * `three` and `vanta` are loaded with dynamic imports so they stay out of the
 * initial bundle. The returned cleanup also cancels a load still in flight.
 */
export function startVantaBackground(host: HTMLElement): () => void {
  if (prefersReducedMotion()) return () => {};

  let disposed = false;
  let effect: VantaEffect | null = null;

  void (async () => {
    try {
      const [THREE, vantaModule] = await Promise.all([
        import('three'),
        import('vanta/dist/vanta.net.min.js'),
      ]);
      if (disposed) return;
      const createVantaNet = resolveVantaNet(vantaModule);
      effect = createVantaNet({
        el: host,
        THREE,
        mouseControls: false,
        touchControls: false,
        gyroControls: false,
        minHeight: 200,
        minWidth: 200,
        scale: 1,
        scaleMobile: 1,
        color: 0x2fc77d,
        backgroundColor: 0x020504,
        backgroundAlpha: 1,
        points: 8,
        maxDistance: 24,
        spacing: 19,
        showDots: true,
      });
    } catch (error) {
      if (!disposed) console.warn('[nexus] Vanta background unavailable:', error);
      effect = null;
    }
  })();

  return () => {
    disposed = true;
    try {
      effect?.destroy();
    } catch {
      // Teardown is best-effort; the host element may already be gone.
    }
    effect = null;
  };
}
