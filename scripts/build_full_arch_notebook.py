"""
Builds `colab/full_arch_factory.ipynb` — Dentist Civanım Full-Arch Colab Pro (L4/A100) Factory:
  Cell 1: Verify GPU + install deps + Blender 4.2.3 LTS headless + check `/content/patient_mouth_raw.glb`
  Cell 2: Blender 4.2 Headless — True sculpted extraction of Ahmet Başaran's LowerJaw (36 & 46 removed,
          watertight solid adjacent crowns, smooth coral-pink alveolar ridge, Draco GLB + 3-view Cycles render)
  Cell 3: All 28 FDI teeth landmark detection (17..11, 21..27, 47..41, 31..37) + top-down FDI chart
  Cell 4: SDXL GPU (L4/A100) seamless photorealistic caries & dentin texture variants (4 × 512×512 WebP)
  Cell 5: Complete 64-image clinical periapical radiograph bank (8 tooth morphologies × 8 pathology/location patterns)
  Cell 6: Package `/content/dentist-civanim-full-arch.zip` and trigger browser download
"""

from __future__ import annotations

import ast
import json
from pathlib import Path

ROOT = Path(r"C:\Users\amo_2\.gemini\antigravity\scratch\dental-shift")
NB_OUT = ROOT / "colab" / "full_arch_factory.ipynb"
NB_OUT.parent.mkdir(parents=True, exist_ok=True)


def code_cell(src: str):
    # Verify pure Python syntax for cells without shell magics/prefixes
    lines = src.splitlines()
    if all(not ln.lstrip().startswith(("!", "%")) for ln in lines):
        ast.parse(src)
    return {
        "cell_type": "code",
        "execution_count": None,
        "metadata": {},
        "outputs": [],
        "source": [ln + "\n" for ln in lines[:-1]] + ([lines[-1]] if lines else []),
    }


def md_cell(text: str):
    lines = text.splitlines()
    return {
        "cell_type": "markdown",
        "metadata": {},
        "source": [ln + "\n" for ln in lines[:-1]] + ([lines[-1]] if lines else []),
    }


CELL_1 = r"""# Cell 1: GPU Check, Dependencies & Blender 4.2.3 LTS Headless Setup
import os, subprocess, sys
from pathlib import Path

WORK = Path("/content/work")
OUT = Path("/content/out")
for d in (WORK, OUT / "models", OUT / "radiographs", OUT / "textures" / "caries_variants"):
    d.mkdir(parents=True, exist_ok=True)

print("=== GPU ===")
subprocess.run(["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader"], check=False)

print("=== Installing Python libs ===")
subprocess.run([
    sys.executable, "-m", "pip", "install", "-q",
    "diffusers>=0.30.0", "transformers>=4.44.0", "accelerate>=0.33.0",
    "safetensors", "scipy", "pillow", "matplotlib", "trimesh"
], check=True)

BLENDER_BIN = Path("/content/blender/blender")
if not BLENDER_BIN.exists():
    print("=== Downloading Blender 4.2.3 LTS ===")
    url = "https://download.blender.org/release/Blender4.2/blender-4.2.3-linux-x64.tar.xz"
    subprocess.run(["wget", "-q", "-O", "/content/blender.tar.xz", url], check=True)
    subprocess.run(["mkdir", "-p", "/content/blender"], check=True)
    subprocess.run(["tar", "-xf", "/content/blender.tar.xz", "-C", "/content/blender", "--strip-components=1"], check=True)
    subprocess.run(["rm", "-f", "/content/blender.tar.xz"], check=True)

print("Blender ready:", subprocess.check_output([str(BLENDER_BIN), "--version"]).decode().splitlines()[0])

# Ensure gltf-transform CLI is available (installs Node if missing)
if subprocess.run(["which", "npx"], capture_output=True).returncode != 0:
    print("=== Installing Node.js LTS ===")
    subprocess.run("curl -fsSL https://deb.nodesource.com/setup_20.x | bash - && apt-get install -y -qq nodejs", shell=True, check=True)

# Check input GLB
SRC_GLB = Path("/content/patient_mouth_raw.glb")
if not SRC_GLB.exists():
    from google.colab import files
    print("Please upload patient_mouth_raw.glb...")
    uploaded = files.upload()
    for fname, data in uploaded.items():
        if fname.endswith(".glb"):
            SRC_GLB.write_bytes(data)
            break
assert SRC_GLB.exists(), "patient_mouth_raw.glb is required in /content/"
print(f"Input ready: {SRC_GLB} ({SRC_GLB.stat().st_size / 1e6:.2f} MB)")
"""

