import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { installFocusTrap } from '../lib/focusTrap';
import { animateOverlayPanel } from '../lib/motion';
import { filterActions, type PaletteAction } from '../lib/palette';

export interface CommandPaletteProps {
  open: boolean;
  actions: PaletteAction[];
  /** Optional global search: countries, headlines, chokepoints, quakes. */
  search?: (query: string) => PaletteAction[];
  onClose: () => void;
}

export function CommandPalette(props: CommandPaletteProps) {
  let inputRef: HTMLInputElement | undefined;
  let panelRef: HTMLDivElement | undefined;
  let itemRefs: Array<HTMLButtonElement | undefined> = [];
  const [query, setQuery] = createSignal('');
  const [index, setIndex] = createSignal(0);

  const actionMatches = createMemo(() => filterActions(props.actions, query()));
  // Commands and global search results share one list; search rows follow the
  // command rows so navigation keys, Enter and the count all stay in sync.
  const filtered = createMemo<PaletteAction[]>(() => {
    const commands = actionMatches();
    const q = query().trim();
    if (!props.search || q.length < 2) return commands;
    const seen = new Set(commands.map((action) => action.id));
    const extra = props.search(q).filter((action) => {
      if (seen.has(action.id)) return false;
      seen.add(action.id);
      return true;
    });
    return [...commands, ...extra];
  });
  const activeIndex = () => {
    const list = filtered();
    if (list.length === 0) return 0;
    return Math.min(Math.max(index(), 0), list.length - 1);
  };

  let trapCleanup: (() => void) | undefined;
  createEffect(() => {
    if (!props.open) {
      trapCleanup?.();
      trapCleanup = undefined;
      return;
    }
    setQuery('');
    setIndex(0);
    itemRefs = [];
    queueMicrotask(() => {
      if (props.open) trapCleanup = installFocusTrap(panelRef);
    });
  });

  createEffect(() => {
    // Clamp after filtering; reading index() and filtered() keeps this reactive.
    if (index() > activeIndex()) setIndex(activeIndex());
    if (props.open) itemRefs[activeIndex()]?.scrollIntoView({ block: 'nearest' });
  });

  onCleanup(() => {
    trapCleanup?.();
    trapCleanup = undefined;
  });

  const execute = (action: PaletteAction | undefined) => {
    if (!action) return;
    props.onClose();
    // Run after closing so an action that opens another overlay (SQL/help)
    // does not get closed by this palette's onClose.
    queueMicrotask(() => action.run());
  };

  const onInputKeyDown = (event: KeyboardEvent) => {
    const list = filtered();
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (list.length) setIndex((activeIndex() + 1) % list.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (list.length) setIndex((activeIndex() - 1 + list.length) % list.length);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setIndex(Math.max(0, list.length - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      execute(list[activeIndex()]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      props.onClose();
    }
  };

  const matchCount = () => (props.search && query().trim().length >= 2 ? 'MATCH' : 'CMD');

  return (
    <Show when={props.open}>
      <div class="modal-backdrop palette-backdrop" onClick={() => props.onClose()}>
        <div
          ref={(el) => {
            panelRef = el;
            queueMicrotask(() => animateOverlayPanel(el));
          }}
          class="palette-panel"
          role="dialog"
          aria-modal="true"
          aria-label="Command palette"
          onClick={(event) => event.stopPropagation()}
        >
          <div class="palette-head">
            <span class="palette-prompt" aria-hidden="true">
              ::
            </span>
            <input
              ref={inputRef}
              class="palette-input"
              type="text"
              placeholder="TYPE A COMMAND OR SEARCH COUNTRIES, NEWS, CHOKEPOINTS…"
              aria-label="Search commands, countries, headlines, chokepoints and earthquakes"
              autocomplete="off"
              spellcheck={false}
              value={query()}
              onInput={(event) => {
                setQuery(event.currentTarget.value);
                setIndex(0);
              }}
              onKeyDown={onInputKeyDown}
            />
            <span class="palette-count" aria-live="polite">
              {filtered().length} {matchCount()}
            </span>
            <button type="button" class="icon-button" onClick={() => props.onClose()} aria-label="Close command palette">
              ✕
            </button>
          </div>

          <div class="palette-list" role="listbox" aria-label="Commands and search results">
            <Show
              when={filtered().length > 0}
              fallback={
                <div class="empty-block compact">
                  <div class="empty-title">NO MATCHING COMMAND OR RESULT</div>
                  <div class="empty-note">
                    Try “globe”, “sql”, “replay”, “benchmark”, “alerts”, “fullscreen”, or a country or headline word.
                  </div>
                </div>
              }
            >
              <For each={filtered()}>
                {(action, idx) => (
                  <button
                    type="button"
                    role="option"
                    aria-selected={activeIndex() === idx()}
                    class="palette-item"
                    classList={{ active: activeIndex() === idx(), [`accent-${action.accent ?? 'green'}`]: true }}
                    ref={(el) => {
                      itemRefs[idx()] = el;
                    }}
                    onMouseEnter={() => setIndex(idx())}
                    onClick={() => execute(action)}
                  >
                    <span class="palette-group">{action.group ?? 'ACTION'}</span>
                    <span class="palette-label">
                      {action.label}
                      <Show when={action.confirmLabel}>
                        <span class="palette-danger">{action.confirmLabel}</span>
                      </Show>
                    </span>
                    <span class="palette-hint">{action.hint ?? ''}</span>
                  </button>
                )}
              </For>
            </Show>
          </div>

          <div class="palette-foot">
            <span><kbd>↑</kbd><kbd>↓</kbd> NAVIGATE</span>
            <span><kbd>ENTER</kbd> EXECUTE</span>
            <span><kbd>ESC</kbd> CLOSE</span>
            <span class="palette-foot-note">FUZZY MATCH · GLOBAL SEARCH · KEYBOARD FIRST</span>
          </div>
        </div>
      </div>
    </Show>
  );
}
