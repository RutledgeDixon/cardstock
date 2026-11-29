import { describe, expect, it } from 'vitest';
import { Sketch } from './sketch.js';
import {
  APPLICABLE_CONSTRAINTS, applyConstraint, constraintFromSelection, constraintNeeds,
  dimensionBlocker, type ApplicableConstraint,
} from './constrain.js';

/**
 * A selection either implies a constraint or it does not, and when it does not the user
 * needs to be told what to select instead.
 */
function square(): { sketch: Sketch; ids: Record<string, string> } {
  const sketch = new Sketch({ kind: 'origin', plane: 'xy' });
  sketch.addPoint(0, 0, { id: 'origin', fixed: true });
  const b = sketch.addPoint(20, 1);
  const c = sketch.addPoint(21, 20);
  const d = sketch.addPoint(1, 21);
  const bottom = sketch.addLine('origin', b);
  const right = sketch.addLine(b, c);
  const top = sketch.addLine(c, d);
  const left = sketch.addLine(d, 'origin');
  const centre = sketch.addPoint(10, 10);
  const circle = sketch.addCircle(centre, 4);
  const centre2 = sketch.addPoint(30, 10);
  const circle2 = sketch.addCircle(centre2, 6);
  return { sketch, ids: { b, c, d, bottom, right, top, left, centre, circle, centre2, circle2 } };
}

describe('constraints from a selection', () => {
  it('makes one line horizontal', () => {
    const { sketch, ids } = square();
    expect(applyConstraint(sketch, 'horizontal', [ids.bottom!])).toBeNull();
    expect(sketch.constraints.some((c) => c.type === 'horizontal')).toBe(true);
  });

  it('makes two lines parallel, and refuses one', () => {
    const { sketch, ids } = square();
    expect(applyConstraint(sketch, 'parallel', [ids.bottom!, ids.top!])).toBeNull();
    expect(applyConstraint(sketch, 'parallel', [ids.bottom!])).toBe('Select two or more lines');
  });

  it('fixes a point where it already is, not at the origin', () => {
    const { sketch, ids } = square();
    expect(applyConstraint(sketch, 'fix', [ids.b!])).toBeNull();
    const locks = sketch.constraints.filter((c) => c.type === 'lockX' || c.type === 'lockY');
    expect(locks).toHaveLength(2);
    // A fix must not MOVE anything: it pins the current position.
    expect(locks.map((c) => (c as { value: number }).value).sort((x, y) => x - y))
      .toEqual([1, 20]);
  });

  it('takes a line and a circle as tangent, but not two points', () => {
    const { sketch, ids } = square();
    expect(applyConstraint(sketch, 'tangent', [ids.bottom!, ids.circle!])).toBeNull();
    expect(applyConstraint(sketch, 'tangent', [ids.b!, ids.c!]))
      .toBe('Select a line and a circle, or two circles');
  });

  it('accepts equal for two lines or two circles, not one of each', () => {
    const { sketch, ids } = square();
    expect(applyConstraint(sketch, 'equal', [ids.bottom!, ids.top!])).toBeNull();
    expect(applyConstraint(sketch, 'equal', [ids.circle!, ids.circle2!])).toBeNull();
    expect(applyConstraint(sketch, 'equal', [ids.bottom!, ids.circle!]))
      .toBe('Select two or more lines, or two or more circles');
  });

  it('needs two points and a line to be symmetric', () => {
    const { sketch, ids } = square();
    expect(applyConstraint(sketch, 'symmetric', [ids.b!, ids.d!, ids.bottom!])).toBeNull();
    expect(applyConstraint(sketch, 'symmetric', [ids.b!, ids.d!]))
      .toBe('Select two points and a line');
  });

  it('gives every constraint a reason when the selection is empty', () => {
    // The reason is what a disabled button shows. One missing would be a dead end.
    const { sketch } = square();
    for (const type of APPLICABLE_CONSTRAINTS) {
      const result = constraintFromSelection(sketch, type as ApplicableConstraint, []);
      expect(result.ok, type).toBe(false);
      if (!result.ok) {
        expect(result.reason, type).toBe(constraintNeeds(type as ApplicableConstraint));
        expect(result.reason.length, type).toBeGreaterThan(0);
      }
    }
  });

  it('does not accept a line for coincident', () => {
    const { sketch, ids } = square();
    expect(applyConstraint(sketch, 'coincident', [ids.bottom!, ids.top!]))
      .toBe('Select two or more points');
    expect(applyConstraint(sketch, 'coincident', [ids.b!, ids.d!])).toBeNull();
  });
});

