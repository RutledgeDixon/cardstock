import { useEffect, useState } from 'react';
import {
  RADIAL_SECTORS,
  type CommandContext, type CommandRegistry, type CommandState,
  type ResolvedCommand, layoutRadial, sectorOffset,
} from '@cardstock/commands';
import { Submenu } from '../submenu/Submenu.js';

/**
 * The radial context menu.
 *
 * For things in 3D SPACE only, where there is room in every direction. The feature tree
 * opens a plain flyout instead: a ring centred on a row in the top-left corner was cut off
 * by two edges of the page.
 *
 * Right-click resolves what is under the cursor to a context, and the registry supplies
 * that context's commands in their DECLARED sectors — so a command is always in the same
 * direction and the flick becomes muscle memory. Overflow opens a flat searchable list.
 *
 * Each command is a segment of a ring rather than a floating pill: a wedge is a much
 * bigger target than a label, it shows exactly which direction it owns, and the ring
 * makes the fixed layout legible at a glance instead of something you infer from where
 * the labels happen to sit.
 */
export interface RadialMenuProps {
  registry: CommandRegistry;
  state: CommandState;
  context: CommandContext;
  at: { x: number; y: number };
  /**
   * Show exactly these instead of what the context resolves to — the constraints that
   * apply to a sketch selection, say. Sectors are laid out in the order given.
   */
  items?: readonly ResolvedCommand[];
  /** Read out for assistive tech in place of the context name. */
  label?: string;
  /**
   * One action for the hole in the middle, when there is one worth offering.
   *
   * The centre is otherwise just a label naming what was right-clicked, and it is the
   * shortest journey from the cursor — so it is where an action about the WHOLE of what
   * was clicked belongs, rather than taking a sector away from the ring. Absent, the
   * hole stays exactly as it was.
   */
  centre?: ResolvedCommand | null;
  onRun: (id: string) => void;
  onClose: () => void;
}

const INNER = 48;
const OUTER = 116;
/** Where the icon and label sit: the middle of the band. */
const MID = (INNER + OUTER) / 2;
/** Half the gap between neighbouring wedges, in radians. */
const GAP = 0.03;
const SPAN = (Math.PI * 2) / RADIAL_SECTORS;

/** A point on the ring, in the SVG's own coordinates. Angle is clockwise from north. */
const point = (radius: number, angle: number) => ({
  x: radius * Math.sin(angle),
  y: -radius * Math.cos(angle),
});

/** How much each of a wedge's four corners is rounded off, in SVG units. */
const CORNER = 7;

/**
 * One wedge of the ring: an arc out at the rim, back along the inner edge, with its
 * four corners rounded.
 *
 * Same shape, softer corners. Each corner is cut back along both of the edges that meet
 * there and bridged with a quadratic through where the corner used to be — so the arcs
 * stay arcs at the radii they always had, and only the last few units before each
 * corner change. The inner corners are cut back by a bigger ANGLE than the outer ones
 * for the same distance, since the same arc length is more of a turn on a smaller
 * radius.
 *
 * A 45-degree span never needs the large-arc flag; the sweep flags are 1 outbound and 0
 * back, which is what traces the band rather than a bow tie.
 */
function wedgePath(sector: number): string {
  const centre = sector * SPAN;
  const from = centre - SPAN / 2 + GAP;
  const to = centre + SPAN / 2 - GAP;

  // Keep the rounding smaller than the edges it has to fit between.
  const band = (OUTER - INNER) / 2;
  const r = Math.min(CORNER, band, ((to - from) * INNER) / 2);
  const outerStep = r / OUTER;
  const innerStep = r / INNER;

  const p = (radius: number, angle: number) => {
    const at = point(radius, angle);
    return `${at.x.toFixed(2)} ${at.y.toFixed(2)}`;
  };

  return [
    // Rim, from one rounded corner to the other.
    `M ${p(OUTER, from + outerStep)}`,
    `A ${OUTER} ${OUTER} 0 0 1 ${p(OUTER, to - outerStep)}`,
    `Q ${p(OUTER, to)} ${p(OUTER - r, to)}`,
    // Down the trailing edge.
    `L ${p(INNER + r, to)}`,
    `Q ${p(INNER, to)} ${p(INNER, to - innerStep)}`,
    // Back along the inner edge.
    `A ${INNER} ${INNER} 0 0 0 ${p(INNER, from + innerStep)}`,
    `Q ${p(INNER, from)} ${p(INNER + r, from)}`,
    // Up the leading edge to where it began.
    `L ${p(OUTER - r, from)}`,
    `Q ${p(OUTER, from)} ${p(OUTER, from + outerStep)}`,
    'Z',
  ].join(' ');
}

