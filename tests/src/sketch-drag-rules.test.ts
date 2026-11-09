import { beforeAll, describe, expect, it } from 'vitest';
import { Sketch, alreadyParallel, originPlaneExternals } from '@cardstock/document';
import { PlaneGcsSolver } from '@cardstock/kernel';

/**
 * The rules a sketch has to obey while it is being edited.
 *
 * All of these come from one real sketch — an H-shaped bracket whose bottom-left corner
 * rides the origin's horizontal axis — that misbehaved in three different ways at once.
 */
let solver: PlaneGcsSolver;
beforeAll(async () => { solver = await PlaneGcsSolver.create(); }, 60_000);

/** Two columns joined by a bar, every edge horizontal or vertical. */
function bracket() {
  const s = new Sketch({ kind: 'origin', plane: 'xy' });
  s.syncExternal(originPlaneExternals());
  const P = (x: number, y: number) => s.addPoint(x, y);
  const a = P(0, 0), b = P(20, 0), c = P(20, 40), d = P(0, 40);
  const e = P(107.5, 0), f = P(127.5, 0), g = P(127.5, 40), h = P(107.5, 40);
  const bl = P(20, 15), br = P(107.5, 15), tr = P(107.5, 25), tl = P(20, 25);
  const L = {
    leftBottom: s.addLine(a, b), leftRight: s.addLine(b, c), leftTop: s.addLine(c, d), leftLeft: s.addLine(d, a),
    rightBottom: s.addLine(e, f), rightRight: s.addLine(f, g), rightTop: s.addLine(g, h), rightLeft: s.addLine(h, e),
    barBottom: s.addLine(bl, br), barRight: s.addLine(br, tr), barTop: s.addLine(tr, tl), barLeft: s.addLine(tl, bl),
  };
  for (const id of [L.leftBottom, L.leftTop, L.rightBottom, L.rightTop, L.barBottom, L.barTop]) {
    s.addConstraint({ type: 'horizontal', line: id });
  }
  for (const id of [L.leftRight, L.leftLeft, L.rightRight, L.rightLeft, L.barRight, L.barLeft]) {
    s.addConstraint({ type: 'vertical', line: id });
  }
  s.addConstraint({ type: 'equal', a: L.leftBottom, b: L.rightBottom });
  s.addConstraint({ type: 'equal', a: L.leftLeft, b: L.rightLeft });
  s.addConstraint({ type: 'distance', a, b, value: 20 });
  s.addConstraint({ type: 'distance', a: bl, b: br, value: 87.5 });
  const axis = s.geometry.find((x) => x.external === 'axis:h')!.id;
  s.addConstraint({ type: 'pointOnLine', point: a, line: axis });
  return { s, corner: a, bl, br, tr, tl, L, axis };
}

const at = (s: Sketch, id: string) => {
  const e = s.entity(id) as { x: number; y: number };
  return { x: +e.x.toFixed(4), y: +e.y.toFixed(4) };
};

describe('dragging a point that can only slide', () => {
  it('follows the pointer along its line instead of creeping and jumping', async () => {
    /*
     * The corner is held on the origin's horizontal axis, so it can move in x and not
     * in y — and a cursor is never exactly on that line. Expressed as a PIN the drag
     * was a contradiction on every frame, and the fallback barely moved the point: it
     * sat still until the accumulated pull tipped it, then jumped. Measured here as
     * "did the point track the pointer", because that is what the user sees.
     */
    const { s, corner } = bracket();
    await s.solve(solver, {});
    let stuck = 0;
    for (let i = 1; i <= 20; i++) {
      const before = at(s, corner);
      // Dragged right, with the pointer a little off the line it must stay on.
      await s.solve(solver, {}, { point: corner, x: i * 1.5, y: 0.4 });
      const after = at(s, corner);
      if (before.x === after.x) stuck++;
      expect(after.x, `frame ${i}`).toBeCloseTo(i * 1.5, 3);
      expect(after.y, `frame ${i} must stay on the axis`).toBeCloseTo(0, 6);
    }
    expect(stuck).toBe(0);
  }, 120_000);

  it('does not move at all when the pointer asks for something forbidden', async () => {
    // Straight up, off the axis it is pinned to: x is free, y is not.
    const { s, corner } = bracket();
    await s.solve(solver, {});
    const before = at(s, corner);
    await s.solve(solver, {}, { point: corner, x: before.x, y: 25 });
    const after = at(s, corner);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
  }, 60_000);
});