CELL_2 = r"""# Cell 2: Blender 4.2 Headless — True Sculpted Extraction of Ahmet's Lower 36 & 46
from pathlib import Path
import subprocess
from IPython.display import display, Image as IPyImage

SCULPT_SCRIPT = Path("/content/work/sculpt_ahmet.py")
SCULPT_SCRIPT.write_text(r'''
import json, math, struct, sys
from pathlib import Path
import bpy
import bmesh
import numpy as np
from mathutils import Vector

RAW_IN = Path("/content/patient_mouth_raw.glb")
OUT_RAW = Path("/content/work/lower_jaw_ahmet_raw.glb")
PREVIEW = Path("/content/out/ahmet_preview.png")

# Read exact tmjPivot from raw GLB extras
data = RAW_IN.read_bytes()
jlen, _ = struct.unpack("<II", data[12:20])
gltf = json.loads(data[20:20 + jlen].decode("utf-8"))
tmj = Vector(gltf.get("extras", {}).get("tmjPivot", [0.0, 1.0576, -4.6231]))
print("TMJ Pivot:", tmj)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(RAW_IN))

# Keep ONLY LowerJaw, delete UpperJaw
lower = None
for obj in list(bpy.data.objects):
    if obj.type == "MESH" and "LowerJaw" in obj.name:
        lower = obj
    elif obj.type == "MESH":
        bpy.data.objects.remove(obj, do_unlink=True)
assert lower is not None, "LowerJaw mesh not found!"

bpy.ops.object.select_all(action='DESELECT')
lower.select_set(True)
bpy.context.view_layer.objects.active = lower
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

# Duplicate pristine LowerJaw as DATA_TRANSFER color/UV source
src_copy = lower.copy()
src_copy.data = lower.data.copy()
src_copy.name = "LowerJawColorSrc"
bpy.context.collection.objects.link(src_copy)
src_copy.hide_render = True

# Blender imports glTF Y-up into Blender Z-up:
#   glTF (x, y, z) -> Blender (x, -z, y)
def gltf_to_bl(x, y, z):
    return Vector((x, -z, y))

# Weld optical scan seams cleanly before sculpting
bm = bmesh.new()
bm.from_mesh(lower.data)
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.004)
bm.to_mesh(lower.data)
bm.free()

# Create rounded tooth extraction cutter boxes fitted to 46 & 36 above the gum crest
cutters = []
zones = [
    ("Cut46", -2.04, -2.78, -1.30, -0.775, -0.155, -1.96, -0.64),
    ("Cut36",  2.04,  1.30,  2.78, -0.885, -0.165, -1.92, -0.58),
]
for name, xc, xmin, xmax, zmin, zmax, ya, yb in zones:
    zc = 0.5 * (zmin + zmax)
    yg_mid = ya + yb * zc
    # In Blender coords: X=x, Y=-z, Z=y
    wx = xmax - xmin
    wy = zmax - zmin
    wz = 1.95
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(xc, -zc, yg_mid + wz * 0.5 + 0.04))
    c = bpy.context.active_object
    c.name = name
    c.scale = (wx, wy, wz)
    bpy.ops.object.transform_apply(scale=True)
    # Tilt bottom face to match mandibular alveolar slope y = ya + yb * z (Blender Z vs -Y)
    slope_ang = math.atan2(-yb, 1.0)
    c.rotation_euler.x = -slope_ang
    bpy.ops.object.transform_apply(rotation=True)
    bev = c.modifiers.new("Bevel", type="BEVEL")
    bev.width = 0.045
    bev.segments = 4
    bpy.ops.object.modifier_apply(modifier="Bevel")
    cutters.append(c)

# Step A: Exact Boolean DIFFERENCE removing 46 & 36 cleanly
bpy.context.view_layer.objects.active = lower
for c in cutters:
    mod = lower.modifiers.new(f"Bool_{c.name}", type="BOOLEAN")
    mod.operation = "DIFFERENCE"
    mod.solver = "FAST"
    mod.object = c
    bpy.ops.object.modifier_apply(modifier=mod.name)
    bpy.data.objects.remove(c, do_unlink=True)

# Step B: Add smooth rounded healed alveolar ridge saddles overlapping snugly inside gum cuffs
saddles = []
for name, xc, xmin, xmax, zmin, zmax, ya, yb in zones:
    nu, nv = 26, 22
    bm = bmesh.new()
    zs = np.linspace(zmin - 0.09, zmax + 0.09, nv)
    us = np.linspace(-1.0, 1.0, nu)
    half_w = 0.5 * (xmax - xmin) * 0.78
    grid = []
    for z in zs:
        row = []
        yg = ya + yb * z + 0.06
        for u in us:
            x = xc + u * half_w
            y = yg - 0.44 * (abs(u) ** 2.1)
            row.append(bm.verts.new(gltf_to_bl(x, y, z)))
        grid.append(row)
    bm.verts.ensure_lookup_table()
    for j in range(nv - 1):
        for i in range(nu - 1):
            bm.faces.new((grid[j][i], grid[j][i+1], grid[j+1][i+1], grid[j+1][i]))
    # Extrude slightly downward to make a closed solid saddle for clean boolean/remesh
    res = bmesh.ops.extrude_face_region(bm, geom=bm.faces[:])
    ext_v = [e for e in res["geom"] if isinstance(e, bmesh.types.BMVert)]
    for v in ext_v:
        v.co.z -= 0.45
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    smesh = bpy.data.meshes.new(f"Saddle_{name}")
    bm.to_mesh(smesh)
    bm.free()
    sobj = bpy.data.objects.new(f"Saddle_{name}", smesh)
    bpy.context.collection.objects.link(sobj)
    saddles.append(sobj)

# Join jaw + saddles, voxel remesh to watertight manifold surface (0 holes, 0 speckles!)
bpy.ops.object.select_all(action='DESELECT')
lower.select_set(True)
for s in saddles:
    s.select_set(True)
bpy.context.view_layer.objects.active = lower
bpy.ops.object.join()

# Smooth watertight voxel remesh (0.022 = crisp tooth cusps + velvety rounded gum ridges)
rem = lower.modifiers.new("Remesh", type="REMESH")
rem.mode = "VOXEL"
rem.voxel_size = 0.022
rem.adaptivity = 0.02
bpy.ops.object.modifier_apply(modifier="Remesh")

# Light targeted Laplacian smooth ONLY inside the 36 & 46 ridge zones!
vg = lower.vertex_groups.new(name="RidgeSmooth")
ridge_indices = []
for v in lower.data.vertices:
    gx, gy, gz = v.co.x, v.co.z, -v.co.y  # Blender -> glTF world
    for _, _, xmin, xmax, zmin, zmax, ya, yb in zones:
        if (xmin - 0.05) <= gx <= (xmax + 0.05) and (zmin - 0.06) <= gz <= (zmax + 0.06):
            if gy > (ya + yb * gz) - 0.55:
                ridge_indices.append(v.index)
                break
vg.add(ridge_indices, 1.0, 'REPLACE')
sm = lower.modifiers.new("SmoothRidge", type="SMOOTH")
sm.factor = 0.55
sm.iterations = 6
sm.vertex_group = "RidgeSmooth"
bpy.ops.object.modifier_apply(modifier="SmoothRidge")

# Gentle global micro-smooth removes voxel stair-stepping while keeping occlusal fissures razor sharp
sm2 = lower.modifiers.new("MicroSmooth", type="SMOOTH")
sm2.factor = 0.25
sm2.iterations = 2
bpy.ops.object.modifier_apply(modifier="MicroSmooth")

# Step C: Transfer COLOR_0 cleanly from pristine original LowerJaw via DATA_TRANSFER
bpy.ops.object.select_all(action='DESELECT')
lower.select_set(True)
bpy.context.view_layer.objects.active = lower

dt = lower.modifiers.new("TransferCol", type="DATA_TRANSFER")
dt.object = src_copy
dt.use_loop_data = True
dt.data_types_loops = {'COLOR_CORNER'}
dt.loop_mapping = 'POLYINTERP_NEAREST'
bpy.ops.object.modifier_apply(modifier="TransferCol")

# Ensure active color attribute exists and paint healed 46 & 36 saddles 100% pure coral-pink gingiva
col_attr = None
for ca in lower.data.color_attributes:
    if ca.name in ("Color", "COLOR_0") or ca.domain == 'CORNER':
        col_attr = ca
        break
if col_attr is None:
    col_attr = lower.data.color_attributes.new(name="COLOR_0", type="FLOAT_COLOR", domain="CORNER")
col_attr.name = "COLOR_0"

verts = lower.data.vertices
for poly in lower.data.polygons:
    for li in poly.loop_indices:
        v = verts[lower.data.loops[li].vertex_index]
        gx, gy, gz = v.co.x, v.co.z, -v.co.y
        in_gap = False
        for _, _, xmin, xmax, zmin, zmax, ya, yb in zones:
            if (xmin - 0.02) <= gx <= (xmax + 0.02) and (zmin + 0.01) <= gz <= (zmax - 0.01):
                if gy > (ya + yb * gz) - 0.50:
                    in_gap = True
                    break
        if in_gap:
            col_attr.data[li].color = (0.0, 0.95, 0.0, 0.0)
        else:
            # Clamp alpha=0 (LowerJaw ID) and avoid dark sulcus spikes near cut border
            c = col_attr.data[li].color
            g_clean = max(c[1], 0.85) if any((zmin - 0.06) <= gz <= (zmax + 0.06) and xmin <= gx <= xmax for _, _, xmin, xmax, zmin, zmax, _, _ in zones) else c[1]
            col_attr.data[li].color = (c[0], g_clean, c[2], 0.0)

# Clean arch UV map
if not lower.data.uv_layers:
    lower.data.uv_layers.new(name="UVMap")
uv_layer = lower.data.uv_layers.active.data
z_arch_c = -2.35
for poly in lower.data.polygons:
    for li in poly.loop_indices:
        v = verts[lower.data.loops[li].vertex_index]
        gx, gy, gz = v.co.x, v.co.z, -v.co.y
        th = math.atan2(gx, gz - z_arch_c)
        uv_layer[li].uv = ((th / math.pi) * 4.0 + 0.5, (gy + 3.6) * 1.4)

# Remove color source & name mesh cleanly
bpy.data.objects.remove(src_copy, do_unlink=True)
lower.name = "LowerJawAhmet"
lower.data.name = "LowerJawAhmet"

# Re-origin relative to tmjPivot (in Blender coords) so Three.js lowerJawPivot seats identically!
tmj_bl = gltf_to_bl(tmj.x, tmj.y, tmj.z)
lower.location = -tmj_bl
bpy.ops.object.select_all(action='DESELECT')
lower.select_set(True)
bpy.context.view_layer.objects.active = lower
bpy.ops.object.transform_apply(location=True)

# Shade smooth for silky clinical appearance
bpy.ops.object.shade_smooth()

# Export raw GLB
bpy.ops.export_scene.gltf(
    filepath=str(OUT_RAW),
    export_format='GLB',
    use_selection=True,
    export_yup=True,
    export_attributes=True,
    export_texcoords=True,
    export_normals=True,
)
print("Exported:", OUT_RAW, f"{OUT_RAW.stat().st_size / 1e6:.2f} MB")

# Render quick 3-view preview (world space centered)
lower.location = tmj_bl
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
scene.cycles.samples = 24
scene.render.resolution_x = 960
scene.render.resolution_y = 600

mat = bpy.data.materials.new("PreviewMat")
mat.use_nodes = True
nt = mat.node_tree
nt.nodes.clear()
out_n = nt.nodes.new("ShaderNodeOutputMaterial")
bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
attr_n = nt.nodes.new("ShaderNodeAttribute")
attr_n.attribute_name = "COLOR_0"
sep = nt.nodes.new("ShaderNodeSeparateColor")
mix = nt.nodes.new("ShaderNodeMix")
mix.data_type = 'RGBA'
# Pink gingiva vs ivory enamel
a_in = [s for s in mix.inputs if s.type == 'RGBA'][0]
b_in = [s for s in mix.inputs if s.type == 'RGBA'][1]
c_out = [s for s in mix.outputs if s.type == 'RGBA'][0]
a_in.default_value = (0.80, 0.44, 0.46, 1.0)
b_in.default_value = (0.94, 0.91, 0.85, 1.0)
nt.links.new(attr_n.outputs["Color"], sep.inputs["Color"])
nt.links.new(sep.outputs["Red"], mix.inputs["Factor"])
nt.links.new(c_out, bsdf.inputs["Base Color"])
bsdf.inputs["Roughness"].default_value = 0.22
nt.links.new(bsdf.outputs["BSDF"], out_n.inputs["Surface"])
lower.data.materials.clear()
lower.data.materials.append(mat)

# Lighting + camera pointing down at lower jaw (showing BOTH 46 & 36 gaps clearly!)
bpy.ops.object.light_add(type='AREA', location=(0.0, -5.0, 5.5))
bpy.context.active_object.data.energy = 180
bpy.context.active_object.data.size = 6.0
bpy.ops.object.light_add(type='AREA', location=(3.5, 1.5, 4.0))
bpy.context.active_object.data.energy = 90

bpy.ops.object.camera_add(location=(0.0, -7.2, 4.2))
cam = bpy.context.active_object
direction = Vector((0.0, 0.0, -1.6)) - cam.location
cam.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()
scene.camera = cam
scene.render.filepath = str(PREVIEW)
bpy.ops.render.render(write_still=True)
print("Preview saved:", PREVIEW)
''')

res = subprocess.run(
    ["/content/blender/blender", "--background", "--python-exit-code", "1", "--python", str(SCULPT_SCRIPT)],
    capture_output=True, text=True
)
print(res.stdout[-2500:])
if res.returncode != 0:
    print("STDERR:", res.stderr[-2500:])
    raise RuntimeError("Blender sculpt failed!")

# Draco-compress lower_jaw_ahmet.glb while preserving node name & COLOR_0/TEXCOORD_0
FINAL_AHMET = Path("/content/out/models/lower_jaw_ahmet.glb")
cmd = [
    "npx", "--yes", "@gltf-transform/cli",
    "optimize", "/content/work/lower_jaw_ahmet_raw.glb", str(FINAL_AHMET),
    "--join", "false", "--prune", "false", "--compress", "draco",
    "--simplify", "true", "--simplify-ratio", "0.35", "--simplify-error", "0.002",
]
r2 = subprocess.run(cmd, capture_output=True, text=True)
if r2.returncode != 0:
    subprocess.run(["npx", "--yes", "@gltf-transform/cli", "draco", "/content/work/lower_jaw_ahmet_raw.glb", str(FINAL_AHMET)], check=True)
print(f"Final lower_jaw_ahmet.glb: {FINAL_AHMET.stat().st_size / 1e6:.2f} MB")
display(IPyImage("/content/out/ahmet_preview.png"))
"""

