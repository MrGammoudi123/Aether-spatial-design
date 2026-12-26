# Printing and slicing

**Profile** (editable example values): 220 × 220 × 250 mm, 0.4 mm nozzle, 0.2 mm layers, 1.75 mm filament, 2 walls, 4 top/bottom layers, 20 % infill.

**Sampling convention.** `N = ceil(H / h)`. Layer *i* spans `[i·h, min((i+1)·h, H)]` and is cut at the middle of that span. A 10.1 mm part at 0.2 mm gives 51 layers, the last 0.1 mm thick.

**Algorithm** (`src/printing/slicer.ts`)
1. Intersect each welded body with the plane. Vertices on the plane count as above.
2. Chain oriented segments by shared mesh edges. This needs no tolerance matching; open chains are counted and reported.
3. Union the bodies with Clipper (non-zero fill), keeping holes and islands.
4. Walls are polygon offsets of −(k + ½)·nozzle.
5. Solid skin is the fill area not covered by all N layers above and below. The rest gets lines or grid infill, clipped to the region, so it never crosses holes. Direction alternates.

**Estimates.** Filament = path length × nozzle width × layer height. Time = length / constant speed. There is no acceleration, retraction, heating, cooling, support or adhesion modelling. **No G-code is generated.**

**Simulation** replays the generated paths (instanced segments and nozzle). Above ~120k segments only outer walls are drawn.

**Printability checks.** Finite coordinates, indices, degenerate triangles, boundary and non-manifold edges, winding, signed volume, shells, build-volume fit, floating bodies (bounding-box test), overhangs over 45° (angle only), thin walls (≤500 ray samples, approximate), intersecting bodies (exact CAD common volume; not evaluated for meshes). No automatic mesh repair is offered.

**STL.** Binary or ASCII, millimetres, Z up, transforms applied, Draft/Standard/Fine tessellation (0.15 / 0.05 / 0.015 mm). The file is parsed back before download. Multiple bodies are separate shells and are not merged; overlapping bodies should be unioned first.
