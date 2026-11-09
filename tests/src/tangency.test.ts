import { beforeAll, describe, expect, it } from 'vitest';
import { Sketch } from '@cardstock/document';
import { PlaneGcsSolver } from '@cardstock/kernel';

/**
 * Tangency between any two curves.
 *
 * GCS has a separate tangency for each pairing, and the adapter used to name the
 * line-to-circle one whatever was selected — so a circle on an arc died with "Expected
 * null or instance of Line, got an instance of Curve" and took the whole solve with it.
 */
let solver: PlaneGcsSolver;
beforeAll(async () => { solver = await PlaneGcsSolver.create(); }, 60_000);

const P = (s: Sketch, x: number, y: number, fixed = false) => s.addPoint(x, y, { fixed });
const centreOf = (s: Sketch, id: string) => {
  const c = s.entity(id) as { centre: string; radius: number };
  const p = s.entity(c.centre) as { x: number; y: number };
  return { x: p.x, y: p.y, radius: c.radius };
};
/** Centres `gap` apart means externally tangent; |r1 - r2| apart means internally. */
const apart = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.hypot(a.x - b.x, a.y - b.y);

describe('what can be tangent to what', () => {
  it('holds a circle on an arc', async () => {
    const s = new Sketch({ kind: 'origin', plane: 'xy' });
    const hub = P(s, 0, 0, true);
    const start = P(s, 30, 0), end = P(s, 0, 30);
    const arc = s.addArc(hub, 30, start, end, 0, Math.PI / 2);
    s.addConstraint({ type: 'radius', entity: arc, value: 30 });
    const ring = s.addCircle(P(s, 40, 25), 8);
    s.addConstraint({ type: 'radius', entity: ring, value: 8 });

    const result = await s.solve(solver, {}, undefined);
    expect(result.status).not.toBe('invalid');
    s.addConstraint({ type: 'tangent', a: ring, b: arc });
    const tangent = await s.solve(solver, {});

    expect(tangent.message).toBeUndefined();
    expect(['solved', 'converged']).toContain(tangent.status);
    expect(tangent.conflicting).toEqual([]);
    // Touching: the centres sit exactly the two radii apart.
    expect(apart(centreOf(s, ring), centreOf(s, arc))).toBeCloseTo(38, 4);
  }, 60_000);

  it('holds a circle on a circle, an arc on an arc, and a line on an arc', async () => {
    for (const [name, build] of [
      ['circle to circle', (s: Sketch) => {
        const a = s.addCircle(P(s, 0, 0, true), 20);
        const b = s.addCircle(P(s, 45, 0), 10);
        s.addConstraint({ type: 'radius', entity: a, value: 20 });
        s.addConstraint({ type: 'radius', entity: b, value: 10 });
        return [a, b] as const;
      }],
      ['arc to arc', (s: Sketch) => {
        const a = s.addArc(P(s, 0, 0, true), 20, P(s, 20, 0), P(s, 0, 20), 0, Math.PI / 2);
        const b = s.addArc(P(s, 45, 0), 10, P(s, 55, 0), P(s, 45, 10), 0, Math.PI / 2);
        s.addConstraint({ type: 'radius', entity: a, value: 20 });
        s.addConstraint({ type: 'radius', entity: b, value: 10 });
        return [a, b] as const;
      }],
      ['line to arc', (s: Sketch) => {
        const arc = s.addArc(P(s, 0, 0, true), 20, P(s, 20, 0), P(s, 0, 20), 0, Math.PI / 2);
        s.addConstraint({ type: 'radius', entity: arc, value: 20 });
        const line = s.addLine(P(s, -40, 26), P(s, 40, 26));
        return [line, arc] as const;
      }],
    ] as const) {
      const s = new Sketch({ kind: 'origin', plane: 'xy' });
      const [a, b] = build(s);
      s.addConstraint({ type: 'tangent', a, b });
      const result = await s.solve(solver, {});
      expect(result.message, name).toBeUndefined();
      expect(['solved', 'converged'], name).toContain(result.status);
    }
  }, 120_000);

  it('does not care which of the two was clicked first', async () => {
    // GCS wants the line, or the circle, in a particular slot; the user does not know
    // that and should not have to.
    for (const swap of [false, true]) {
      const s = new Sketch({ kind: 'origin', plane: 'xy' });
      const arc = s.addArc(P(s, 0, 0, true), 30, P(s, 30, 0), P(s, 0, 30), 0, Math.PI / 2);
      s.addConstraint({ type: 'radius', entity: arc, value: 30 });
      const ring = s.addCircle(P(s, 40, 25), 8);
      s.addConstraint({ type: 'radius', entity: ring, value: 8 });
      s.addConstraint(swap ? { type: 'tangent', a: arc, b: ring } : { type: 'tangent', a: ring, b: arc });
      const result = await s.solve(solver, {});
      expect(result.message, `swapped=${swap}`).toBeUndefined();
      expect(apart(centreOf(s, ring), centreOf(s, arc)), `swapped=${swap}`).toBeCloseTo(38, 4);
    }
  }, 60_000);
});

describe('a circle held on an arc', () => {
  it('slides along it when dragged, staying touching the whole way', async () => {
    // Tangency leaves one freedom — where round the arc it touches — so dragging the
    // circle should run it along the arc and nothing else.
    const s = new Sketch({ kind: 'origin', plane: 'xy' });
    const hub = P(s, 0, 0, true);
    const arc = s.addArc(hub, 30, P(s, 30, 0), P(s, 0, 30), 0, Math.PI / 2);
    s.addConstraint({ type: 'radius', entity: arc, value: 30 });
    const centre = P(s, 38, 0);
    const ring = s.addCircle(centre, 8);
    s.addConstraint({ type: 'radius', entity: ring, value: 8 });
    s.addConstraint({ type: 'tangent', a: ring, b: arc });
    await s.solve(solver, {});
    expect(apart(centreOf(s, ring), { x: 0, y: 0 })).toBeCloseTo(38, 4);

    // Walk the pointer round the quarter arc.
    const angles: number[] = [];
    for (let step = 1; step <= 12; step++) {
      const theta = (step / 12) * (Math.PI / 2);
      await s.solve(solver, {}, { point: centre, x: 38 * Math.cos(theta), y: 38 * Math.sin(theta) });
      const at = centreOf(s, ring);
      // Still touching, every frame: that is what "along the arc" means.
      expect(apart(at, { x: 0, y: 0 }), `step ${step}`).toBeCloseTo(38, 3);
      angles.push(Math.atan2(at.y, at.x));
      expect(s.entity(hub)).toMatchObject({ x: 0, y: 0 });
    }
    // And it actually travelled, rather than sitting at one end.
    expect(angles.at(-1)!).toBeGreaterThan(angles[0]! + 1.0);
    for (let i = 1; i < angles.length; i++) {
      expect(angles[i]!, `step ${i} went backwards`).toBeGreaterThanOrEqual(angles[i - 1]! - 1e-6);
    }
  }, 120_000);
});