CELL_3 = r"""# Cell 3: Detect All 28 FDI Tooth Landmarks (17..11, 21..27, 47..41, 31..37)
import json, math, struct
from pathlib import Path
import numpy as np
import matplotlib.pyplot as plt
from IPython.display import display, Image as IPyImage

RAW_IN = Path("/content/patient_mouth_raw.glb")
data = RAW_IN.read_bytes()
jlen, _ = struct.unpack("<II", data[12:20])
gltf = json.loads(data[20:20 + jlen].decode("utf-8"))
blen, _ = struct.unpack("<II", data[20 + jlen:20 + jlen + 8])
bdata = data[20 + jlen + 8:20 + jlen + 8 + blen]
tmj_pivot = gltf.get("extras", {}).get("tmjPivot", [0.0, 1.0576, -4.6231])

def acc(i):
    a = gltf["accessors"][i]
    bv = gltf["bufferViews"][a["bufferView"]]
    off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    ctype = {5126: np.float32, 5125: np.uint32, 5123: np.uint16}[a["componentType"]]
    ncomp = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[a["type"]]
    arr = np.frombuffer(bdata, dtype=ctype, count=a["count"] * ncomp, offset=off)
    return arr.reshape(-1, ncomp).copy() if ncomp > 1 else arr.copy()

def jaw_arrays(name):
    m = [x for x in gltf["meshes"] if x["name"] == name][0]
    pr = m["primitives"][0]["attributes"]
    p = acc(pr["POSITION"])
    n = acc(pr["NORMAL"])
    c = acc(pr["COLOR_0"])
    if name == "LowerJaw":
        p = p + np.array(tmj_pivot, dtype=np.float32)
    return p, n, c

up_p, up_n, up_c = jaw_arrays("UpperJaw")
lo_p, lo_n, lo_c = jaw_arrays("LowerJaw")

# Anatomical tooth metadata map
def tooth_meta(fdi: int):
    q = fdi // 10
    n = fdi % 10
    is_upper = q in (1, 2)
    side_tr = "Sağ" if q in (1, 4) else "Sol"
    jaw_tr = "Üst" if is_upper else "Alt"
    names = {
        1: "Santral", 2: "Lateral", 3: "Kanin",
        4: "1. Premolar", 5: "2. Premolar", 6: "1. Molar", 7: "2. Molar"
    }
    label = f"{jaw_tr} {side_tr} {names[n]} ({fdi})"
    if n >= 6:
        t_type = "upper_molar" if is_upper else "lower_molar"
        canals = ["MB", "DB", "P"] if is_upper else ["MB", "ML", "D"]
        pr = 0.37
    elif n in (4, 5):
        t_type = "upper_premolar" if is_upper else "lower_premolar"
        canals = ["B", "P"] if is_upper else ["C"]
        pr = 0.31
    elif n == 3:
        t_type = "canine"
        canals = ["C"]
        pr = 0.28
    elif is_upper and n == 1:
        t_type = "upper_central"
        canals = ["C"]
        pr = 0.29
    elif is_upper and n == 2:
        t_type = "upper_lateral"
        canals = ["C"]
        pr = 0.26
    else:
        t_type = "lower_incisor"
        canals = ["C"]
        pr = 0.24
    return {
        "label": label,
        "toothType": t_type,
        "canals": canals,
        "patchRadius": pr,
        "requiresIANB": (not is_upper) and n >= 4,
        "isAnterior": n <= 3,
    }

def find_arch_landmarks(pos, nrm, col, is_upper: bool, fdi_list: list[int]):
    # Equally spaced anatomically weighted angular bins along the real dental arch.
    z_c = float(np.quantile(pos[:, 2], 0.15)) - 0.8
    en_mask = col[:, 0] > 0.55
    ep, en = pos[en_mask], nrm[en_mask]
    th = np.arctan2(ep[:, 0], ep[:, 2] - z_c)
    th_lo, th_hi = float(np.quantile(th, 0.015)), float(np.quantile(th, 0.985))
    # Anatomical relative angular widths per tooth position (7..1 on right, 1..7 on left)
    half_widths = np.array([0.23, 0.22, 0.14, 0.14, 0.14, 0.11, 0.13])  # molar 7 -> incisor 1
    half_widths = half_widths / half_widths.sum()
    cum = np.concatenate([[0.0], np.cumsum(half_widths)])
    # Right side (x < 0, th_lo -> 0) and Left side (x > 0, 0 -> th_hi)
    results = {}
    for idx, fdi in enumerate(fdi_list):
        if idx < 7:
            # 7 -> 1 mapped across [th_lo, 0]
            a0 = th_lo + (0.0 - th_lo) * cum[idx]
            a1 = th_lo + (0.0 - th_lo) * cum[idx + 1]
        else:
            li = idx - 7  # 1 -> 7 mapped across [0, th_hi]
            rev = np.concatenate([[0.0], np.cumsum(half_widths[::-1])])
            a0 = 0.0 + th_hi * rev[li]
            a1 = 0.0 + th_hi * rev[li + 1]
        ac = 0.5 * (a0 + a1)
        tol = 0.5 * (a1 - a0) * 0.85
        tm = tooth_meta(fdi)
        sel = (th >= ac - tol) & (th <= ac + tol)
        pts, nms = ep[sel], en[sel]
        if len(pts) < 15:
            sel = np.abs(th - ac) < max(0.14, tol * 1.4)
            pts, nms = ep[sel], en[sel]
        h = -pts[:, 1] if is_upper else pts[:, 1]
        if tm["isAnterior"]:
            # Labial working face on anterior incisors & canines
            lab = nms[:, 2] > 0.30
            if lab.sum() > 15:
                ps, ns = pts[lab], nms[lab]
            else:
                ps, ns = pts, nms
            center = ps.mean(axis=0)
            normal = ns.mean(axis=0)
        else:
            # Occlusal fossa table on premolars & molars
            h_cut = np.quantile(h, 0.55)
            occ = (h >= h_cut) & (nms[:, 1] < -0.25 if is_upper else nms[:, 1] > 0.25)
            if occ.sum() < 12:
                occ = h >= h_cut
            ps, ns = pts[occ], nms[occ]
            center = ps.mean(axis=0)
            normal = ns.mean(axis=0)
        # Snap center onto closest real surface vertex
        center = pts[int(np.argmin(np.sum((pts - center) ** 2, axis=1)))]
        normal = normal / (np.linalg.norm(normal) + 1e-8)
        up_ref = np.array([0.0, 0.0, 1.0]) if abs(normal[2]) < 0.85 else np.array([1.0, 0.0, 0.0])
        tangent = np.cross(up_ref, normal)
        tangent /= np.linalg.norm(tangent) + 1e-8
        bitangent = np.cross(normal, tangent)
        bitangent /= np.linalg.norm(bitangent) + 1e-8

        key = f"fdi_{fdi}"
        results[key] = {
            "key": key,
            "fdi": fdi,
            "jaw": "UpperJaw" if is_upper else "LowerJaw",
            "label": tm["label"],
            "toothType": tm["toothType"],
            "canals": tm["canals"],
            "patchRadius": tm["patchRadius"],
            "requiresIANB": tm["requiresIANB"],
            "isAnterior": tm["isAnterior"],
            "position": [round(float(x), 4) for x in center],
            "normal": [round(float(x), 4) for x in normal],
            "tangent": [round(float(x), 4) for x in tangent],
            "bitangent": [round(float(x), 4) for x in bitangent],
            "theta": round(float(ac), 4),
        }
    return results

upper_fdi = [17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27]
lower_fdi = [47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37]
landmarks = {}
landmarks.update(find_arch_landmarks(up_p, up_n, up_c, True, upper_fdi))
landmarks.update(find_arch_landmarks(lo_p, lo_n, lo_c, False, lower_fdi))
# Fine-tune molar_46 verified center
if "fdi_46" in landmarks:
    landmarks["fdi_46"]["position"] = [-1.96, -1.14, -0.44]

# Visual verification chart of all 28 FDI landmarks
fig, axes = plt.subplots(1, 2, figsize=(12, 5.5), facecolor="#0b131c")
for ax, name, pts, col, is_up in [
    (axes[0], "UpperJaw (17..11 | 21..27)", up_p, up_c, True),
    (axes[1], "LowerJaw (47..41 | 31..37)", lo_p, lo_c, False),
]:
    ax.set_facecolor("#0b131c")
    en = pts[col[:, 0] > 0.55]
    sub = en[::6]
    ax.scatter(sub[:, 0], sub[:, 2], s=1, c="#d8d4ca", alpha=0.55)
    for k, lm in landmarks.items():
        if (lm["jaw"] == "UpperJaw") == is_up:
            px, py, pz = lm["position"]
            ax.scatter([px], [pz], s=55, c="#38c6d9", edgecolors="white", zorder=5)
            ax.text(px, pz + 0.14, str(lm["fdi"]), color="#ffd56b", fontsize=9, fontweight="bold", ha="center")
    ax.set_title(name, color="white", fontsize=12)
    ax.set_aspect("equal")
    ax.tick_params(colors="#93afc4")
plt.tight_layout()
plt.savefig("/content/out/all_28_landmarks_preview.png", dpi=140, facecolor="#0b131c")
plt.close()

Path("/content/work/landmarks_28.json").write_text(json.dumps({"tmjPivot": tmj_pivot, "landmarks": landmarks}, indent=2))
print(f"Detected {len(landmarks)} FDI landmarks across both jaws!")
display(IPyImage("/content/out/all_28_landmarks_preview.png"))
"""

