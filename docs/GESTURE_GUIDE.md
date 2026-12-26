# Gesture guide

Voice or the toolbar chooses the operation; hands control it.

| Gesture | Effect |
|---|---|
| Point (index) | Hover a face or edge |
| Thumb–index pinch on an object | Select (Select tool) or start the active tool |
| Pinch and drag | Move (on the XY plane, or vertical with Z locked), rotate (horizontal drag + wrist roll), scale (up/down), parameter (fillet, hole, wall, face push), section position, print layer |
| Release | Commit (one undo entry) |
| Pinch empty space (Select tool) | Orbit the camera |
| Two pinching hands | Camera zoom; with Scale tool, uniform scale; with Rotate tool, turn about Z |
| Other hand pinching while dragging | Precision assist |
| Open palm | Released / disengaged |
| Closed fist held ~0.6 s | Freeze or resume spatial control |

**Safety.** Separate pinch on/off thresholds with two-frame hysteresis, One Euro smoothing, a dead zone and jump rejection. If tracking is lost the preview freezes. Reacquiring re-anchors without a jump. Releasing after a loss requires confirmation. After 2.5 s the operation is cancelled with geometry unchanged. Hiding the tab suspends interaction.

**Calibration** (Settings → Calibrate hand): open palm, pinch, horizontal range, vertical range. Each step can be skipped, and all can be repeated or reset. Only thresholds and bounds are stored.

**Rehearsal mode** (top bar, or Camera setup dialog): your pointer drives a synthetic hand through the same gesture engine. It is labelled on screen and is not camera tracking.

A webcam gives no reliable absolute depth. Movement uses ray-to-plane projection and screen-space parameters. For exact values, type or say numbers.
