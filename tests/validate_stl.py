#!/usr/bin/env python3
"""Independent STL validation with trimesh (no AETHER code involved)."""
import glob, json, sys
import trimesh

manifest = json.load(open("samples/manifest.json"))
ok = True
for path in sorted(glob.glob("samples/*.stl")):
    name = path.split("/")[-1][:-4]
    m = trimesh.load(path)
    line = f"{name:18s} tris={len(m.faces):6d} watertight={m.is_watertight} winding={m.is_winding_consistent} volume={m.volume:10.2f} size={[round(float(x),3) for x in m.extents]}"
    good = m.is_watertight and m.is_winding_consistent and m.volume > 0
    if name in manifest:
        ref = manifest[name]
        err = abs(m.volume - ref["cadVolume"]) / ref["cadVolume"]
        good = good and err < 0.005 and all(abs(a - b) < 0.05 for a, b in zip(m.extents, ref["size"]))
        line += f" cadDelta={err*100:.3f}%"
    ok &= bool(good)
    print(("PASS " if good else "FAIL ") + line)
sys.exit(0 if ok else 1)