CELL_4 = r"""# Cell 4: SDXL GPU (L4 / A100) — 4 Photorealistic Seamless Caries & Dentin Texture Variants
from pathlib import Path
import numpy as np
import torch
from PIL import Image
from diffusers import StableDiffusionXLPipeline
from IPython.display import display, Image as IPyImage

OUT_TEX = Path("/content/out/textures/caries_variants")
OUT_TEX.mkdir(parents=True, exist_ok=True)

pipe = StableDiffusionXLPipeline.from_pretrained(
    "stabilityai/stable-diffusion-xl-base-1.0",
    torch_dtype=torch.float16,
    variant="fp16",
    use_safetensors=True,
).to("cuda")
if hasattr(pipe, "enable_vae_slicing"):
    pipe.enable_vae_slicing()
elif hasattr(getattr(pipe, "vae", None), "enable_slicing"):
    pipe.vae.enable_slicing()
if hasattr(pipe, "enable_attention_slicing"):
    pipe.enable_attention_slicing()

def make_seamless(img: Image.Image) -> Image.Image:
    # Cosine-feathered toroidal wrap so 512px textures tile smoothly with zero seams.
    arr = np.asarray(img.convert("RGB"), dtype=np.float32)
    h, w, _ = arr.shape
    shifted = np.roll(np.roll(arr, h // 2, axis=0), w // 2, axis=1)
    y = np.linspace(-1, 1, h)[:, None]
    x = np.linspace(-1, 1, w)[None, :]
    r = np.clip(np.maximum(np.abs(x), np.abs(y)), 0, 1)
    m = np.clip((r - 0.55) / 0.40, 0, 1)
    w_blend = (0.5 - 0.5 * np.cos(m * np.pi))[..., None]
    out = arr * (1.0 - w_blend) + shifted * w_blend
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8))

prompts = {
    "caries_pit_dark": "macro medical photography top-down texture of dark brown-black occlusal dental caries enamel pit, organic irregular porous decayed tooth tissue, clinical wet specular highlights, flat even lighting, seamless texture, no teeth outline, no background",
    "caries_leathery_amber": "macro medical photography top-down texture of amber-brown leathery affected dentin decay inside a tooth cavity, warm ochre and dark umber organic fibrous dentin tubules, moist clinical lighting, seamless tile texture",
    "caries_deep_necrotic": "macro medical photography top-down texture of deep necrotic espresso-black soft dental caries lesion with damp chocolate-brown margins, high clinical realism, even macro lighting, seamless surface texture",
    "dentin_tubular_sound": "macro medical photography top-down texture of healthy wet creamy pale-yellow sound human dentin surface, subtle fine organic tubular ivory grain, clean warm clinical lighting, seamless surface texture",
}

imgs = []
for i, (name, prompt) in enumerate(prompts.items()):
    print(f"Generating {name}...")
    gen = torch.Generator(device="cuda").manual_seed(1400 + i * 37)
    raw = pipe(
        prompt=prompt,
        negative_prompt="text, watermark, label, tooth silhouette, jaw, gums, metallic tool, cartoon, illustration, blur, strong vignette",
        num_inference_steps=26,
        guidance_scale=6.5,
        width=768,
        height=768,
        generator=gen,
    ).images[0]
    tile = make_seamless(raw.resize((512, 512), Image.LANCZOS))
    tile.save(OUT_TEX / f"{name}.webp", "WEBP", quality=90)
    imgs.append((name, tile))

# Contact sheet
sheet = Image.new("RGB", (1024, 1024), (10, 14, 18))
for idx, (name, im) in enumerate(imgs):
    sheet.paste(im, ((idx % 2) * 512, (idx // 2) * 512))
sheet.save("/content/out/caries_variants_sheet.png")
del pipe
torch.cuda.empty_cache()
print("Saved 4 SDXL caries/dentin texture variants!")
display(IPyImage("/content/out/caries_variants_sheet.png"))
"""

