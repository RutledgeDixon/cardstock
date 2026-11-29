import { make_gcs_wrapper } from '@salusoft89/planegcs';
import type {
  Dimension, SketchConstraint, SketchGeometry, SolveRequest, SolveResult, SolverPort,
  SolveStatus, Vec2,
} from '@cardstock/types';

/**
 * SolverPort over PlaneGCS — FreeCAD's own 2D constraint solver, compiled to WASM.
 *
 * Reusing it turns Phase 6 from "write a constraint solver" into "drive one", which was
 * the single largest de-risking available (ADR-0003). This adapter translates our
 * contract into its API and, importantly, translates its diagnostics back into
 * *our* constraint ids, so an error names something the user actually placed.
 */

/** PlaneGCS SolveStatus: 0 Success, 1 Converged, 2 Failed, 3 SuccessfulSolutionInvalid. */
const STATUS: readonly SolveStatus[] = ['solved', 'converged', 'failed', 'invalid'];

type Gcs = Awaited<ReturnType<typeof make_gcs_wrapper>>;

let shared: Promise<Gcs> | null = null;

export function loadSolver(): Promise<Gcs> {
  shared ??= make_gcs_wrapper();
  return shared;
}

export class PlaneGcsSolver implements SolverPort {
  constructor(private readonly gcs: Gcs) {}

  static async create(): Promise<PlaneGcsSolver> {
    const gcs = await loadSolver();
    // The solver prints "Sketcher::RedundantSolving-DogLeg-" to stdout otherwise
    // (ADR-0003).
    (gcs as unknown as { debug_mode: number }).debug_mode = 0;
    return new PlaneGcsSolver(gcs);
  }

