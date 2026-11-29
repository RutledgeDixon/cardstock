import type { NewSketchConstraint, SketchConstraintType, SketchEntityId, SketchGeometry } from '@cardstock/types';
import type { Sketch } from './sketch.js';

/**
 * Turning a selection into a constraint.
 *
 * Every constraint needs particular things selected — two lines, a point and a circle —
 * and getting it wrong is the normal case while learning. So this lives here, headless
 * and tested, and it answers with a REASON when it cannot, which the UI shows on the
 * disabled button. "Perpendicular" greyed out with no explanation teaches nothing.
 */

export type ConstrainResult =
  | { readonly ok: true; readonly constraints: readonly NewSketchConstraint[] }
  | { readonly ok: false; readonly reason: string };

/** Constraints a user can apply to a selection, in the order they belong in a menu. */
export const APPLICABLE_CONSTRAINTS = [
  'coincident', 'horizontal', 'vertical', 'parallel', 'perpendicular',
  'tangent', 'equal', 'concentric', 'pointOnLine', 'midpoint', 'pointOnCircle', 'symmetric', 'fix',
] as const;

export type ApplicableConstraint = (typeof APPLICABLE_CONSTRAINTS)[number];

const LABELS: Record<ApplicableConstraint, string> = {
  coincident: 'Coincident',
  horizontal: 'Horizontal',
  vertical: 'Vertical',
  parallel: 'Parallel',
  perpendicular: 'Perpendicular',
  tangent: 'Tangent',
  equal: 'Equal',
  concentric: 'Concentric',
  pointOnLine: 'Point on line',
  midpoint: 'Midpoint',
  pointOnCircle: 'Point on circle',
  symmetric: 'Symmetric',
  fix: 'Fix in place',
};

/** What each one needs, phrased as the instruction to follow. */
const NEEDS: Record<ApplicableConstraint, string> = {
  coincident: 'Select two or more points',
  horizontal: 'Select one or more lines',
  vertical: 'Select one or more lines',
  parallel: 'Select two or more lines',
  perpendicular: 'Select two lines',
  tangent: 'Select a line and a circle, or two circles',
  equal: 'Select two or more lines, or two or more circles',
  concentric: 'Select two or more circles',
  pointOnLine: 'Select a point and a line',
  midpoint: 'Select a point and a line',
  pointOnCircle: 'Select a point and a circle',
  symmetric: 'Select two points and a line',
  fix: 'Select one or more points',
};

export const constraintLabel = (type: ApplicableConstraint): string => LABELS[type];
export const constraintNeeds = (type: ApplicableConstraint): string => NEEDS[type];

const isRound = (e: SketchGeometry): boolean => e.type === 'circle' || e.type === 'arc';

/**
 * Build the constraint(s) a selection implies, or say why it cannot.
 *
 * `fix` produces TWO constraints — pinning a point is lockX and lockY together — which is
 * why the result is a list rather than a single constraint.
 */