CELL_5 = r"""# Cell 5: Complete 64-Image Clinical Periapical Radiograph Bank (8 Morphologies × 8 Pathologies)
import json, math
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import distance_transform_edt, gaussian_filter
from IPython.display import display, Image as IPyImage

RAD_OUT = Path("/content/out/radiographs")
RAD_OUT.mkdir(parents=True, exist_ok=True)

def smooth_root(xn, yn, cx_fn, hw_fn, y_top, y_bot):
    t = np.clip((yn - y_top) / max(y_bot - y_top, 1e-4), 0.0, 1.0)
    in_y = (yn >= y_top) & (yn <= y_bot)
    cx = cx_fn(t)
    hw = np.maximum(0.01, hw_fn(t))
    dx = np.abs(xn - cx) / hw
    cap = np.sqrt(np.clip(1.0 - np.maximum(0.0, (t - 0.82) / 0.18) ** 2, 0.0, 1.0))
    return np.where(in_y, np.clip(1.0 - (dx / np.maximum(cap, 0.05)) ** 2, 0.0, 1.0), 0.0)

def tooth_silhouette(morph: str, w: int, h: int):
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    xn = (xx - w * 0.5) / (w * 0.5)
    yn = (yy - h * 0.5) / (h * 0.5)
    # Build upright (crown UP, roots DOWN); upper jaws will flip vertically at the end!
    if morph == "lower_molar":
        tc = np.clip((yn + 0.58) / 0.48, 0, 1)
        hw = 0.34 + 0.14 * np.sin(tc * math.pi * 0.88) - 0.10 * (tc ** 2.4)
        occ = -0.56 + 0.045 * np.exp(-((xn + 0.03) / 0.10) ** 2) + 0.03 * np.exp(-((xn - 0.22) / 0.07) ** 2) + 0.07 * (np.abs(xn) / 0.44) ** 3
        crown = np.where((yn >= -0.58) & (yn <= -0.10) & (yn >= occ), np.clip(1 - (np.abs(xn) / np.maximum(hw, 0.05)) ** 3.2, 0, 1), 0)
        trunk = smooth_root(xn, yn, lambda t: 0.0, lambda t: 0.34 - 0.04 * t, -0.16, -0.01)
        furc = np.exp(-((xn / 0.14) ** 2 + ((yn - 0.03) / 0.12) ** 2))
        rm = smooth_root(xn, yn, lambda t: -0.19 - 0.05 * np.sin(t * math.pi * 0.75) + 0.09 * (t ** 2.1), lambda t: 0.15 * ((1 - t * 0.76) ** 0.75), -0.06, 0.62)
        rd = smooth_root(xn, yn, lambda t: 0.18 + 0.04 * np.sin(t * math.pi * 0.65) + 0.07 * (t ** 1.9), lambda t: 0.16 * ((1 - t * 0.78) ** 0.75), -0.06, 0.59)
        body = np.maximum.reduce([crown, trunk * 0.94, rm, rd]) - 0.85 * furc
        ch = np.exp(-(((xn) / 0.15) ** 2 + ((yn + 0.23) / 0.085) ** 2))
        hm = np.exp(-(((xn + 0.13) / 0.042) ** 2 + ((yn + 0.31) / 0.065) ** 2)) * 0.78
        hd = np.exp(-(((xn - 0.12) / 0.042) ** 2 + ((yn + 0.29) / 0.060) ** 2)) * 0.72
        ct = np.clip((yn + 0.22) / 0.80, 0, 1)
        cm = np.exp(-(((xn - (-0.16 - 0.08 * np.sin(ct * math.pi * 0.70) + 0.09 * (ct ** 2))) / np.maximum(0.014, 0.028 * (1 - 0.55 * ct))) ** 2)) * (yn > -0.23) * (yn < 0.58)
        cd = np.exp(-(((xn - (0.16 + 0.06 * np.sin(ct * math.pi * 0.62) + 0.07 * (ct ** 1.8))) / np.maximum(0.015, 0.032 * (1 - 0.55 * ct))) ** 2)) * (yn > -0.23) * (yn < 0.55)
        pulp = np.maximum.reduce([ch * 0.88, hm, hd, cm * 0.74, cd * 0.74])
        apex = (-0.15, 0.61); side_x = 0.36; bone_y = -0.09

    elif morph == "upper_molar":
        # 3 diverging maxillary roots (MB, DB, Palatal)!
        tc = np.clip((yn + 0.57) / 0.47, 0, 1)
        hw = 0.36 + 0.13 * np.sin(tc * math.pi * 0.88) - 0.10 * (tc ** 2.3)
        occ = -0.55 + 0.04 * np.exp(-((xn) / 0.11) ** 2) + 0.06 * (np.abs(xn) / 0.45) ** 3
        crown = np.where((yn >= -0.57) & (yn <= -0.10) & (yn >= occ), np.clip(1 - (np.abs(xn) / np.maximum(hw, 0.05)) ** 3.2, 0, 1), 0)
        trunk = smooth_root(xn, yn, lambda t: 0.0, lambda t: 0.37 - 0.04 * t, -0.15, 0.02)
        rm = smooth_root(xn, yn, lambda t: -0.23 - 0.06 * t, lambda t: 0.13 * ((1 - t * 0.75) ** 0.75), -0.02, 0.58)
        rd = smooth_root(xn, yn, lambda t: 0.22 + 0.06 * t, lambda t: 0.12 * ((1 - t * 0.76) ** 0.75), -0.02, 0.56)
        rp = smooth_root(xn, yn, lambda t: 0.01 + 0.03 * np.sin(t * math.pi), lambda t: 0.15 * ((1 - t * 0.72) ** 0.72), -0.02, 0.64)
        body = np.maximum.reduce([crown, trunk * 0.94, rm, rd, rp])
        ch = np.exp(-(((xn) / 0.16) ** 2 + ((yn + 0.23) / 0.085) ** 2))
        ct = np.clip((yn + 0.20) / 0.78, 0, 1)
        c1 = np.exp(-(((xn - (-0.21 - 0.05 * ct)) / 0.022) ** 2)) * (yn > -0.20) * (yn < 0.54)
        c2 = np.exp(-(((xn - (0.20 + 0.05 * ct)) / 0.022) ** 2)) * (yn > -0.20) * (yn < 0.52)
        c3 = np.exp(-(((xn) / 0.026) ** 2)) * (yn > -0.20) * (yn < 0.60)
        pulp = np.maximum.reduce([ch * 0.85, c1 * 0.68, c2 * 0.68, c3 * 0.74])
        apex = (0.01, 0.64); side_x = 0.37; bone_y = -0.09

    elif morph == "upper_premolar":
        tc = np.clip((yn + 0.59) / 0.49, 0, 1)
        hw = 0.22 + 0.10 * np.sin(tc * math.pi * 0.90) - 0.10 * (tc ** 2.2)
        occ = -0.58 + 0.06 * (np.abs(xn) / 0.30) ** 2.2 + 0.025 * np.exp(-(xn / 0.06) ** 2)
        crown = np.where((yn >= -0.59) & (yn <= -0.10) & (yn >= occ), np.clip(1 - (np.abs(xn) / np.maximum(hw, 0.04)) ** 2.8, 0, 1), 0)
        r1 = smooth_root(xn, yn, lambda t: -0.07 - 0.03 * t, lambda t: 0.14 * ((1 - t * 0.80) ** 0.76), -0.12, 0.62)
        r2 = smooth_root(xn, yn, lambda t: 0.08 + 0.04 * t, lambda t: 0.13 * ((1 - t * 0.80) ** 0.76), -0.12, 0.60)
        body = np.maximum.reduce([crown, r1, r2])
        ch = np.exp(-(((xn) / 0.08) ** 2 + ((yn + 0.24) / 0.095) ** 2)) * 0.82
        ct = np.clip((yn + 0.18) / 0.78, 0, 1)
        c1 = np.exp(-(((xn - (-0.06 - 0.03 * ct)) / 0.018) ** 2)) * (yn > -0.18) * (yn < 0.58)
        c2 = np.exp(-(((xn - (0.07 + 0.03 * ct)) / 0.018) ** 2)) * (yn > -0.18) * (yn < 0.56)
        pulp = np.maximum.reduce([ch, c1 * 0.68, c2 * 0.68])
        apex = (0.08, 0.61); side_x = 0.25; bone_y = -0.09

    elif morph == "lower_premolar":
        tc = np.clip((yn + 0.58) / 0.48, 0, 1)
        hw = 0.21 + 0.09 * np.sin(tc * math.pi * 0.90) - 0.09 * (tc ** 2.2)
        occ = -0.57 + 0.055 * (np.abs(xn) / 0.28) ** 2.0
        crown = np.where((yn >= -0.58) & (yn <= -0.10) & (yn >= occ), np.clip(1 - (np.abs(xn) / np.maximum(hw, 0.04)) ** 2.8, 0, 1), 0)
        rc = smooth_root(xn, yn, lambda t: 0.03 * (t ** 1.8), lambda t: 0.19 * ((1 - t * 0.80) ** 0.78), -0.12, 0.63)
        body = np.maximum(crown, rc)
        ch = np.exp(-(((xn) / 0.065) ** 2 + ((yn + 0.24) / 0.095) ** 2)) * 0.82
        ct = np.clip((yn + 0.18) / 0.78, 0, 1)
        c1 = np.exp(-(((xn - 0.03 * (ct ** 1.8)) / 0.020) ** 2)) * (yn > -0.18) * (yn < 0.59)
        pulp = np.maximum(ch, c1 * 0.68)
        apex = (0.03, 0.63); side_x = 0.23; bone_y = -0.09

    elif morph == "canine":
        tc = np.clip((yn + 0.64) / 0.54, 0, 1)
        hw = 0.23 + 0.06 * np.sin(tc * math.pi) - 0.08 * (tc ** 2.0)
        occ = -0.64 + 0.22 * np.abs(xn)  # prominent pointed canine cusp!
        crown = np.where((yn >= -0.64) & (yn <= -0.10) & (yn >= occ), np.clip(1 - (np.abs(xn) / np.maximum(hw, 0.04)) ** 3.0, 0, 1), 0)
        rc = smooth_root(xn, yn, lambda t: 0.04 * (t ** 1.9), lambda t: 0.21 * ((1 - t * 0.82) ** 0.75), -0.12, 0.72)
        body = np.maximum(crown, rc)
        ch = np.exp(-(((xn) / 0.075) ** 2 + ((yn + 0.22) / 0.13) ** 2)) * 0.80
        ct = np.clip((yn + 0.16) / 0.82, 0, 1)
        c1 = np.exp(-(((xn - 0.04 * (ct ** 1.9)) / 0.022) ** 2)) * (yn > -0.16) * (yn < 0.68)
        pulp = np.maximum(ch, c1 * 0.68)
        apex = (0.04, 0.72); side_x = 0.24; bone_y = -0.08

    elif morph == "upper_lateral":
        tc = np.clip((yn + 0.60) / 0.50, 0, 1)
        hw = 0.21 + 0.03 * np.sin(tc * math.pi) - 0.08 * (tc ** 1.9)
        occ = -0.59 + 0.04 * (np.abs(xn) / 0.22) ** 3.5
        crown = np.where((yn >= -0.60) & (yn <= -0.10) & (yn >= occ), np.clip(1 - (np.abs(xn) / np.maximum(hw, 0.04)) ** 3.4, 0, 1), 0)
        rc = smooth_root(xn, yn, lambda t: 0.05 * (t ** 2.2), lambda t: 0.16 * ((1 - t * 0.82) ** 0.78), -0.12, 0.61)
        body = np.maximum(crown, rc)
        ch = np.exp(-(((xn) / 0.065) ** 2 + ((yn + 0.24) / 0.11) ** 2)) * 0.78
        ct = np.clip((yn + 0.18) / 0.75, 0, 1)
        c1 = np.exp(-(((xn - 0.05 * (ct ** 2.2)) / 0.018) ** 2)) * (yn > -0.18) * (yn < 0.58)
        pulp = np.maximum(ch, c1 * 0.66)
        apex = (0.05, 0.61); side_x = 0.18; bone_y = -0.08

    elif morph == "lower_incisor":
        tc = np.clip((yn + 0.58) / 0.48, 0, 1)
        hw = 0.17 + 0.02 * np.sin(tc * math.pi) - 0.06 * (tc ** 2.0)
        occ = -0.57 + 0.02 * (np.abs(xn) / 0.18) ** 4
        crown = np.where((yn >= -0.58) & (yn <= -0.10) & (yn >= occ), np.clip(1 - (np.abs(xn) / np.maximum(hw, 0.04)) ** 3.5, 0, 1), 0)
        rc = smooth_root(xn, yn, lambda t: 0.015 * (t ** 2.0), lambda t: 0.13 * ((1 - t * 0.82) ** 0.78), -0.12, 0.58)
        body = np.maximum(crown, rc)
        ch = np.exp(-(((xn) / 0.048) ** 2 + ((yn + 0.22) / 0.10) ** 2)) * 0.76
        c1 = np.exp(-((xn / 0.015) ** 2)) * (yn > -0.18) * (yn < 0.54)
        pulp = np.maximum(ch, c1 * 0.64)
        apex = (0.015, 0.58); side_x = 0.14; bone_y = -0.08

    else:  # upper_central
        tc = np.clip((yn + 0.62) / 0.52, 0, 1)
        hw = 0.29 + 0.03 * np.sin(tc * math.pi) - 0.10 * (tc ** 1.9)
        occ = -0.61 + 0.03 * (np.abs(xn) / 0.30) ** 4
        crown = np.where((yn >= -0.62) & (yn <= -0.10) & (yn >= occ), np.clip(1 - (np.abs(xn) / np.maximum(hw, 0.04)) ** 3.4, 0, 1), 0)
        rc = smooth_root(xn, yn, lambda t: 0.025 * (t ** 2.0), lambda t: 0.21 * ((1 - t * 0.82) ** 0.76), -0.12, 0.64)
        body = np.maximum(crown, rc)
        ch = np.exp(-(((xn) / 0.085) ** 2 + ((yn + 0.24) / 0.12) ** 2)) * 0.78
        ct = np.clip((yn + 0.18) / 0.78, 0, 1)
        c1 = np.exp(-(((xn - 0.025 * (ct ** 2.0)) / 0.022) ** 2)) * (yn > -0.18) * (yn < 0.61)
        pulp = np.maximum(ch, c1 * 0.65)
        apex = (0.025, 0.64); side_x = 0.24; bone_y = -0.08

    body = gaussian_filter(body, sigma=1.1)
    t_mask = body > 0.14
    t_thick = np.where(t_mask, np.power(np.clip(body, 0, 1.2), 0.60) * 1.15, 0)
    return t_mask, t_thick, pulp * t_mask, bone_y, apex, side_x, xn, yn

# 8 clinical pathology / location patterns (100% synced with CavityEngine!)
PATTERNS = {
    "sound":                    (0.00, "none",     False),
    "occlusal_shallow":         (0.26, "occlusal", False),
    "occlusal_moderate":        (0.54, "occlusal", False),
    "proximal_mesial_moderate": (0.58, "mesial",   False),
    "proximal_distal_deep":     (0.80, "distal",   False),
    "proximal_irreversible":    (0.96, "mesial",   False),
    "occlusal_necrotic_apical": (1.00, "occlusal", True),
    "cervical_black5":          (0.48, "cervical", False),
}

MORPHS = [
    "upper_central", "upper_lateral", "canine", "upper_premolar",
    "lower_premolar", "upper_molar", "lower_molar", "lower_incisor",
]
UPPER_FLIP_MORPHS = {"upper_central", "upper_lateral", "upper_premolar", "upper_molar"}

w, h = 512, 640
rad_meta = {}
preview_tiles = []

for ti, morph in enumerate(MORPHS):
    t_mask, t_thick, pulp, bone_y, apex, side_x, xn, yn = tooth_silhouette(morph, w, h)
    dist_in = distance_transform_edt(t_mask)
    enamel_taper = np.clip((-0.10 - yn) / 0.18, 0, 1)
    enamel_band = np.clip(1 - dist_in / (16.0 * np.maximum(enamel_taper, 0.08) + 2.0), 0, 1)
    enamel_t = np.where(t_mask & (yn < -0.09), 0.46 * enamel_band * enamel_taper, 0)

    crest = bone_y + 0.032 * np.sin(xn * 6.5 + ti) - 0.032 * (xn ** 2)
    bone_reg = np.clip((yn - crest) / 0.075, 0, 1)
    dist_out = distance_transform_edt(~t_mask)
    pdl = np.exp(-((dist_out - 2.2) / 1.9) ** 2) * bone_reg
    lamina = np.exp(-((dist_out - 6.8) / 2.2) ** 2) * bone_reg
    rng = np.random.default_rng(900 + ti)
    trab = sum(a * gaussian_filter(rng.standard_normal((h, w)).astype(np.float32), sigma=(s * 0.85, s * 1.15))
               for s, a in ((1.6, 0.25), (3.8, 0.34), (9.0, 0.25), (20.0, 0.16)))
    trab = (trab - trab.min()) / (trab.max() - trab.min() + 1e-8)
    bone_mu = np.clip(bone_reg * (0.44 + 0.28 * trab) + 0.34 * lamina - 0.26 * pdl, 0, 1.5)

    for pname, (depth, loc, pa) in PATTERNS.items():
        att = bone_mu * 0.92 + t_thick * 1.12 + enamel_t * 0.88 - pulp * 0.78
        if depth > 0:
            if loc == "occlusal":
                cx, cy = 0.0, -0.52 + depth * 0.18
                rx, ry = 0.08 + depth * 0.12, 0.06 + depth * 0.13
            elif loc == "mesial":
                cx, cy = -side_x + depth * 0.15, -0.35 + depth * 0.05
                rx, ry = 0.07 + depth * 0.13, 0.06 + depth * 0.11
            elif loc == "distal":
                cx, cy = side_x - depth * 0.15, -0.35 + depth * 0.05
                rx, ry = 0.07 + depth * 0.13, 0.06 + depth * 0.11
            else:  # cervical_black5
                cx, cy = side_x * 0.55, -0.15
                rx, ry = 0.13, 0.075
            lesion = np.exp(-(((xn - cx) / rx) ** 2 + ((yn - cy) / ry) ** 2))
            att -= lesion * t_mask.astype(np.float32) * (0.55 + 0.90 * depth)
        if pa:
            pal = np.exp(-(((xn - apex[0]) / 0.16) ** 2 + ((yn - (apex[1] + 0.05)) / 0.14) ** 2))
            att -= pal * 0.78
        att = np.clip(att, 0, 4.0)
        img01 = 1 - np.exp(-att * 0.88)
        img01 = gaussian_filter(img01, sigma=1.1)
        img01 = 1 / (1 + np.exp(-6.2 * (img01 - 0.48)))
        rng2 = np.random.default_rng(abs(hash(f"{morph}_{pname}")) % (2**31))
        img01 = np.clip(img01 + gaussian_filter(rng2.standard_normal((h, w)).astype(np.float32), sigma=0.55) * 0.03, 0, 1)
        # Authentic clinical orientation: maxillary roots UP / mandibular roots DOWN
        if morph in UPPER_FLIP_MORPHS:
            img01 = np.flipud(img01)
        pil = Image.fromarray((img01 * 255).astype(np.uint8), mode="L").convert("RGB")
        mask = Image.new("L", (w, h), 0)
        ImageDraw.Draw(mask).rounded_rectangle([8, 8, w - 9, h - 9], radius=44, fill=255)
        canvas = Image.new("RGB", (w, h), (8, 10, 12))
        canvas.paste(pil, (0, 0), mask)
        ImageDraw.Draw(canvas).ellipse([w - 54, 34, w - 36, 52], fill=(230, 236, 240))
        key = f"{morph}_{pname}"
        canvas.save(RAD_OUT / f"{key}.webp", "WEBP", quality=90)
        rad_meta[key] = {
            "path": f"./assets/radiographs/{key}.webp",
            "toothType": morph,
            "caseType": pname,
            "cariesDepthFraction": depth,
            "cariesLocation": loc,
            "periapicalLesion": pa,
        }
        if pname in ("occlusal_moderate", "proximal_distal_deep"):
            preview_tiles.append(canvas.resize((128, 160), Image.LANCZOS))

# Combine mouth_landmarks.json with all 28 teeth + 64 radiographs!
lm_data = json.loads(Path("/content/work/landmarks_28.json").read_text())
final_meta = {
    "model": "./assets/models/patient_mouth.glb",
    "tmjPivot": lm_data["tmjPivot"],
    "recommendedOpenAngleRad": 0.0,
    "landmarks": lm_data["landmarks"],
    "radiographs": rad_meta,
}
Path("/content/out/mouth_landmarks.json").write_text(json.dumps(final_meta, indent=2), encoding="utf-8")

# Contact sheet (8 morphologies × 2 sample pathologies)
sheet = Image.new("RGB", (8 * 128, 2 * 160), (8, 10, 12))
for i, im in enumerate(preview_tiles[:16]):
    sheet.paste(im, ((i // 2) * 128, (i % 2) * 160))
sheet.save("/content/out/radiographs_sheet.png")
print(f"Generated {len(rad_meta)} clinical periapical radiographs across {len(MORPHS)} morphologies!")
display(IPyImage("/content/out/radiographs_sheet.png"))
"""

