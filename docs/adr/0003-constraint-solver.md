# ADR-0003 — 2D constraint solver: PlaneGCS via WASM

**Status:** Accepted · **Date:** 2026-09-08 · **Phase:** 0 (Spike C)

## Context

Phase 6 (the sketcher) is the largest phase in the plan, and a geometric constraint
solver is the hard part of it. Writing one means a numerical Newton/Levenberg-Marquardt
solver plus degree-of-freedom analysis, conflict detection and redundancy detection —
months of work to reach the quality users take for granted. The alternative is to reuse
FreeCAD's PlaneGCS, the solver behind every FreeCAD sketch, compiled to WASM.

## Decision

Use **`@salusoft89/planegcs`** (v1.2.0), a WASM build of FreeCAD's PlaneGCS.

It lives in **`@cardstock/kernel`**, not `@cardstock/document`, behind a `SolverPort`
interface in `@cardstock/types` — the same treatment as OCCT, and for the same reason:
`document` stays pure so the sketch model can be unit-tested without WASM.
`tools/check-boundaries.mjs` now fails the build if `document` or `ui` imports it directly.

## Measurements

Measured with `tools/spikes/planegcs-spike.mjs`, since removed; recover it with `git show 4ec3fd5:tools/spikes/planegcs-spike.mjs`.

**Boot: 13 ms.** Negligible next to OCCT's 174 ms.

**Solving.** A rectangle given deliberately sloppy start points — (0.3, −0.2), (41, 1.7),
(38, 22), (−1.2, 19) — with horizontal/vertical/anchor/dimension constraints resolves in
**11 ms** to exactly (0,0) (40,0) (40,20) (0,20), dof 0.

**Parametric propagation, at sketch level.** Dimensions can reference *named parameters*
(`distance: 'W'`), and `set_sketch_param('W', …)` + re-solve updates the geometry in
**under 1 ms**. W := 55 measures 55.0000; W := 12.5 measures 12.5000. This is the
"change it and everything follows" promise, working at the sketch layer — and it maps
directly onto CARDstock's own parameter system.

**DOF reporting** is exact, which is what drives the under-constrained UI:

| sketch state | dof |
|---|---|
| line with one end pinned | 2 |
| + horizontal | 1 |
| + length | 0 (fully constrained) |

**Conflicts are named.** Two contradictory length constraints yield status `Failed`,
`has_gcs_conflicting_constraints() === true`, and `get_gcs_conflicting_constraints()`
returns `[23, 24]` — the offending constraint ids. Diagnostics can therefore point at the
exact constraints to delete rather than saying "over-constrained" and leaving the user to
hunt. Redundant and partially-redundant constraints have their own queries.

**Performance.** 60 chained rectangles (240 points, ~360 constraints): initial solve
**14 ms**, and a parameter change plus full re-solve **2 ms**. Comfortably interactive,
and far cheaper than the OCCT rebuild it will trigger (~62 ms per boolean, ADR-0001) —
so the solver will not be the bottleneck in sketch-driven editing.

## Consequences

- Phase 6 shrinks from "write a constraint solver" to "model sketches, infer constraints,
  and drive a solver" — the single largest de-risking in the plan.
- The full constraint catalogue we need exists: `p2p_coincident`, `horizontal_l`,
  `vertical_l`, `parallel`, `perpendicular_ll`, `tangent_*`, `equal`, `p2p_distance`,
  `p2l_distance`, `circle_radius`, `arc_radius`, `l2l_angle_ll`, `p2p_symmetric_*`,
  `point_on_line_pl`, `coordinate_x/y`, plus B-splines for later.
- **Ids must be strings.** The wrapper dispatches on `typeof val === 'string'` for
  `object_id` parameters; numeric ids fail with a misleading "unhandled parameter" error.
  `@cardstock/document` should therefore mint string ids for sketch entities.
- Licensing: PlaneGCS is LGPL, as is the OCCT build (ADR-0001). Fine for a WASM
  dependency loaded at runtime; worth a second look before any redistribution.
- The solver prints diagnostics to stdout (`Sketcher::RedundantSolving-DogLeg-`).
  Set `debug_mode = DebugMode.NoDebug` in the real integration.

## Amendment: reference dimensions, more distance kinds, and faces from a graph

**A new dimension is a reference.** Placing one shows the value as drawn and pins
nothing — it is dropped from the solve, so it takes no freedom away. Typing into it
makes it drive: the `reference` flag comes off, the label turns green, and the DOF
count goes down by one. Placing a dimension to *see* a length must never move the
sketch or lock it by accident.