export function RadialMenu({
  registry, state, context, at, items, label, centre, onRun, onClose,
}: RadialMenuProps) {
  const [flyout, setFlyout] = useState<{
    items: readonly ResolvedCommand[]; title: string; at: { x: number; y: number };
  } | null>(null);
  const slots = layoutRadial(items ?? registry.forContext(context, state));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const extent = OUTER + 2;

  return (
    <div className="radial-scrim" onPointerDown={onClose} onContextMenu={(e) => e.preventDefault()}>
      <div
        className="radial"
        style={{ left: at.x, top: at.y }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <svg
          className="radial-ring"
          width={extent * 2}
          height={extent * 2}
          viewBox={`${-extent} ${-extent} ${extent * 2} ${extent * 2}`}
          role="menu"
          aria-label={label ?? `${context} actions`}
        >
          {slots.map((slot) => {
            if (!slot.command && !slot.overflow) return null;
            const offset = sectorOffset(slot.sector);
            const label = point(MID, slot.sector * SPAN);
            const flyoutAt = { x: offset.x * MID, y: offset.y * MID };

            const overflow = slot.overflow;
            const command = slot.command;
            const disabled = !overflow && slot.enabled !== true;
            const isGroup = !!command && registry.isGroup(command.id);

            const activate = () => {
              if (overflow) {
                setFlyout({ items: overflow, title: 'More', at: flyoutAt });
                return;
              }
              if (disabled) return;
              // A group opens its options in place rather than doing something.
              if (isGroup) {
                setFlyout({
                  items: registry.childrenOf(command!.id, state),
                  title: command!.title,
                  at: flyoutAt,
                });
                return;
              }
              onRun(command!.id);
              onClose();
            };

            const title = overflow ? 'More'
              : disabled ? String(slot.enabled)
              : (command!.hint ?? command!.title);

            return (
              <g
                key={overflow ? `more-${slot.sector}` : command!.id}
                className={`radial-item${disabled ? ' is-disabled' : ''}`}
                role="menuitem"
                tabIndex={disabled ? -1 : 0}
                aria-disabled={disabled || undefined}
                aria-label={overflow ? 'More' : command!.title}
                data-command={overflow ? undefined : command!.id}
                onClick={activate}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') activate(); }}
              >
                <title>{title}</title>
                <path className="radial-wedge" d={wedgePath(slot.sector)} />
                <text className="radial-icon" x={label.x} y={label.y - 7}>
                  {overflow ? '…' : command!.icon}
                </text>
                <text className="radial-label" x={label.x} y={label.y + 10}>
                  {overflow ? 'More' : `${command!.title}${isGroup ? ' ›' : ''}`}
                </text>
              </g>
            );
          })}
        </svg>

        {/* The hole in the middle: an action when one applies, otherwise the name of
            what was right-clicked. */}
        {centre && centre.enabled === true ? (
          <button
            type="button"
            className="radial-centre"
            data-command={centre.command.id}
            title={centre.command.hint ?? centre.command.title}
            onClick={() => { onRun(centre.command.id); onClose(); }}
          >
            <span className="radial-centre-icon" aria-hidden="true">{centre.command.icon}</span>
            <span className="radial-centre-label">{centre.command.title}</span>
          </button>
        ) : (
          <div className="radial-context">{context}</div>
        )}
      </div>

      {flyout && (
        <Submenu
          items={flyout.items}
          title={flyout.title}
          // Beside the sector it came from, so the eye does not have to re-find the menu.
          anchor={flyout.at.x < 0
            ? { top: at.y + flyout.at.y, right: window.innerWidth - (at.x + flyout.at.x) + 64 }
            : { top: at.y + flyout.at.y, left: at.x + flyout.at.x + 64 }}
          onRun={(id) => { onRun(id); onClose(); }}
        />
      )}
    </div>
  );
}
