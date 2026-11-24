import { useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { ResolvedCommand } from '@cardstock/commands';
import { onRing, wedgePath } from '../shape/wedge.js';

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
  /**
   * The middle of the button that opened it, in viewport coordinates.
   *
   * A fan is a piece of a ring, and a ring has to be centred on something. Centred on
   * the button, every slice points back at what opened it; centred anywhere else the
   * slices lean the wrong way and the shape reads as a stack of tiles that happen to
   * be crooked.
   */
  readonly pivot?: { readonly x: number; readonly y: number };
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

/**
 * The fan's ring, measured from the middle of the button it belongs to.
 *
 * `FAN_INNER` clears the tool strip so the slices start just off it; `FAN_OUTER` is far
 * enough out for the longest label. One slice per item, each `FAN_STEP` of a turn, with
 * a hair of `FAN_GAP` between them so they read as separate targets.
 */
const FAN_INNER = 72;
const FAN_OUTER = 214;
const FAN_STEP = (13 * Math.PI) / 180;
const FAN_GAP = 0.012;
const FAN_CORNER = 9;
/** Straight out from the strip: a quarter turn anticlockwise of north. */
const FAN_AXIS = -Math.PI / 2;

export function Submenu({
  items, anchor, title, blocked, onRun, onClose, within, variant = 'list', onEnter, onLeave,
}: SubmenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const fanned = variant === 'fan' && anchor.pivot !== undefined;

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

  /**
   * Keep the LIST on screen.
   *
   * A group near the foot of the toolbar — Combine sits just above the pinned Export —
   * opened a menu that ran off the bottom of the window, with the last item unreachable.
   * Measured after layout rather than estimated from the item count, because the items
   * wrap.
   *
   * The correction is written straight to the element rather than kept in state. Through
   * state it cost a SECOND render and a second layout before the menu could be painted
   * at all — every open, twice the work. A layout effect already runs before paint, so
   * setting the style here lands in the same frame.
   *
   * A fan is not moved: it is a ring centred on its button, and sliding it would point
   * every slice somewhere other than at what opened it. It stays on screen by turning
   * instead — see `turn` below.
   */
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || fanned) return;
    const margin = 8;
    const lowest = Math.max(margin, window.innerHeight - element.offsetHeight - margin);
    element.style.top = `${Math.min(Math.max(anchor.top, margin), lowest)}px`;
  }, [anchor.top, items.length, fanned]);

  if (fanned) {
    const pivot = anchor.pivot!;
    const spread = items.length * FAN_STEP;
    /*
     * Which way the fan points.
     *
     * Straight out from the strip, unless that would run it off the top or the bottom —
     * then it swings far enough to fit, which keeps every slice pointing back at the
     * button rather than sliding the whole ring away from it.
     */
    /*
     * How far to turn the fan so it fits on screen.
     *
     * Solved rather than nudged. The lowest point of the fan sits at
     * `pivot.y + OUTER·sin(spread/2 − turn)` and the highest at
     * `pivot.y − OUTER·sin(spread/2 + turn)`, so asking each to stay inside the
     * margins gives a range of turns that fit, and the answer is the one in that range
     * closest to no turn at all. An approximation got a fan one pixel off the bottom
     * of the window, which is exactly the kind of thing a margin is supposed to stop.
     */
    const turn = (() => {
      const margin = 12;
      const half = spread / 2;
      const reach = (room: number) => Math.asin(Math.max(-1, Math.min(1, room / FAN_OUTER)));
      const lowest = half - reach(window.innerHeight - margin - pivot.y);
      const highest = reach(pivot.y - margin) - half;
      if (lowest > highest) return (lowest + highest) / 2; // too tall to fit either way
      return Math.max(lowest, Math.min(0, highest));
    })();

    return createPortal(
      <div
        ref={ref}
        className="submenu"
        data-variant="fan"
        style={{ top: pivot.y - FAN_OUTER, left: pivot.x - FAN_OUTER }}
        onPointerEnter={onEnter}
        onPointerLeave={onLeave}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <svg
          width={FAN_OUTER * 2}
          height={FAN_OUTER * 2}
          viewBox={`${-FAN_OUTER} ${-FAN_OUTER} ${FAN_OUTER * 2} ${FAN_OUTER * 2}`}
          role="menu"
          aria-label={title}
        >
          {items.map(({ command, enabled, active }, index) => {
            const disabled = enabled !== true;
            // Counted DOWN from the top of the fan, so the group reads top to bottom
            // in the order it was declared. Angles here grow clockwise from north, and
            // the fan points left, so a bigger angle is a higher slice.
            const middle = FAN_AXIS + turn + spread / 2 - (index + 0.5) * FAN_STEP;
            const path = wedgePath({
              inner: FAN_INNER, outer: FAN_OUTER,
              from: middle - FAN_STEP / 2 + FAN_GAP,
              to: middle + FAN_STEP / 2 - FAN_GAP,
              corner: FAN_CORNER,
            });
            // Centred in the slice and left UPRIGHT. The fan points sideways, so the
            // slices are roughly horizontal anyway, and text turned to follow each one
            // is harder to read for no gain — the slice already says which is which.
            const at = onRing((FAN_INNER + FAN_OUTER) / 2, middle);
            return (
              <g
                key={command.id}
                className={`fan-item${active ? ' is-active' : ''}${disabled ? ' is-disabled' : ''}`}
                role="menuitem"
                tabIndex={disabled ? -1 : 0}
                aria-disabled={disabled || undefined}
                aria-label={command.title}
                data-command={command.id}
                style={{ animationDelay: `${index * 22}ms` }}
                onClick={() => { if (!disabled) onRun(command.id); }}
                onKeyDown={(e) => {
                  if (!disabled && (e.key === 'Enter' || e.key === ' ')) onRun(command.id);
                }}
              >
                <title>{disabled ? String(enabled) : (command.hint ?? command.title)}</title>
                <path className="fan-slice" d={path} />
                <text className="fan-text" x={at.x} y={at.y}>
                  <tspan className="fan-icon">{command.icon}</tspan>
                  <tspan className="fan-label" dx="7">{command.title}</tspan>
                </text>
              </g>
            );
          })}
        </svg>
      </div>,
      document.body,
    );
  }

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
      {items.map(({ command, enabled, active }) => {
        const disabled = enabled !== true;
        return (
          <button
            key={command.id}
            type="button"
            className={`submenu-item${active ? ' is-active' : ''}`}
            aria-pressed={active}
            disabled={disabled}
            title={disabled ? String(enabled) : (command.hint ?? command.title)}
            data-command={command.id}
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