**Two picks make a dimension, and the pair decides its kind.** Point–point is a
distance; point–line the gap; two parallel lines their spacing (with parallelism pinned
alongside, so the number keeps meaning something when driven) and two others their
angle; a circle against a line or a point measures from the rim, via PlaneGCS's
`c2ldistance` and `p2cdistance`. A circle picked twice, or once and then empty space,
is its radius.

**Profiles are faces of a planar graph**, not chains. Every segment is two half-edges;
from each unused one, walk by taking the leftmost turn at every vertex. Bounded regions
come out counter-clockwise, the outside of each connected piece clockwise and is
dropped. A junction is no longer "ambiguous": two triangles sharing a corner are two
regions, each its own face, and the kernel extrudes the compound into two solids.
Regions nest one level — a loop inside another is its hole — and the containment
sample is taken just inside an edge, because a shared vertex would test as inside both.
Loose segments still report as a gap, and three meeting at a point with nothing closed
is still refused rather than swept along a Y.

## Amendment: external references

A sketch can constrain against what it sits on. On an origin plane that is the two
axes through the origin; on a face it is the face's edges and corners, read from the
kernel (`faceOutline`) and projected into the sketch plane. They arrive as ordinary
sketch entities — fixed points, construction lines and circles — carrying an `external`
key, so every existing constraint works against them and nothing new is needed in the
solver beyond pinning an external circle's radius. The sketch feature re-projects them
on every rebuild before solving, keyed so a corner stays the same entity when the body
changes: a point coincident with it follows, and a constraint against an edge that no
longer exists fails loudly like any reference to deleted geometry. External geometry is
drawn muted, is pickable, cannot be dragged or deleted, and is never part of a profile.

## Amendment: what a drag is allowed to move

Dragging is the one place where a constraint solver's freedom works against it. Every
configuration satisfying the rules is equally valid, so "which one" is a question the
constraints do not answer, and the answer a user expects is: the one nearest where the
sketch already was.

Two attempts got this wrong in opposite directions before the third worked.

**Seeding** offered the cursor as the dragged point's initial guess. A guess is only a
suggestion, so the solver undid it whenever putting the point back was the smaller
change. The compensation was to translate the point's whole connected component before
solving — and that was worse, because the solver then settled on the nearest solution to
a state in which the entire sketch had already moved. Geometry with no relationship to
the drag kept the offset: pull the end of an arc and the far side of the part slid
sideways.

**Pinning** made the dragged point a FIXED point at the cursor. That is a hard fact, and
it is a contradiction the moment the point cannot reach the cursor — which is every
frame of dragging anything constrained to a line, because a cursor is never exactly on
that line. Each contradiction fell back to the weak seed, so the point barely moved,
then tipped somewhere else once the pull accumulated. A corner riding the origin axis
crept and jumped instead of sliding, and fifteen frames in twenty moved it not at all.

**The drag is now two more equations**, `coordinate_x` and `coordinate_y` on the dragged
point at the cursor, handed to the solver alongside the sketch's own rules. DogLeg
minimises the squared error of everything at once, so every case falls out of one
mechanism with no branches: a point that can reach the cursor lands on it exactly, a
point that can only slide reaches the nearest place on its line, and a sketch with
nothing left to give does not move. An equation that cannot be satisfied is not a
contradiction to recover from — it is simply one the least-squares answer does not
satisfy, which is the definition of "as close as the rules allow".

Two details make it work. The equations are **temporary**, so they take part in the
solve but not in PlaneGCS's conflict analysis — as plain driving constraints they were
judged to conflict with the user's own `pointOnLine`, which the solver then resolved
away, leaving the point stuck and the user's constraint wrongly flagged. And a
**CONVERGED** result is accepted: for a pull the rules cannot grant, converged is the
answer, and demanding an exact solve was what threw the compromise away.

Two guards remain outside the solver: only points are draggable, and a result in which
any point moved more than a few times the pointer's own travel is discarded as a jump to
another solution branch rather than a drag. Whether a point can move is left to the
solver rather than read from the DOF count, which can be a solve behind.

## Amendment: a dimension must not state what is already true

Placing a dimension between two parallel lines pinned parallelism alongside it, so the
measurement would keep meaning something if the value were later driven. It did not
check whether the rules already said so. Two lines each held HORIZONTAL are parallel
without being told, and telling them anyway is one more equation the solver counts: the
sketch reported itself over-constrained for a rule the user never added, and measuring
between two horizontal edges broke a sketch that was fine a moment before.