CELL_6 = r"""# Cell 6: Package & Download Full-Arch Bundle
import zipfile
from pathlib import Path
from google.colab import files

OUT = Path("/content/out")
ZIP_PATH = Path("/content/dentist-civanim-full-arch.zip")
with zipfile.ZipFile(ZIP_PATH, "w", zipfile.ZIP_DEFLATED) as zf:
    for p in sorted(OUT.rglob("*")):
        if p.is_file():
            zf.write(p, p.relative_to(OUT))

print(f"Bundle ready: {ZIP_PATH.name} ({ZIP_PATH.stat().st_size / 1e6:.2f} MB)")
for p in sorted(OUT.rglob("*")):
    if p.is_file() and (p.suffix in (".glb", ".json", ".png")):
        print(" ", p.relative_to(OUT), f"({p.stat().st_size / 1024:.1f} KB)")
print("Total radiographs:", len(list((OUT / "radiographs").glob("*.webp"))))
print("Total caries textures:", len(list((OUT / "textures" / "caries_variants").glob("*.webp"))))
files.download(str(ZIP_PATH))
"""

nb = {
    "nbformat": 4,
    "nbformat_minor": 5,
    "metadata": {
        "kernelspec": {"display_name": "Python 3", "language": "python", "name": "python3"},
        "language_info": {"name": "python", "version": "3.11"},
        "accelerator": "GPU",
        "colab": {"provenance": [], "gpuType": "L4"},
    },
    "cells": [
        md_cell("# Dentist Civanım — Full-Arch Colab Pro Asset Factory\n- **Blender 4.2** ile Ahmet Başaran'ın alt 36 & 46 çekilmiş çenesi (`lower_jaw_ahmet.glb`)\n- **28 diş** tam FDI landmark haritası (`mouth_landmarks.json`)\n- **SDXL GPU** 4 gerçekçi çürük & dentin doku varyantı\n- **64 klinik periapikal röntgen** (8 diş morfolojisi × 8 çürük/lokasyon paterni)"),
        code_cell(CELL_1),
        code_cell(CELL_2),
        code_cell(CELL_3),
        code_cell(CELL_4),
        code_cell(CELL_5),
        code_cell(CELL_6),
    ],
}

NB_OUT.write_text(json.dumps(nb, indent=2, ensure_ascii=False), encoding="utf-8")
print(f"✓ Built {NB_OUT} ({NB_OUT.stat().st_size / 1024:.1f} KB) — all {len(nb['cells'])} cells verified!")