describe('dragging an end of the bar', () => {
  it('lengthens it without turning anything inside out', async () => {
    // The bar's far end dragged right used to flip the short edge below it to the
    // wrong side of the long one: a different valid configuration, not a drag.
    const { s, br, tr, bl, tl } = bracket();
    await s.solve(solver, {});
    for (let i = 1; i <= 10; i++) await s.solve(solver, {}, { point: br, x: 107.5 + i * 2, y: 15 });
    expect(at(s, tr).y).toBeGreaterThan(at(s, br).y);
    expect(at(s, tl).y).toBeGreaterThan(at(s, bl).y);
    expect(at(s, br).x).toBeGreaterThan(at(s, bl).x);
  }, 120_000);
});

describe('dimensioning between two lines the rules already hold parallel', () => {
  it('knows they are parallel without being told', () => {
    const { s, L } = bracket();
    expect(alreadyParallel(s, L.barBottom, L.barTop)).toBe(true);
    expect(alreadyParallel(s, L.barLeft, L.barRight)).toBe(true);
    // Across the kinds, nothing is implied.
    expect(alreadyParallel(s, L.barBottom, L.barLeft)).toBe(false);
  });

  it('follows a chain of parallels', () => {
    const s = new Sketch({ kind: 'origin', plane: 'xy' });
    const mk = (y: number) => s.addLine(s.addPoint(0, y), s.addPoint(10, y));
    const [a, b, c] = [mk(0), mk(5), mk(10)];
    s.addConstraint({ type: 'parallel', a, b });
    s.addConstraint({ type: 'parallel', a: b, b: c });
    expect(alreadyParallel(s, a!, c!)).toBe(true);
  });

  it('stays solvable when the gap between two horizontals is pinned', async () => {
    // Measuring between the bar's two long sides used to add a parallel rule alongside
    // the dimension. Both sides are already horizontal, so that rule said nothing new,
    // and the sketch reported itself over-constrained for something nobody added.
    const { s, L } = bracket();
    await s.solve(solver, {});
    s.addConstraint({ type: 'lineLineDistance', a: L.barBottom, b: L.barTop, value: 10 });
    const result = await s.solve(solver, {});
    expect(result.redundant).toEqual([]);
    expect(result.conflicting).toEqual([]);
    expect(s.status).not.toBe('over-constrained');
  }, 60_000);
});

describe('dragging an arc that still has freedom', () => {
  /**
   * An arc with nothing holding it has five freedoms — centre, radius, and both end
   * angles — and a pull on one end can be answered by any mixture of them. Least
   * squares minimises the residuals of the EQUATIONS, which are a mixture of
   * millimetres and radians, not the distance anything travels; so the cheapest answer
   * smeared the pull across all five at once, sliding the centre 10 mm, growing the
   * radius and opening the sweep when the user had asked for none of it.
   *
   * A curve's centre is not on the curve: it is what the curve is drawn around, so
   * moving it picks the whole curve up and carries it. It now leans against being
   * moved by someone else's drag, which settles the question least squares had no
   * opinion about.
   */
  const freeArc = () => {
    const s = new Sketch({ kind: 'origin', plane: 'xy' });
    const centre = s.addPoint(0, 0);
    const start = s.addPoint(30, 0), end = s.addPoint(0, 30);
    const arc = s.addArc(centre, 30, start, end, 0, Math.PI / 2);
    return { s, centre, start, end, arc };
  };
  const shape = (s: Sketch, arc: string, centre: string) => {
    const a = s.entity(arc) as { radius: number; startAngle: number; endAngle: number };
    const c = s.entity(centre) as { x: number; y: number };
    return {
      radius: a.radius,
      sweep: ((a.endAngle - a.startAngle) * 180) / Math.PI,
      centre: { x: c.x, y: c.y },
    };
  };

  it('changes the radius and leaves the centre and the sweep alone', async () => {
    const { s, centre, start, arc } = freeArc();
    await s.solve(solver, {});
    const before = shape(s, arc, centre);
    // Pull one end straight outwards, 16 mm in eight moves.
    for (let i = 1; i <= 8; i++) await s.solve(solver, {}, { point: start, x: 30 + i * 2, y: 0 });
    const after = shape(s, arc, centre);

    expect(after.radius).toBeCloseTo(46, 1);          // followed the pointer
    expect(after.centre.x).toBeCloseTo(before.centre.x, 2);
    expect(after.centre.y).toBeCloseTo(before.centre.y, 2);
    expect(Math.abs(after.sweep - before.sweep)).toBeLessThan(1);
  }, 120_000);

  it('still lets the centre go where the user drags the centre itself', async () => {
    // Resisting someone ELSE's drag is not the same as being nailed down: grab the
    // centre and it goes where it is put.
    const { s, centre, arc } = freeArc();
    await s.solve(solver, {});
    for (let i = 1; i <= 8; i++) await s.solve(solver, {}, { point: centre, x: i * 2, y: i });
    const after = shape(s, arc, centre);
    expect(after.centre.x).toBeCloseTo(16, 1);
    expect(after.centre.y).toBeCloseTo(8, 1);
  }, 120_000);
});