export function constraintFromSelection(
  sketch: Sketch,
  type: ApplicableConstraint,
  selection: Iterable<string>,
): ConstrainResult {
  const entities = [...selection]
    .map((id) => sketch.entity(id))
    .filter((e): e is SketchGeometry => e !== undefined);

  const no = (): ConstrainResult => ({ ok: false, reason: NEEDS[type] });
  const points = entities.filter((e) => e.type === 'point');
  const lines = entities.filter((e) => e.type === 'line');
  const round = entities.filter(isRound);

  const one = (c: NewSketchConstraint): ConstrainResult => ({ ok: true, constraints: [c] });

  /**
   * A relation among peers, over any number of them.
   *
   * Three lines are equal when the first equals the second and the second equals the
   * third: a CHAIN, not every pair. Saying it for every pair is the same rule written
   * more times, and the solver counts each one — so a four-line selection would arrive
   * six equalities deep and report itself over-constrained.
   */
  const chain = (
    among: readonly SketchGeometry[],
    make: (a: SketchEntityId, b: SketchEntityId) => NewSketchConstraint,
  ): ConstrainResult => ({
    ok: true,
    constraints: among.slice(1).map((entity, i) => make(among[i]!.id, entity.id)),
  });

  /** The same one-entity rule applied to each of them. */
  const each = (
    over: readonly SketchGeometry[],
    make: (id: SketchEntityId) => NewSketchConstraint,
  ): ConstrainResult => ({ ok: true, constraints: over.map((entity) => make(entity.id)) });

  switch (type) {
    case 'coincident':
      if (points.length < 2 || points.length !== entities.length) return no();
      return chain(points, (a, b) => ({ type: 'coincident', a, b }));

    case 'horizontal':
    case 'vertical': {
      // Each line stands alone, so any number of them can be laid flat at once.
      if (lines.length >= 1 && lines.length === entities.length) {
        return each(lines, (line) => ({ type, line }));
      }
      // Two points with nothing to join them still has a meaning: put them level. The
      // solver expresses that as a construction-free line only if one exists, so this
      // asks for the line instead of inventing geometry the user did not draw.
      return no();
    }

    case 'parallel':
      if (lines.length < 2 || lines.length !== entities.length) return no();
      return chain(lines, (a, b) => ({ type, a, b }));

    case 'perpendicular':
      // Pairwise by nature: three lines cannot all be at right angles in a plane.
      if (lines.length !== 2 || entities.length !== 2) return no();
      return one({ type, a: lines[0]!.id, b: lines[1]!.id });

    case 'tangent':
      // Curves only. A POINT used to be accepted here and handed to the solver as the
      // line half of a line-to-circle tangency, which failed the whole solve with
      // "Expected null or instance of Line, got an instance of Point" — so one bad
      // selection stopped the sketch solving at all. A point on a rim is
      // pointOnCircle, which is what the user meant.
      if (entities.length !== 2 || round.length === 0) return no();
      if (points.length > 0) {
        return { ok: false, reason: 'A point on a circle is "Point on circle"' };
      }
      if (lines.length + round.length !== 2) return no();
      return one({ type, a: entities[0]!.id, b: entities[1]!.id });

    case 'equal':
      // All lines, or all circles and arcs — never a mix, because a length and a
      // radius are not the same quantity and the solver has a different rule for each.
      if (lines.length >= 2 && lines.length === entities.length) {
        return chain(lines, (a, b) => ({ type, a, b }));
      }
      if (round.length >= 2 && round.length === entities.length) {
        return chain(round, (a, b) => ({ type, a, b }));
      }
      return no();

    case 'concentric':
      if (round.length < 2 || round.length !== entities.length) return no();
      return chain(round, (a, b) => ({ type, a, b }));

    case 'pointOnLine': {
      if (points.length !== 1 || lines.length !== 1) return no();
      const point = points[0]!, line = lines[0]!;
      // An endpoint is already on its own line; the constraint would be redundant and
      // the solver would count it against the sketch.
      if (line.p1 === point.id || line.p2 === point.id) {
        return { ok: false, reason: 'That point is already an end of that line' };
      }
      return one({ type, point: point.id, line: line.id });
    }

    case 'midpoint': {
      if (points.length !== 1 || lines.length !== 1 || entities.length !== 2) return no();
      const point = points[0]!, line = lines[0]!;
      // A line's end cannot also be its middle, short of the line having no length.
      if (line.p1 === point.id || line.p2 === point.id) {
        return { ok: false, reason: 'That point is an end of that line, not its middle' };
      }
      // Halfway along is already ON the line, so a point-on-line rule there is one
      // equation too many and the solver would flag the pair as redundant.
      if (sketch.constraints.some((c) => c.type === 'pointOnLine' && c.point === point.id && c.line === line.id)) {
        return { ok: false, reason: 'Remove the point-on-line rule first; midpoint includes it' };
      }
      return one({ type, point: point.id, line: line.id });
    }

    case 'pointOnCircle': {
      if (points.length !== 1 || round.length !== 1) return no();
      const point = points[0]!, circle = round[0]!;
      // An arc's own end is already on it; saying so again is one equation too many.
      if (circle.type === 'arc' && (circle.start === point.id || circle.end === point.id)) {
        return { ok: false, reason: 'That point is already an end of that arc' };
      }
      return one({ type, point: point.id, circle: circle.id });
    }

    case 'symmetric':
      if (points.length !== 2 || lines.length !== 1) return no();
      return one({
        type, a: points[0]!.id, b: points[1]!.id, line: lines[0]!.id,
      });

    case 'fix': {
      if (points.length < 1 || points.length !== entities.length) return no();
      // Pinned where they already are: a fix should not move anything, only stop it
      // moving. Two constraints per point, because pinning is lockX and lockY together.
      return {
        ok: true,
        constraints: points.flatMap((point) => (point.type === 'point' ? [
          { type: 'lockX' as const, point: point.id, value: point.x },
          { type: 'lockY' as const, point: point.id, value: point.y },
        ] : [])),
      };
    }
  }
}