  /**
   * Solve, and when the caller is dragging, follow the pointer as closely as the
   * constraints allow.
   *
   * A drag is TWO MORE EQUATIONS — "this point's x is here, its y is here" — handed to
   * the solver alongside the sketch's own rules, and nothing else. DogLeg minimises the
   * squared error of everything at once, so each case falls out of the same mechanism:
   * a point that can reach the cursor lands on it exactly, a point that can only slide
   * along a line slides to the nearest place on that line, and a sketch with nothing
   * left to give does not move at all.
   *
   * Two earlier attempts got this wrong in opposite directions, and the second is why
   * dragging felt broken. SEEDING the point's position was only a suggestion, which the
   * solver undid whenever putting the point back was the smaller change. PINNING it as
   * a fixed point was a hard fact, which is a CONTRADICTION the moment the point cannot
   * reach the cursor — and a cursor is never exactly on the line a point is constrained
   * to, so that was every frame of such a drag. Each contradiction fell back to the
   * weak seed, which barely moved, and the point crept and jumped instead of sliding.
   *
   * Written as ordinary equations there is no contradiction to fall back from: an
   * equation that cannot be satisfied is simply one the least-squares answer does not
   * satisfy, which is exactly "as close to the pointer as it can get".
   */
  async solve(request: SolveRequest): Promise<SolveResult> {
    this.gcs.clear_data();

    const primitives: unknown[] = [];

    // Parameters first: a constraint referencing one by name needs it to exist already.
    for (const [name, value] of Object.entries(request.parameters)) {
      primitives.push({ type: 'param', name, value });
    }

    // Points first, then everything built on them.
    //
    // GCS resolves an id as the primitive is pushed, so a curve whose points come later
    // in the list fails with "sketch object pN not found". Declaration order used to be
    // good enough only because geometry was appended in the order it was drawn; the
    // moment an entity is rewritten in place — a circle trimmed into an arc, which then
    // references the rim points that were added after it — the order stops holding.
    // Sorting by kind here makes the adapter independent of it.
    const byKind = [...request.geometry].sort((a, b) =>
      Number(b.type === 'point') - Number(a.type === 'point'));
    for (const entity of byKind) primitives.push(...toPrimitives(entity));

    const lineStart = (lineId: string) => {
      const line = request.geometry.find((e) => e.id === lineId);
      return line?.type === 'line' ? line.p1 : lineId;
    };
    const typeOf = (id: string) => request.geometry.find((e) => e.id === id)?.type;
    const isArc = (id: string) => typeOf(id) === 'arc';
    const lineEnds = (lineId: string) => {
      const line = request.geometry.find((e) => e.id === lineId);
      return line?.type === 'line' ? { p1: line.p1, p2: line.p2 } : null;
    };
    for (const constraint of request.constraints) {
      primitives.push(...toGcsConstraints(constraint, lineStart, isArc, lineEnds, typeOf));
    }
    // The drag, as two more equations. Prefixed so the diagnostics filter drops them:
    // a drag the constraints will not grant is not a conflict the user created.
    if (request.drag) {
      const dragged = request.drag;
      primitives.push(
        { id: `${DRAG}x`, type: 'coordinate_x', p_id: dragged.point, x: dragged.x, temporary: true },
        { id: `${DRAG}y`, type: 'coordinate_y', p_id: dragged.point, y: dragged.y, temporary: true },
      );
      /*
       * And a faint "stay where you are" on everything else.
       *
       * Least squares minimises the residuals of the EQUATIONS, which are a mixture of
       * millimetres and radians, not the distance anything actually travels. So the
       * cheapest way to satisfy a pull was often to smear it across every free
       * parameter at once: dragging one end of a free arc slid its centre 10mm, grew
       * its radius and opened its sweep, all at the same time, when the user had asked
       * for none of those.
       *
       * Pinning each other point at its CURRENT position, weakly, puts the cost back
       * in millimetres: a solution that moves something far now costs more than one
       * that does not. The weight is small, so a real constraint still overrules it and
       * the pointer still wins — it only decides between answers the rules rate
       * equally, which is exactly the question least squares had no opinion about.
       */
      const centres = new Set(request.geometry.flatMap(
        (e) => (e.type === 'circle' || e.type === 'arc' ? [e.centre] : []),
      ));
      for (const entity of request.geometry) {
        if (entity.type !== 'point' || entity.fixed) continue;
        if (entity.id === dragged.point || !centres.has(entity.id)) continue;
        primitives.push(
          { id: `${HOLD}${entity.id}.x`, type: 'coordinate_x', p_id: entity.id, x: entity.x, temporary: true, scale: CENTRE_HOLD_WEIGHT },
          { id: `${HOLD}${entity.id}.y`, type: 'coordinate_y', p_id: entity.id, y: entity.y, temporary: true, scale: CENTRE_HOLD_WEIGHT },
        );
      }
    }
    // External circles are fixed in every respect; the centre is a fixed point already,
    // the radius needs pinning here since a circle primitive has no fixed flag.
    for (const entity of request.geometry) {
      if (entity.type === 'circle' && entity.external) {
        primitives.push({ id: `${entity.id}#fixed`, type: 'circle_radius', c_id: entity.id, radius: entity.radius });
      }
      // An arc's ends are only ON the arc if the rules say so; pushing the primitive
      // alone leaves three points and three numbers with nothing tying them together.
      if (entity.type === 'arc') {
        primitives.push({ id: `${entity.id}#rules`, type: 'arc_rules', a_id: entity.id });
      }
    }

    try {
      this.gcs.push_primitives_and_params(primitives as never);
    } catch (error) {
      return failure(request, error instanceof Error ? error.message : String(error));
    }

    let status: SolveStatus;
    try {
      status = STATUS[this.gcs.solve() as number] ?? 'failed';
      if (status === 'solved' || status === 'converged') this.gcs.apply_solution();
    } catch (error) {
      return failure(request, error instanceof Error ? error.message : String(error));
    }

    const points: Record<string, Vec2> = {};
    const radii: Record<string, number> = {};
    const angles: Record<string, { start: number; end: number }> = {};
    for (const entity of request.geometry) {
      if (entity.type === 'point') {
        const solved = this.gcs.sketch_index.get_sketch_point(entity.id);
        if (solved) points[entity.id] = { x: solved.x, y: solved.y };
      } else if (entity.type === 'circle') {
        const solved = this.gcs.sketch_index.get_sketch_circle(entity.id);
        if (typeof solved?.radius === 'number') radii[entity.id] = solved.radius;
      } else if (entity.type === 'arc') {
        const solved = this.gcs.sketch_index.get_sketch_arc(entity.id);
        if (typeof solved?.radius === 'number') radii[entity.id] = solved.radius;
        if (typeof solved?.start_angle === 'number' && typeof solved?.end_angle === 'number') {
          angles[entity.id] = { start: solved.start_angle, end: solved.end_angle };
        }
      }
    }

    // Map the solver's ids back to ours, dropping anything internal: a diagnostic must
    // name something the user actually placed.
    const ours = new Set(request.constraints.map((c) => c.id));
    const mine = (ids: string[]) =>
      [...new Set(ids.map(baseId).filter((id) => ours.has(id)))];

    return {
      status,
      dof: this.gcs.gcs.dof(),
      points,
      radii,
      angles,
      conflicting: mine(this.gcs.get_gcs_conflicting_constraints()),
      redundant: mine(this.gcs.get_gcs_redundant_constraints()),
    };
  }
}

/** Marks the temporary equations a drag adds, so they never reach a diagnostic. */
const DRAG = '__drag.';
const HOLD = '__hold.';
/**
 * A curve's CENTRE resists as hard as the pointer pulls.
 *
 * The centre is not on the curve: it is what the curve is drawn around, so moving it
 * moves the whole curve. Dragging a point on the rim should change the rim, not pick
 * the circle up and carry it — which is what spreading the pull evenly did.
 */