describe('a point on a circle', () => {
  const fresh = () => new Sketch({ kind: 'origin', plane: 'xy' });

  it('holds the point on the rim', () => {
    const sketch = fresh();
    const centre = sketch.addPoint(0, 0);
    const ring = sketch.addCircle(centre, 10);
    const p = sketch.addPoint(25, 3);
    expect(constraintFromSelection(sketch, 'pointOnCircle', [p, ring])).toEqual({
      ok: true, constraints: [{ type: 'pointOnCircle', point: p, circle: ring }],
    });
  });

  it('refuses an arc s own end, which is on it already', () => {
    const sketch = fresh();
    const centre = sketch.addPoint(0, 0);
    const start = sketch.addPoint(10, 0), end = sketch.addPoint(-10, 0);
    const arc = sketch.addArc(centre, 10, start, end, 0, Math.PI);
    expect(constraintFromSelection(sketch, 'pointOnCircle', [start, arc]))
      .toMatchObject({ ok: false, reason: expect.stringContaining('already an end') });
  });

  it('is what a point and a circle get, not tangent', () => {
    // Tangent used to accept a point and hand it to the solver as the LINE half of a
    // line-to-circle tangency. GCS rejected the primitive outright — "Expected null or
    // instance of Line, got an instance of Point" — and the whole sketch stopped
    // solving, so one wrong selection took the rest of the sketch with it.
    const sketch = fresh();
    const centre = sketch.addPoint(0, 0);
    const ring = sketch.addCircle(centre, 10);
    const p = sketch.addPoint(25, 3);
    expect(constraintFromSelection(sketch, 'tangent', [p, ring]))
      .toMatchObject({ ok: false, reason: expect.stringContaining('Point on circle') });
  });

  it('still allows a real tangency between a line and a circle', () => {
    const sketch = fresh();
    const centre = sketch.addPoint(0, 0);
    const ring = sketch.addCircle(centre, 10);
    const a = sketch.addPoint(-20, 10), b = sketch.addPoint(20, 10);
    const line = sketch.addLine(a, b);
    expect(constraintFromSelection(sketch, 'tangent', [line, ring])).toMatchObject({ ok: true });
  });
});

describe('more than two of the same thing', () => {
  /**
   * A relation among peers holds over any number of them, and the user should not have
   * to apply it a pair at a time. It is expressed as a CHAIN — first to second, second
   * to third — because every pair says the same thing more times, and the solver counts
   * each one: four lines would arrive six equalities deep and report themselves
   * over-constrained.
   */
  const lines = (n: number) => {
    const sketch = new Sketch({ kind: 'origin', plane: 'xy' });
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const a = sketch.addPoint(0, i * 10), b = sketch.addPoint(10 + i, i * 10);
      ids.push(sketch.addLine(a, b));
    }
    return { sketch, ids };
  };

  it('makes four lines equal with three constraints, not six', () => {
    const { sketch, ids } = lines(4);
    const result = constraintFromSelection(sketch, 'equal', ids);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.constraints).toHaveLength(3);
    expect(result.constraints).toEqual([
      { type: 'equal', a: ids[0], b: ids[1] },
      { type: 'equal', a: ids[1], b: ids[2] },
      { type: 'equal', a: ids[2], b: ids[3] },
    ]);
  });

  it('chains parallel and concentric the same way', () => {
    const { sketch, ids } = lines(3);
    expect(constraintFromSelection(sketch, 'parallel', ids)).toMatchObject({ ok: true });
    const circles = new Sketch({ kind: 'origin', plane: 'xy' });
    const rings = [5, 10, 15].map((r) => circles.addCircle(circles.addPoint(0, 0), r));
    const result = constraintFromSelection(circles, 'concentric', rings);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.constraints).toHaveLength(2);
  });

  it('lays several lines flat at once, one rule each', () => {
    const { sketch, ids } = lines(3);
    const result = constraintFromSelection(sketch, 'horizontal', ids);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.constraints).toHaveLength(3);
      expect(result.constraints.every((c) => c.type === 'horizontal')).toBe(true);
    }
  });

  it('pins several points at once', () => {
    const sketch = new Sketch({ kind: 'origin', plane: 'xy' });
    const pts = [sketch.addPoint(1, 2), sketch.addPoint(3, 4)];
    const result = constraintFromSelection(sketch, 'fix', pts);
    expect(result.ok).toBe(true);
    // lockX and lockY for each, at where it already is.
    if (result.ok) expect(result.constraints).toHaveLength(4);
  });

  it('still refuses a mix of kinds', () => {
    const sketch = new Sketch({ kind: 'origin', plane: 'xy' });
    const a = sketch.addPoint(0, 0), b = sketch.addPoint(10, 0);
    const line = sketch.addLine(a, b);
    const ring = sketch.addCircle(sketch.addPoint(40, 0), 5);
    // A length and a radius are not the same quantity.
    expect(constraintFromSelection(sketch, 'equal', [line, ring])).toMatchObject({ ok: false });
    // And a stray point in the selection is not a line.
    expect(constraintFromSelection(sketch, 'parallel', [line, a])).toMatchObject({ ok: false });
  });

  it('keeps perpendicular pairwise, which is all a plane allows', () => {
    const { sketch, ids } = lines(3);
    expect(constraintFromSelection(sketch, 'perpendicular', ids)).toMatchObject({ ok: false });
    expect(constraintFromSelection(sketch, 'perpendicular', ids.slice(0, 2))).toMatchObject({ ok: true });
  });
});

