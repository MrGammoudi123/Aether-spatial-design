# Geometry engine

Kernel: OpenCascade via `replicad` / `replicad-opencascadejs` (`src/geometry/kernel.ts`).

**Primitives.** Box/cube, plate, cylinder, tube, sphere, cone or frustum, torus, plus imported STL mesh (non-parametric).

**Features (ordered, editable, removable).** Fillet, chamfer, planar face offset (boss or cut), hole (through or blind, with offsets), shell (one open face), sketch boss or pocket (rectangle, circle, polygon), Boolean union/subtract/intersect (the operand stays editable), mirror.

**References** are semantic, never triangle indices:
- Faces: a name ("top") for the outermost axis face, otherwise type + normal + position relative to the bounding box.
- Edges: "all", "vertical", "top", "bottom", edges of a face, or a list of signatures.
- A reference that no longer resolves marks the feature "Needs repair". It is skipped and earlier geometry is kept.

**Validation**
- Parameter ranges.
- Radius limit computed from adjacent planar face widths. OpenCascade can return a corrupt solid instead of throwing for oversize fillets.
- `BRepCheck_Analyzer`, positive volume, and no bounding-box growth for fillet or chamfer.
- Shell must reduce volume and leave a cavity. A hole must remove material.

**Booleans.** Disjoint union yields one body with two solids. Tangent or disjoint intersect, and disjoint subtract, are rejected.

**Measurements** come from the kernel: volume, area, edge length, circle radius. Imported meshes are labelled "mesh estimate". The two-point Measure tool snaps to edge ends, midpoints and circle centres.

**Limitations.** Rotation pivot is fixed at the primitive centre. The radius limit is exact for planar neighbourhoods; on curved neighbourhoods the kernel checks are the safeguard. Editing a parameter under a rotation can shift the pivot.