const CENTRE_HOLD_WEIGHT = 0.25;

/** Some constraints expand into several GCS ones, suffixed `id#n`. */
const baseId = (id: string): string => id.split('#')[0]!;

function failure(request: SolveRequest, message: string): SolveResult {
  // Hand back the geometry unchanged so the caller can still draw something.
  const points: Record<string, Vec2> = {};
  const radii: Record<string, number> = {};
  for (const entity of request.geometry) {
    if (entity.type === 'point') points[entity.id] = { x: entity.x, y: entity.y };
    else if (entity.type === 'circle' || entity.type === 'arc') radii[entity.id] = entity.radius;
  }
  return { status: 'invalid', dof: -1, points, radii, conflicting: [], redundant: [], message };
}

function toPrimitives(entity: SketchGeometry): unknown[] {
  switch (entity.type) {
    case 'point':
      return [{ id: entity.id, type: 'point', x: entity.x, y: entity.y, fixed: entity.fixed ?? false }];
    case 'line':
      return [{ id: entity.id, type: 'line', p1_id: entity.p1, p2_id: entity.p2 }];
    case 'circle':
      return [{ id: entity.id, type: 'circle', c_id: entity.centre, radius: entity.radius }];
    case 'arc':
      return [{
        id: entity.id, type: 'arc', c_id: entity.centre, radius: entity.radius,
        start_id: entity.start, end_id: entity.end,
        start_angle: entity.startAngle, end_angle: entity.endAngle,
      }];
  }
}

/** A dimension is passed straight through: a number is a literal, a string a parameter. */
const dim = (value: Dimension): number | string => value;

