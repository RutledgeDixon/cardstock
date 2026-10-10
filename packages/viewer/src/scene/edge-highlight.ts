import { Color } from 'three';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import type { TessellatedBody } from '@cardstock/types';

/**
 * Thicker lines over the edges being pointed at and the edges picked.
 *
 * A model's edges are drawn as plain LineSegments, and WebGL clamps `lineWidth` on
 * those to one pixel whatever is asked for — which is why the sketcher uses three's fat
 * lines instead. So an edge under the cursor changed colour and nothing else, and
 * against a shaded surface a one-pixel line is easy to lose.
 *
 * Rather than convert every body edge to a fat line — which would mean porting the
 * per-entity state shader and the picking that goes with it — only the edges that are
 * HOVERED or SELECTED are redrawn, on top, as an overlay. Nothing about how bodies are
 * built or picked changes, and the sketch view is untouched.
 */

/**
 * Thicker than the one pixel they replace, and deliberately thinner than the sketcher's
 * lines: in a sketch the geometry IS the subject, while here it is an edge of a solid
 * being pointed at. Hover is lighter than selection, so the two never read alike.
 */
const SELECTED_WIDTH = 3;
const HOVER_WIDTH = 2.4;

/** The colours WireMaterial uses, so an overlay matches the line it covers. */
const SELECTED = new Color(1.0, 0.62, 0.22);
const HOVERED = new Color(0.38, 0.68, 1.0);

/** One set of highlighted edges. */
class Overlay {
  readonly object: LineSegments2;
  #key = '\u0000';

  constructor(color: Color, linewidth: number, renderOrder: number, name: string) {
    this.object = new LineSegments2(new LineSegmentsGeometry(), new LineMaterial({
      color, linewidth, worldUnits: false,
      /*
       * Pulled towards the camera.
       *
       * An edge lies exactly where two faces meet, and at a CONCAVE corner the face on
       * the far side covers it: the highlight lost the depth test against geometry it
       * is supposed to be an edge of, so the inside corners of a pocket showed no
       * hover and no selection at all. Offsetting beats switching the depth test off,
       * which would draw the edges on the back of the solid straight through it. A fat
       * line is drawn as screen-space triangles, so the polygon offset applies to it.
       */
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    }));
    this.object.name = name;
    this.object.renderOrder = renderOrder;
    this.object.material.resolution.set(1, 1);
    this.object.visible = false;
  }

  setViewport(width: number, height: number): void {
    this.object.material.resolution.set(width, height);
  }

  update(
    bodies: readonly (readonly [string, TessellatedBody])[],
    wanted: ReadonlyMap<string, readonly number[]>,
  ): void {
    const key = [...wanted]
      .map(([id, indices]) => `${id}:${[...indices].sort().join(',')}`).sort().join('|');
    if (key === this.#key) return;
    this.#key = key;

    const positions: number[] = [];
    for (const [id, body] of bodies) {
      const indices = wanted.get(id);
      if (!indices || indices.length === 0) continue;
      const lit = new Set(indices);
      // One entity id per SEGMENT, and each segment is two vertices — six floats.
      for (let segment = 0; segment < body.edgeSegmentId.length; segment++) {
        if (!lit.has(body.edgeSegmentId[segment]!)) continue;
        const at = segment * 6;
        for (let i = 0; i < 6; i++) positions.push(body.edgePositions[at + i]!);
      }
    }

    // A fresh geometry every time: three caches the instance count on first bind and
    // replacing the attributes does not invalidate it, so a reused geometry silently
    // draws the wrong number of segments. See the note in sketch-view.ts.
    this.object.geometry.dispose();
    const geometry = new LineSegmentsGeometry();
    if (positions.length > 0) geometry.setPositions(positions);
    this.object.geometry = geometry;
    this.object.visible = positions.length > 0;
  }

  dispose(): void {
    this.object.geometry.dispose();
    this.object.material.dispose();
  }
}

export class EdgeHighlight {
  readonly #hovered = new Overlay(HOVERED, HOVER_WIDTH, 2, 'hovered-edges');
  readonly #selected = new Overlay(SELECTED, SELECTED_WIDTH, 3, 'selected-edges');

  /** Both sets, to add to a scene. */
  get objects(): readonly LineSegments2[] { return [this.#hovered.object, this.#selected.object]; }

  /** Fat lines are screen-space quads and need the viewport to size themselves. */
  setViewport(width: number, height: number): void {
    this.#hovered.setViewport(width, height);
    this.#selected.setViewport(width, height);
  }

  /**
   * Redraw for what is currently pointed at and picked.
   *
   * An edge that is both is drawn selected only, matching the rule the shaders use:
   * selection outranks hover, so the highlight does not change colour under the cursor.
   */
  update(
    bodies: readonly (readonly [string, TessellatedBody])[],
    selected: ReadonlyMap<string, readonly number[]>,
    hovered: { bodyId: string; index: number } | null,
  ): void {
    this.#selected.update(bodies, selected);
    const alreadySelected = hovered
      && (selected.get(hovered.bodyId) ?? []).includes(hovered.index);
    this.#hovered.update(
      bodies,
      hovered && !alreadySelected ? new Map([[hovered.bodyId, [hovered.index]]]) : new Map(),
    );
  }

  dispose(): void {
    this.#hovered.dispose();
    this.#selected.dispose();
  }
}
