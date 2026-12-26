# Voice and typed commands

Speech and text share one deterministic parser (`src/voice/parser.ts`), English only. Numbers may be spoken ("eighty", "two point five", "minus forty five"). Units: mm (default), cm, inches. A unit said once applies to the whole sentence.

| Group | Examples |
|---|---|
| Create | create a cube · create a 50 millimeter cube · create a box 80 by 50 by 20 · create a cylinder diameter 30 height 60 · create a sphere / cone / torus · create a hollow cylinder · create a rectangular plate |
| Select | select the cube · select the last object · select the top face · select all edges · select the vertical edges · select all objects · deselect |
| Transform | move · move it up 10 · move along x · lock the z axis · unlock · rotate 45 degrees around z · scale · make it twice as tall · set width to 80 · center the object · place it on the floor · reset rotation |
| Model | extrude this face by 10 · push this face inward · round the corners · round the vertical edges · set radius to 3 · chamfer this edge · create a hole · make a 12 millimeter hole in the center · cut through · make it hollow · set wall thickness to 2 · merge these objects · subtract the second object · intersect · duplicate · mirror across x · create a linear / circular pattern |
| Inspect | show / hide measurements · show wireframe · show me inside · hide section view · show volume · show surface area · measure this edge · front / top / isometric view · focus on selection · holographic / realistic / engineering view |
| Control | precision mode · enable / disable snapping · confirm · cancel · stop · stop listening · undo · redo · delete selected · save project |
| Print | prepare for printing · check printability · place on the print bed · slice at 0.2 · show layer 25 · next / previous layer · start print simulation · pause simulation · export stl · exit print mode |

**Safety**
- Spoken delete asks for "confirm".
- Low-confidence results ask for confirmation, with a stricter threshold for holes, shells, Booleans and delete.
- Only final results execute, and identical repeats within 1.5 s are ignored.
- Incomplete fragments ("create…") are joined with the next utterance.
- Ambiguous requests ("mirror it") ask a question instead of guessing.
- Interface sounds mute recogniser input while they play.

**Macros.** Command bar → Macros → record, save, edit the numbers, run.