describe('what can be dimensioned', () => {
  /** An arc, a circle, a line and a loose point, all unrelated. */
  const shapes = () => {
    const sketch = new Sketch({ kind: 'origin', plane: 'xy' });
    const hub = sketch.addPoint(0, 0);
    const start = sketch.addPoint(30, 0), end = sketch.addPoint(0, 30);
    const arc = sketch.addArc(hub, 30, start, end, 0, Math.PI / 2);
    const ring = sketch.addCircle(sketch.addPoint(-50, 0), 10);
    const line = sketch.addLine(sketch.addPoint(-40, 45), sketch.addPoint(40, 45));
    const loose = sketch.addPoint(50, 40);
    return { sketch, arc, ring, line, loose, arcStart: start };
  };

  it('measures a point to an arc, whichever order they were picked', () => {
    // A blanket rule used to refuse ANY pair containing an arc, though a point
    // measures to an arc's rim exactly as it measures to a circle's.
    const { sketch, arc, loose } = shapes();
    expect(dimensionBlocker(sketch, [loose, arc])).toBeNull();
    expect(dimensionBlocker(sketch, [arc, loose])).toBeNull();
  });

  it('measures a line to an arc', () => {
    const { sketch, arc, line } = shapes();
    expect(dimensionBlocker(sketch, [line, arc])).toBeNull();
  });

  it('refuses two curves, which have no one distance between them', () => {
    // Allowed before, and it built nothing: the menu offered a dimension and
    // clicking it did nothing at all.
    const { sketch, arc, ring } = shapes();
    expect(dimensionBlocker(sketch, [ring, arc])).toMatch(/no one distance/);
  });

  it('refuses a curve s own end, which is zero away from it', () => {
    const { sketch, arc, arcStart, line } = shapes();
    expect(dimensionBlocker(sketch, [arcStart, arc])).toMatch(/already an end of that arc/);
    const ends = sketch.entity(line) as { p1: string };
    expect(dimensionBlocker(sketch, [ends.p1, line])).toMatch(/already an end of that line/);
  });

  it('takes a lone curve as its radius and a lone line as its length', () => {
    const { sketch, arc, ring, line, loose } = shapes();
    expect(dimensionBlocker(sketch, [arc])).toBeNull();
    expect(dimensionBlocker(sketch, [ring])).toBeNull();
    // A line alone means its length — the same dimension as picking its two ends.
    expect(dimensionBlocker(sketch, [line])).toBeNull();
    // A point alone measures nothing.
    expect(dimensionBlocker(sketch, [loose])).toMatch(/Select a circle or a line/);
  });

  it('will not measure the same line twice, or a reference edge at all', () => {
    const { sketch, line } = shapes();
    const ends = sketch.entity(line) as { p1: string; p2: string };
    sketch.addConstraint({ type: 'distance', a: ends.p1, b: ends.p2, value: 80 });
    expect(dimensionBlocker(sketch, [line])).toMatch(/already has a length/);
  });

  it('wants exactly one or two things', () => {
    const { sketch, arc, line, loose } = shapes();
    expect(dimensionBlocker(sketch, [])).toMatch(/Select a circle/);
    expect(dimensionBlocker(sketch, [arc, line, loose])).toMatch(/two things/);
  });
});

describe('midpoint', () => {
  it('holds a free point at the middle of a line', () => {
    const { sketch, ids } = square();
    const m = sketch.addPoint(9, 3);
    expect(applyConstraint(sketch, 'midpoint', [m, ids.bottom!])).toBeNull();
    expect(sketch.constraints.find((c) => c.type === 'midpoint'))
      .toMatchObject({ point: m, line: ids.bottom });
  });

  it('refuses a line\'s own end, and anything but one point and one line', () => {
    const { sketch, ids } = square();
    expect(applyConstraint(sketch, 'midpoint', [ids.b!, ids.bottom!]))
      .toBe('That point is an end of that line, not its middle');
    expect(applyConstraint(sketch, 'midpoint', [ids.bottom!])).toBe('Select a point and a line');
    expect(applyConstraint(sketch, 'midpoint', [ids.centre!, ids.bottom!, ids.top!]))
      .toBe('Select a point and a line');
  });

  it('will not stack on a point-on-line rule it already includes', () => {
    const { sketch, ids } = square();
    const m = sketch.addPoint(9, 1);
    expect(applyConstraint(sketch, 'pointOnLine', [m, ids.bottom!])).toBeNull();
    expect(applyConstraint(sketch, 'midpoint', [m, ids.bottom!]))
      .toBe('Remove the point-on-line rule first; midpoint includes it');
  });
});