`alreadyParallel` answers the question properly before the rule is added. It treats the
two directional constraints as equivalence classes — every horizontal line is parallel
to every other — and walks the parallel relation transitively, because a is parallel to
b and b to c makes a parallel to c. The same reasoning is why peer constraints are built
as chains rather than every pair: stating a rule more than once is how a sketch ends up
over-constrained by its own helpers.

## Amendment: arcs measure themselves, and curves are divisible

Two changes that both come of asking geometry to say what it is rather than propping it
up with extra geometry.

**An arc's sweep is its own.** An arc used to be built on an AXIS: a construction line
between its two ends, two radii hung off the centre, and a sweep measured from the axis's
perpendicular bisector. That needed a sign convention for which side of the axis the
bulge fell on, a rule for when the arc's ends WERE the axis ends (state it twice and the
solver reports a conflict), two distance constraints holding the axis ends on the circle,
cascade rules so deleting either took the other, and a pick tie-break for the points that
ended up stacked. All to express one number the arc already carries. The sweep is now
`end angle − start angle`, solved as a plain difference of the arc's own two angle
parameters, and its SIGN is the direction — which is exactly what the side-of-the-axis
rule was standing in for. Drawing an arc is two clicks, each taking an existing point or
making one, with a driving sweep of 180°; add a radius dimension too and the ends give
instead. Schema 3 migrates v2 files, reading the new signed value from the angles the
file actually drew so no old convention has to be re-derived, and leaving the axis line
in place as an ordinary construction line because files hold constraints on it.

**A curve is cut by the points that lie on it.** The face tracer turns corners only where
segments share an end, so a curve another one merely touched part-way along was a wall:
a chord across a circle enclosed nothing, and a line running into the middle of another
left both sides open — a limitation a test recorded rather than fixed. Each curve is now
split at the points sitting on it, at the same tolerance that decides whether two ends
meet, and the regions follow from the existing trace with nothing else changed. Cuts are
deduplicated by position: a sketch has coincident points everywhere, and cutting twice in
one place leaves a zero-length piece, which is a self-loop in the graph that stops the
trace dead.

**Trimming is what the division is for.** The Trim tool takes away the piece of curve
under the cursor, and the surviving piece KEEPS THE CURVE'S IDENTITY — the same entity
id — so every constraint already placed on it goes on applying. A radius dimension on a
circle carries over to the arc the circle became with nothing to change, because the
solver routes a radius by what an entity IS rather than by what it was; the same turned
out to be true of tangency and the two circle-distance constraints, which PlaneGCS
accepts against an arc. The sweep is the deliberate exception and is left unconstrained:
a circle never had one, and an arc's old sweep measured a piece that no longer exists, so
carrying either forward would fight the trim that was just asked for. A curve nothing
touches has no pieces to choose between, so trimming it removes it — which is the answer
a user expects from clicking a lone circle with the tool.

Rewriting an entity in place turned up a latent trap worth recording: GCS resolves an id
as each primitive is pushed, so a curve whose points appear later in the list failed with
"sketch object pN not found". Declaration order held only as long as geometry was
appended in the order it was drawn, which stops being true the moment a circle becomes an
arc referencing rim points added after it. The adapter now pushes points before anything
built on them, and no longer depends on the order at all.

One thing this does NOT change is what a click SELECTS. Picking a rim still selects the
whole curve, so a constraint placed on it applies to the whole curve — which is right,
because after a trim the piece and the curve are the same thing.

## Amendment: a point on a rim, and drawing onto what is already there

"Point tangent to a circle" had no constraint behind it. Selecting a point and a circle
and asking for Tangent produced a line-to-circle tangency with the POINT as the line, and
GCS rejected the primitive outright — "Expected null or instance of Line, got an instance
of Point" — which failed the whole solve, so one wrong selection stopped the entire
sketch solving rather than just declining. There is now a `pointOnCircle` constraint,
routed by what the curve IS (`point_on_circle` for a circle, `point_on_arc` for an arc)
the same way a radius is, and Tangent refuses a point and says where to go instead.

Drawing now uses it. A click that lands on a curve rather than on a point places the new
point exactly ON that curve and holds it there — `pointOnCircle` for a rim,
`pointOnLine` for a line — so starting a line from a circle keeps meaning "from there"
after the circle changes. Previously the point merely happened to sit on the curve at the
moment it was drawn and the first upstream edit pulled the two apart. An existing point
still wins the snap, because snapping to the end of a line is how chains are built, and
attaching to the line instead would leave the chain open and add a rule nobody asked for.
The preview names what a click would attach to ("On circle") before it lands.

The Constrain BUTTON is gone from the sketch bar. Constrain is still a tool and still has
its ring sector; the button was a second way to reach something the right-click ring
already offers, and in use the ring is the one that gets used.
