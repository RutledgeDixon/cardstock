import type React from 'react';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { ResolvedCommand } from '@cardstock/commands';

/**
 * THE submenu.
 *
 * Every flyout in the app — the toolbar's groups, the radial menu's groups and its
 * overflow — renders through this one component, so how submenus look and behave is
 * changed here once rather than in each place that opens one. Before this there were two
 * separate implementations that had already drifted apart.
 *
 * Rendered through a portal because the toolbar scrolls vertically, and a box with
 * `overflow-y: auto` computes `overflow-x` as `auto` too whatever you ask for, which
 * clips a nested flyout away entirely.
 */

/** Where to put it. Give `right` to grow leftwards, `left` to grow rightwards. */
export interface SubmenuAnchor {
  readonly top: number;
  readonly left?: number;
  readonly right?: number;
}

export interface SubmenuProps {
  readonly items: readonly ResolvedCommand[];
  readonly anchor: SubmenuAnchor;
  /** Shown above the items. Omit for an unlabelled flyout. */
  readonly title?: string;
  /**
   * Why the group that opened this is unavailable.
   *
   * Shown IN the flyout, because a group's tooltip is unreachable: hovering it opens the
   * menu instead of the tooltip, so the reason it was greyed out could never be read.
   */
  readonly blocked?: string;
  readonly onRun: (id: string) => void;
  /**
   * Dismiss: a press anywhere else, or Escape.
   *
   * Handled HERE rather than by whoever opened the menu, because every flyout should
   * get rid of itself the same way and two callers had already written two different
   * answers. The toolbar listened for an outside press and for Escape; the feature
   * tree laid a full-screen scrim over the page instead, which ignored Escape and
   * swallowed the click that dismissed it — so closing that menu cost a click, and the
   * thing you were reaching for needed a second one.
   */
  readonly onClose?: () => void;
  /**
   * A region that does not count as "outside".
   *
   * The thing that OPENED the menu is not somewhere else: pressing it must not be read
   * as a press elsewhere, or opening a toolbar group by hovering it and then clicking
   * it — the obvious thing to do with a button — shut the menu again.
   */
  readonly within?: { readonly current: HTMLElement | null };
  /**
   * How it is laid out.
   *
   * `list` is a panel of rows — right for a menu hanging off a row in a box, where the
   * rows it belongs to are already a list. `fan` gives each item its own tile and sweeps
   * them along an arc out of the button that opened them, which is what the tool strip
   * down the side wants: the items are siblings of equal weight, not an ordered list,
   * and the arc makes each one its own target rather than a line to read down.
   */
  readonly variant?: 'list' | 'fan';
  readonly onEnter?: () => void;
  readonly onLeave?: () => void;
}

/** How far the ends of the fan tilt, and how far its middle bows out, in deg and px. */
const FAN_TILT = 10;
const FAN_BOW = 34;

export function Submenu({
  items, anchor, title, blocked, onRun, onClose, within, variant = 'list', onEnter, onLeave,
}: SubmenuProps) {
  const ref = useRef<HTMLDivElement>(null);

  /**
   * Keep the flyout on screen.
   *
   * A group near the foot of the toolbar — Combine sits just above the pinned Export —
   * opened a menu that ran off the bottom of the window, with the last item unreachable.
   * Measured after layout rather than estimated from the item count, because the items
   * wrap.
   *
   * The correction is written straight to the element rather than kept in state. Through
   * state it cost a SECOND render and a second layout before the menu could be painted
   * at all — every open, twice the work, and on a slow engine the menu appeared at the
   * uncorrected position first and then jumped. A layout effect already runs before
   * paint, so setting the style here lands in the same frame.
   */
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const margin = 8;
    const lowest = Math.max(margin, window.innerHeight - element.offsetHeight - margin);
    element.style.top = `${Math.min(Math.max(anchor.top, margin), lowest)}px`;
  }, [anchor.top, items.length]);

  useEffect(() => {
    if (!onClose) return;
    // Capture, so the press closes the menu before whatever it landed on reacts — and
    // still reaches it, which a scrim is exactly what prevents.
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (ref.current?.contains(target)) return;
      if (within?.current?.contains(target)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose, within]);

  return createPortal(
    <div
      ref={ref}
      className="submenu"
      data-variant={variant}
      // Which way it grows, so it can appear to come OUT of the thing that opened it:
      // the toolbar's groups grow leftwards from the right-hand panel, the feature
      // tree's grow rightwards from the left-hand one.
      data-grow={anchor.right !== undefined ? 'left' : 'right'}
      style={{
        top: anchor.top,
        ...(anchor.left !== undefined ? { left: anchor.left } : {}),
        ...(anchor.right !== undefined ? { right: anchor.right } : {}),
      }}
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
      // Stop the press reaching a scrim that would close the menu underneath it.
      onPointerDown={(e) => e.stopPropagation()}
    >
      {title && <div className="submenu-title">{title}</div>}
      {blocked && <div className="submenu-blocked">{blocked}</div>}
      {items.map(({ command, enabled, active }, index) => {
        const disabled = enabled !== true;
        /*
         * Where this tile sits on the arc.
         *
         * `across` runs -0.5 to 0.5 down the fan, so the tilt runs evenly from one end
         * to the other and the bow — a parabola, widest in the middle — pushes the
         * middle tiles furthest out. Worked out here rather than in CSS because CSS
         * cannot square a number, and because the stagger wants the same index.
         */
        const across = items.length > 1 ? index / (items.length - 1) - 0.5 : 0;
        const fan = variant === 'fan' ? {
          '--tilt': `${(across * FAN_TILT * 2).toFixed(2)}deg`,
          '--bow': `${((0.25 - across * across) * FAN_BOW).toFixed(1)}px`,
          '--step': String(index),
        } as React.CSSProperties : undefined;
        return (
          <button
            key={command.id}
            type="button"
            className={`submenu-item${active ? ' is-active' : ''}`}
            aria-pressed={active}
            disabled={disabled}
            title={disabled ? String(enabled) : (command.hint ?? command.title)}
            data-command={command.id}
            {...(fan ? { style: fan } : {})}
            onClick={() => onRun(command.id)}
          >
            <span className="submenu-icon" aria-hidden="true">{command.icon}</span>
            <span className="submenu-label">{command.title}</span>
          </button>
        );
      })}
    </div>,
    document.body,
  );
}