/**
 * Whether the rules already force these two lines parallel.
 *
 * Two lines both held HORIZONTAL are parallel and nothing needs to say so; saying it
 * anyway is an equation the solver counts, and the sketch reports itself
 * over-constrained for a rule the user never added. Placing a dimension between two
 * parallel lines used to pin parallelism alongside it without checking, which is how
 * measuring between two horizontal edges broke a sketch that was fine a moment before.
 *
 * Parallelism travels: a is parallel to b and b to c makes a parallel to c, so this
 * walks the relation rather than looking for one constraint naming both lines.
 */
export function alreadyParallel(sketch: Sketch, a: SketchEntityId, b: SketchEntityId): boolean {
  if (a === b) return true;
  const direction = (id: SketchEntityId) => sketch.constraints.find(
    (c) => (c.type === 'horizontal' || c.type === 'vertical') && c.line === id,
  )?.type;
  const da = direction(a);
  if (da && da === direction(b)) return true;

  const reached = new Set([a]);
  for (const queue = [a]; queue.length > 0;) {
    const from = queue.pop()!;
    for (const constraint of sketch.constraints) {
      if (constraint.type !== 'parallel') continue;
      for (const [x, y] of [[constraint.a, constraint.b], [constraint.b, constraint.a]] as const) {
        if (x === from && !reached.has(y)) { reached.add(y); queue.push(y); }
      }
    }
  }
  return reached.has(b);
}

/**
 * Why a selection cannot be dimensioned, or null when it can.
 *
 * Kept beside the constraint rules, and away from the viewport, because it is a
 * question about a sketch rather than about a ring menu — and because the gate and the
 * builder had drifted apart in both directions. Any pair containing an arc was refused,
 * though a point or a line measures to an arc's rim exactly as it measures to a
 * circle's; and two circles were allowed, though there is no such dimension, so the
 * menu offered one and clicking it did nothing at all.
 */
export function dimensionBlocker(sketch: Sketch, selection: Iterable<string>): string | null {
  const ids = [...selection];
  const entities = ids.map((id) => sketch.entity(id));
  const pick = 'Select a circle or a line, or two things to measure between';

  if (ids.length === 0) return pick;
  if (ids.length === 1) {
    const only = entities[0];
    if (only && isRound(only)) return null;
    if (only?.type === 'line') {
      // A line alone means its length — the same dimension as picking its two ends.
      // A reference edge has both ends fixed, so its length is not the sketch's to set.
      if (only.external) return 'A reference line\'s length is fixed; dimension to it instead';
      const measured = sketch.constraints.some((c) => c.type === 'distance'
        && ((c.a === only.p1 && c.b === only.p2) || (c.a === only.p2 && c.b === only.p1)));
      return measured ? 'This line already has a length; edit or delete that one' : null;
    }
    return pick;
  }
  if (ids.length !== 2) return 'Select two things to measure between';
  const [a, b] = entities;
  if (!a || !b) return 'Select two things to measure between';

  // Two rims have no single gap: concentric, overlapping or apart, "the distance"
  // means something different each time.
  if (isRound(a) && isRound(b)) {
    return 'Two curves have no one distance; dimension each radius, or their centres';
  }

  // A curve's own end is zero away from it, which measures nothing.
  const ownEnd = (point: SketchGeometry, curve: SketchGeometry) => {
    if (point.type !== 'point') return false;
    if (curve.type === 'line') return curve.p1 === point.id || curve.p2 === point.id;
    return curve.type === 'arc' && (curve.start === point.id || curve.end === point.id);
  };
  if (ownEnd(a, b) || ownEnd(b, a)) {
    const curve = a.type === 'point' ? b : a;
    return `That point is already an end of that ${curve.type}`;
  }
  return null;
}

/** Apply a constraint to a selection. @returns the reason it could not, or null. */
export function applyConstraint(
  sketch: Sketch,
  type: ApplicableConstraint,
  selection: Iterable<string>,
): string | null {
  const result = constraintFromSelection(sketch, type, selection);
  if (!result.ok) return result.reason;
  for (const constraint of result.constraints) sketch.addConstraint(constraint);
  return null;
}

export type { SketchConstraintType };