function toGcsConstraints(
  c: SketchConstraint, lineStart: (lineId: string) => string, isArc: (id: string) => boolean,
  lineEnds: (lineId: string) => { p1: string; p2: string } | null,
  typeOf: (id: string) => string | undefined,
): unknown[] {
  switch (c.type) {
    case 'coincident':
      return [{ id: c.id, type: 'p2p_coincident', p1_id: c.a, p2_id: c.b }];
    case 'horizontal':
      return [{ id: c.id, type: 'horizontal_l', l_id: c.line }];
    case 'vertical':
      return [{ id: c.id, type: 'vertical_l', l_id: c.line }];
    case 'parallel':
      return [{ id: c.id, type: 'parallel', l1_id: c.a, l2_id: c.b }];
    case 'perpendicular':
      return [{ id: c.id, type: 'perpendicular_ll', l1_id: c.a, l2_id: c.b }];
    case 'tangent': {
      /*
       * Routed by what the two things ARE, like a radius or an equality.
       *
       * GCS has a separate tangency for each pairing, and this used to name the
       * line-to-circle one whatever was selected: an arc arrived where a line was
       * expected and the solve died with "Expected null or instance of Line, got an
       * instance of Curve". The order the user clicked in is not the order GCS wants
       * either, so the pair is sorted here rather than asked of the user.
       */
      const kinds = { a: typeOf(c.a), b: typeOf(c.b) };
      const line = kinds.a === 'line' ? c.a : kinds.b === 'line' ? c.b : null;
      const curves = [c.a, c.b].filter((id) => typeOf(id) !== 'line');
      if (line !== null) {
        const curve = curves[0];
        if (curve === undefined) return []; // two lines are never tangent
        return isArc(curve)
          ? [{ id: c.id, type: 'tangent_la', l_id: line, a_id: curve }]
          : [{ id: c.id, type: 'tangent_lc', l_id: line, c_id: curve }];
      }
      const [first, second] = curves;
      if (first === undefined || second === undefined) return [];
      // Circle first where there is one: GCS's mixed form wants it that way round.
      const arcs = curves.filter(isArc);
      if (arcs.length === 2) {
        return [{ id: c.id, type: 'tangent_aa', a1_id: first, a2_id: second }];
      }
      if (arcs.length === 1) {
        const arc = arcs[0]!;
        return [{ id: c.id, type: 'tangent_ca', c_id: first === arc ? second : first, a_id: arc }];
      }
      return [{ id: c.id, type: 'tangent_cc', c1_id: first, c2_id: second }];
    }
    case 'equal': {
      // GCS's plain `equal` is for parameters, not entities: handing it entity ids
      // threw "unknown param" and the whole sketch failed to solve. Lines are equal
      // in length; circles and arcs in radius, each pairing its own constraint.
      const a = typeOf(c.a), b = typeOf(c.b);
      if (a === 'line' && b === 'line') return [{ id: c.id, type: 'equal_length', l1_id: c.a, l2_id: c.b }];
      if (a === 'circle' && b === 'circle') return [{ id: c.id, type: 'equal_radius_cc', c1_id: c.a, c2_id: c.b }];
      if (a === 'arc' && b === 'arc') return [{ id: c.id, type: 'equal_radius_aa', a1_id: c.a, a2_id: c.b }];
      if (a === 'circle' && b === 'arc') return [{ id: c.id, type: 'equal_radius_ca', c1_id: c.a, a2_id: c.b }];
      if (a === 'arc' && b === 'circle') return [{ id: c.id, type: 'equal_radius_ca', c1_id: c.b, a2_id: c.a }];
      return [];
    }
    case 'concentric':
      return [{ id: c.id, type: 'p2p_coincident', p1_id: c.a, p2_id: c.b }];
    case 'pointOnLine':
      return [{ id: c.id, type: 'point_on_line_pl', p_id: c.point, l_id: c.line }];
    case 'symmetric':
      return [{ id: c.id, type: 'p2p_symmetric_ppl', p1_id: c.a, p2_id: c.b, l_id: c.line }];
    case 'midpoint': {
      // The line's two ends mirrored through the point: one constraint that puts the
      // point both ON the line and halfway along it, which is what SolidWorks' Midpoint
      // relation and FreeCAD's point-symmetric constraint both are.
      const ends = lineEnds(c.line);
      return ends ? [{ id: c.id, type: 'p2p_symmetric_ppp', p1_id: ends.p1, p2_id: ends.p2, p_id: c.point }] : [];
    }
    case 'distance':
      return [{ id: c.id, type: 'p2p_distance', p1_id: c.a, p2_id: c.b, distance: dim(c.value) }];
    case 'pointLineDistance':
      return [{ id: c.id, type: 'p2l_distance', p_id: c.point, l_id: c.line, distance: dim(c.value) }];
    case 'lineLineDistance':
      // The gap between parallel lines is the distance from either end of one to the
      // other; parallelism itself is a separate constraint, added alongside.
      return [{ id: c.id, type: 'p2l_distance', p_id: lineStart(c.a), l_id: c.b, distance: dim(c.value) }];
    case 'circleLineDistance':
      return [{ id: c.id, type: 'c2ldistance', c_id: c.circle, l_id: c.line, dist: dim(c.value) }];
    case 'pointCircleDistance':
      return [{ id: c.id, type: 'p2cdistance', p_id: c.point, c_id: c.circle, distance: dim(c.value) }];
    case 'pointOnCircle':
      // Routed by what the curve IS, like a radius: an arc is a different primitive to
      // GCS even though it is the same rim to the user.
      return isArc(c.circle)
        ? [{ id: c.id, type: 'point_on_arc', p_id: c.point, a_id: c.circle }]
        : [{ id: c.id, type: 'point_on_circle', p_id: c.point, c_id: c.circle }];
    case 'radius':
      // Arcs have their own radius constraint in GCS; a circle's does not apply to them.
      return isArc(c.entity)
        ? [{ id: c.id, type: 'arc_radius', a_id: c.entity, radius: dim(c.value) }]
        : [{ id: c.id, type: 'circle_radius', c_id: c.entity, radius: dim(c.value) }];
    case 'sweep': {
      // How far round the arc goes: its end angle minus its start angle, which is the
      // arc's own definition of itself and needs nothing else to measure against.
      //
      // This used to be an angle from an AXIS — a construction line between the arc's
      // ends, with the centre on its perpendicular bisector — which took two equations
      // tying both ends to the axis direction, a pair of distance constraints holding
      // the axis ends on the circle, a rule for when the arc's ends WERE the axis ends
      // (say it twice and the solver sees a conflict), and a sign convention for which
      // side of the axis the bulge fell on. All of it to express one number the arc
      // already carries. The sign of the sweep now says which way round it goes, which
      // is the same thing the side-of-the-axis rule was for.
      if (typeof c.value !== 'number') return [];
      return [{
        id: c.id, type: 'difference',
        param1: { o_id: c.entity, prop: 'start_angle' },
        param2: { o_id: c.entity, prop: 'end_angle' },
        difference: (c.value * Math.PI) / 180,
      }];
    }
    case 'diameter':
      return isArc(c.entity)
        ? [{ id: c.id, type: 'arc_diameter', a_id: c.entity, diameter: dim(c.value) }]
        : [{ id: c.id, type: 'circle_diameter', c_id: c.entity, diameter: dim(c.value) }];
    case 'angle':
      return [{ id: c.id, type: 'l2l_angle_ll', l1_id: c.a, l2_id: c.b, angle: dim(c.value) }];
    case 'lockX':
      return [{ id: c.id, type: 'coordinate_x', p_id: c.point, x: dim(c.value) }];
    case 'lockY':
      return [{ id: c.id, type: 'coordinate_y', p_id: c.point, y: dim(c.value) }];
  }
}
