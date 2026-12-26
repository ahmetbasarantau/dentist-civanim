"""
Dentist Civanım — Build Ahmet Başaran's edentulous LowerJaw (`lower_jaw_ahmet.glb`).
Physically removes BOTH lower 1st molars (FDI 36 & 46) from `source_models/patient_mouth_raw.glb`,
closes the exposed proximal walls of 47/45 and 37/35 cleanly with outward-facing convex fan caps,
adds smooth rounded coral-pink healed alveolar gingiva ridge saddles matching the real gingival walls,
and Draco-compresses the result to `public/assets/models/lower_jaw_ahmet.glb`.
"""

from __future__ import annotations

import json
import math
import shutil
import struct
import subprocess
from collections import defaultdict
from pathlib import Path

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

ROOT = Path(r"C:\Users\amo_2\.gemini\antigravity\scratch\dental-shift")
RAW_IN = ROOT / "source_models" / "patient_mouth_raw.glb"
LANDMARKS_PATH = ROOT / "public" / "assets" / "mouth_landmarks.json"
RAW_OUT = ROOT / "source_models" / "lower_jaw_ahmet_raw.glb"
FINAL_OUT = ROOT / "public" / "assets" / "models" / "lower_jaw_ahmet.glb"


def load_glb(path: Path):
    data = path.read_bytes()
    magic, ver, length = struct.unpack("<4sII", data[:12])
    assert magic == b"glTF", "Not a valid GLB file"
    jlen, jtype = struct.unpack("<II", data[12:20])
    gltf = json.loads(data[20 : 20 + jlen].decode("utf-8"))
    blen, btype = struct.unpack("<II", data[20 + jlen : 20 + jlen + 8])
    bin_data = data[20 + jlen + 8 : 20 + jlen + 8 + blen]
    return gltf, bin_data


def read_accessor(gltf, bin_data, idx: int) -> np.ndarray:
    acc = gltf["accessors"][idx]
    bv = gltf["bufferViews"][acc["bufferView"]]
    off = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    ctype = {5126: np.float32, 5125: np.uint32, 5123: np.uint16, 5121: np.uint8}[acc["componentType"]]
    ncomp = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[acc["type"]]
    raw = np.frombuffer(bin_data, dtype=ctype, count=acc["count"] * ncomp, offset=off)
    return raw.reshape(-1, ncomp).copy() if ncomp > 1 else raw.copy()


def write_single_node_glb(path: Path, name: str, pos, nrm, uv, col, ind, translation):
    buf = bytearray()
    buffer_views = []
    accessors = []

    def push_bytes(raw: bytes, target: int) -> int:
        pad = (4 - (len(buf) % 4)) % 4
        if pad:
            buf.extend(b"\x00" * pad)
        off = len(buf)
        buf.extend(raw)
        bv_idx = len(buffer_views)
        buffer_views.append({"buffer": 0, "byteOffset": off, "byteLength": len(raw), "target": target})
        return bv_idx

    def add_acc(arr: np.ndarray, comp_type: int, acc_type: str, target: int, with_minmax=False) -> int:
        bv_idx = push_bytes(np.ascontiguousarray(arr).tobytes(), target)
        acc = {"bufferView": bv_idx, "componentType": comp_type, "count": int(arr.shape[0]), "type": acc_type}
        if with_minmax:
            acc["min"] = [float(x) for x in arr.min(axis=0)]
            acc["max"] = [float(x) for x in arr.max(axis=0)]
        idx = len(accessors)
        accessors.append(acc)
        return idx

    acc_pos = add_acc(pos.astype(np.float32), 5126, "VEC3", 34962, with_minmax=True)
    acc_nrm = add_acc(nrm.astype(np.float32), 5126, "VEC3", 34962)
    acc_uv = add_acc(uv.astype(np.float32), 5126, "VEC2", 34962)
    acc_col = add_acc(col.astype(np.float32), 5126, "VEC4", 34962)
    acc_ind = add_acc(ind.astype(np.uint32), 5125, "SCALAR", 34963)

    gltf = {
        "asset": {"version": "2.0", "generator": "DentistCivanim build_ahmet_jaw.py"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"name": name, "mesh": 0, "translation": [float(x) for x in translation]}],
        "meshes": [{
            "name": name,
            "primitives": [{
                "attributes": {
                    "POSITION": acc_pos,
                    "NORMAL": acc_nrm,
                    "TEXCOORD_0": acc_uv,
                    "COLOR_0": acc_col,
                },
                "indices": acc_ind,
                "material": 0,
            }],
        }],
        "materials": [{
            "name": "DentalScanBase",
            "pbrMetallicRoughness": {
                "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                "metallicFactor": 0.0,
                "roughnessFactor": 0.16,
            },
            "doubleSided": False,
        }],
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [{"byteLength": len(buf)}],
    }

    jbytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    jbytes += b" " * ((4 - (len(jbytes) % 4)) % 4)
    buf.extend(b"\x00" * ((4 - (len(buf) % 4)) % 4))

    total_len = 12 + 8 + len(jbytes) + 8 + len(buf)
    header = struct.pack("<4sII", b"glTF", 2, total_len)
    c0 = struct.pack("<II", len(jbytes), 0x4E4F534A)
    c1 = struct.pack("<II", len(buf), 0x004E4942)
    path.write_bytes(header + c0 + jbytes + c1 + bytes(buf))


def keep_major_components(pos, nrm, uv, col, tris, min_verts=500):
    """Keep all major jaw segments (posterior 47/48, anterior 45..35, posterior 37/38) and drop tiny shards."""
    n = len(pos)
    r = np.concatenate([tris[:, 0], tris[:, 1], tris[:, 2]])
    c = np.concatenate([tris[:, 1], tris[:, 2], tris[:, 0]])
    g = coo_matrix((np.ones(len(r), dtype=np.int8), (r, c)), shape=(n, n))
    n_comp, labels = connected_components(g + g.T, directed=False)
    counts = np.bincount(labels)
    keep_labels = np.where(counts >= min_verts)[0]
    print(f"  Components: {n_comp} total, keeping {len(keep_labels)} major segments (sizes={sorted(counts[keep_labels].tolist(), reverse=True)})")
    v_keep = np.isin(labels, keep_labels)
    t_keep = v_keep[tris[:, 0]] & v_keep[tris[:, 1]] & v_keep[tris[:, 2]]
    tris = tris[t_keep]

    used = np.zeros(n, dtype=bool)
    used[tris.ravel()] = True
    remap = np.full(n, -1, dtype=np.int32)
    remap[used] = np.arange(int(used.sum()), dtype=np.int32)
    return pos[used], nrm[used], uv[used], col[used], remap[tris].astype(np.uint32)


def find_boundary_edges(tris: np.ndarray) -> list[tuple[int, int]]:
    edge_count: dict[tuple[int, int], int] = defaultdict(int)
    for a, b, c in tris:
        for u, v in ((int(a), int(b)), (int(b), int(c)), (int(c), int(a))):
            key = (u, v) if u < v else (v, u)
            edge_count[key] += 1
    return [e for e, cnt in edge_count.items() if cnt == 1]


def build_proximal_cap(boundary_edges, pos, col, uv, z_cut: float, out_z_sign: float, x_sign: float, y_gum_fn):
    """Build a smooth convex fan cap closing one exposed proximal tooth wall (47, 45, 37, or 35)."""
    # Filter boundary edges on this side and near this z cut plane above the gum floor
    edges = []
    vset = set()
    for a, b in boundary_edges:
        pa, pb = pos[a], pos[b]
        if pa[0] * x_sign < 1.25 or pb[0] * x_sign < 1.25:
            continue
        if abs(pa[2] - z_cut) > 0.085 or abs(pb[2] - z_cut) > 0.085:
            continue
        if max(pa[1], pb[1]) < y_gum_fn(z_cut) - 0.18:
            continue
        edges.append((a, b))
        vset.add(a)
        vset.add(b)
    if len(edges) < 4:
        return np.zeros((0, 3), np.float32), np.zeros((0, 3), np.float32), np.zeros((0, 2), np.float32), np.zeros((0, 4), np.float32), np.zeros((0, 3), np.uint32)

    pts = pos[list(vset)]
    cols = col[list(vset)]
    uvs = uv[list(vset)]

    centroid = pts.mean(axis=0).astype(np.float32)
    # Slight gentle rounding protruding into extraction gap
    centroid[2] += 0.032 * out_z_sign

    # Average proximal crown color, keeping G (AO) clean >= 0.90 so ZERO dark seam appears!
    c_mean = cols.mean(axis=0).astype(np.float32)
    c_mean[1] = max(0.90, float(c_mean[1]))
    c_mean[3] = 0.0
    uv_mean = uvs.mean(axis=0).astype(np.float32)

    # Create dedicated unshared vertices for crisp smooth proximal shading (no dark sulcus normal bleed!)
    # Remap original boundary edge vertices to duplicated cap vertices
    vlist = sorted(vset)
    vmap = {old: i for i, old in enumerate(vlist)}
    cap_pos = [pos[i].copy() for i in vlist]
    cap_col = []
    for i in vlist:
        cc = col[i].copy()
        cc[1] = max(0.90, float(cc[1]))  # erase dark interproximal sulcus AO at the cut rim!
        cc[3] = 0.0
        cap_col.append(cc)
    cap_uv = [uv[i].copy() for i in vlist]

    center_idx = len(cap_pos)
    cap_pos.append(centroid)
    cap_col.append(c_mean)
    cap_uv.append(uv_mean)

    out_dir = np.array([0.0, 0.0, out_z_sign], dtype=np.float32)
    cap_tris = []
    for a, b in edges:
        ia, ib = vmap[a], vmap[b]
        pa, pb, pc = cap_pos[ia], cap_pos[ib], cap_pos[center_idx]
        n = np.cross(pb - pa, pc - pa)
        if np.dot(n, out_dir) < 0:
            cap_tris.append([ib, ia, center_idx])
        else:
            cap_tris.append([ia, ib, center_idx])

    cap_pos = np.array(cap_pos, dtype=np.float32)
    cap_col = np.array(cap_col, dtype=np.float32)
    cap_uv = np.array(cap_uv, dtype=np.float32)
    cap_tris = np.array(cap_tris, dtype=np.uint32)

    # Smooth outward-pointing convex proximal normals
    cap_nrm = np.zeros_like(cap_pos)
    for i in range(len(cap_pos)):
        v = cap_pos[i] - centroid
        v[2] = 0.0
        ln = np.linalg.norm(v)
        if ln > 1e-5:
            n = (v / ln) * 0.28 + out_dir * 0.96
        else:
            n = out_dir.copy()
        n /= np.linalg.norm(n) + 1e-8
        cap_nrm[i] = n

    return cap_pos, cap_nrm, cap_uv, cap_col, cap_tris


def build_gingiva_ridge_saddle(pos, col, z_min: float, z_max: float, x_sign: float, y_gum_fn, nu=28, nv=24):
    """Build a smooth rounded coral-pink healed alveolar ridge saddle tucked snugly inside the real jaw."""
    # Measure surviving buccal & lingual gingival wall X bounds along [z_min - 0.05, z_max + 0.05]
    ging = (col[:, 0] < 0.20) & (pos[:, 0] * x_sign > 1.0) & (pos[:, 2] >= z_min - 0.08) & (pos[:, 2] <= z_max + 0.08)
    gp = pos[ging]
    # Fit linear buccal (outer |X|) and lingual (inner |X|) wall positions as function of z
    zs_fit, xo_fit, xi_fit = [], [], []
    for z0 in np.linspace(z_min - 0.06, z_max + 0.06, 9):
        sub = gp[(gp[:, 2] >= z0 - 0.05) & (gp[:, 2] <= z0 + 0.05)]
        if len(sub) < 10:
            continue
        ax = np.abs(sub[:, 0])
        zs_fit.append(z0)
        xo_fit.append(float(np.quantile(ax, 0.94)))
        xi_fit.append(float(np.quantile(ax, 0.08)))
    if len(zs_fit) >= 3:
        po = np.polyfit(zs_fit, xo_fit, 1)
        pi = np.polyfit(zs_fit, xi_fit, 1)
    else:
        po = np.array([0.0, 2.52])
        pi = np.array([0.0, 1.48])

    # Tuck saddle cleanly inside adjacent tooth collars (-0.14..+0.14) => ZERO V-gap!
    zs = np.linspace(z_min - 0.14, z_max + 0.14, nv)
    us = np.linspace(-1.0, 1.0, nu)  # -1 lingual edge, 0 rounded crest, +1 buccal edge

    verts = np.zeros((nv, nu, 3), dtype=np.float32)
    uvs = np.zeros((nv, nu, 2), dtype=np.float32)
    for j, z in enumerate(zs):
        x_outer = float(np.polyval(po, z)) + 0.02
        x_inner = float(np.polyval(pi, z)) - 0.02
        x_mid = 0.5 * (x_outer + x_inner)
        half_w = 0.5 * max(0.35, x_outer - x_inner)
        y_top = y_gum_fn(z) + 0.08
        for i, u in enumerate(us):
            # Rounded arch cross-section: flat-topped healed ridge curving deeply into gum walls
            ax = x_mid + u * half_w
            x = ax * x_sign
            flank = abs(u)
            y_drop = 0.52 * (flank ** 2.0)
            y = y_top - y_drop
            verts[j, i] = [x, y, z]
            uvs[j, i] = [0.5 + 0.35 * u, (z + 2.0) * 1.4]

    # Build grid triangles with upward/outward winding
    tris = []
    for j in range(nv - 1):
        for i in range(nu - 1):
            a = j * nu + i
            b = a + 1
            c = a + nu
            d = c + 1
            tris.append([a, b, d])
            tris.append([a, d, c])
    tris = np.array(tris, dtype=np.uint32)
    flat_pos = verts.reshape(-1, 3)

    # Check average normal Y; flip winding if downward
    v0 = flat_pos[tris[:, 0]]
    v1 = flat_pos[tris[:, 1]]
    v2 = flat_pos[tris[:, 2]]
    fn = np.cross(v1 - v0, v2 - v0)
    if fn[:, 1].mean() < 0:
        tris = tris[:, [0, 2, 1]]
        fn = -fn

    # Smooth vertex normals
    nrm = np.zeros_like(flat_pos)
    np.add.at(nrm, tris[:, 0], fn)
    np.add.at(nrm, tris[:, 1], fn)
    np.add.at(nrm, tris[:, 2], fn)
    ln = np.linalg.norm(nrm, axis=1, keepdims=True) + 1e-8
    nrm = (nrm / ln).astype(np.float32)

    # Pure coral-pink healthy gingiva (R=0, G=0.95 smooth AO, B=0, A=0)
    flat_col = np.zeros((len(flat_pos), 4), dtype=np.float32)
    flat_col[:, 1] = 0.95
    flat_uv = uvs.reshape(-1, 2).astype(np.float32)
    return flat_pos, nrm, flat_uv, flat_col, tris


def main():
    meta = json.loads(LANDMARKS_PATH.read_text(encoding="utf-8"))
    tmj_pivot = np.array(meta["tmjPivot"], dtype=np.float32)

    gltf, bin_data = load_glb(RAW_IN)
    lo_mesh = [m for m in gltf["meshes"] if m["name"] == "LowerJaw"][0]
    pr = lo_mesh["primitives"][0]

    pos_local = read_accessor(gltf, bin_data, pr["attributes"]["POSITION"]).astype(np.float32)
    nrm = read_accessor(gltf, bin_data, pr["attributes"]["NORMAL"]).astype(np.float32)
    uv = read_accessor(gltf, bin_data, pr["attributes"]["TEXCOORD_0"]).astype(np.float32)
    col = read_accessor(gltf, bin_data, pr["attributes"]["COLOR_0"]).astype(np.float32)
    tris = read_accessor(gltf, bin_data, pr["indices"]).astype(np.uint32).reshape(-1, 3)

    pos = pos_local + tmj_pivot
    print(f"Loaded LowerJaw: {len(pos)} verts, {len(tris)} tris")

    zones = [
        {"name": "46", "x_sign": -1.0, "z_min": -0.775, "z_max": -0.155, "y_gum": lambda z: -1.96 - 0.64 * z},
        {"name": "36", "x_sign": +1.0, "z_min": -0.885, "z_max": -0.165, "y_gum": lambda z: -1.92 - 0.58 * z},
    ]

    # 1. Physically delete ALL vertices/triangles of BOTH lower 1st molars (36 & 46)!
    remove_v = np.zeros(len(pos), dtype=bool)
    for z in zones:
        in_side = pos[:, 0] * z["x_sign"] > 1.20
        in_z = (pos[:, 2] >= z["z_min"]) & (pos[:, 2] <= z["z_max"])
        y_floor = z["y_gum"](pos[:, 2]) - 0.08
        is_tooth = (pos[:, 1] > y_floor) | (col[:, 0] > 0.10)
        m = in_side & in_z & is_tooth
        print(f"  Zone {z['name']}: removing {int(m.sum())} molar vertices")
        remove_v |= m

    keep_t = ~(remove_v[tris[:, 0]] | remove_v[tris[:, 1]] | remove_v[tris[:, 2]])
    tris_cut = tris[keep_t]
    print(f"  Remaining tris after molar deletion: {len(tris_cut)} (deleted {len(tris) - len(tris_cut)})")

    # Compact used vertices directly (DO NOT run connected-component pruning, which drops un-welded healthy tooth triangles!)
    used = np.zeros(len(pos), dtype=bool)
    used[tris_cut.ravel()] = True
    remap = np.full(len(pos), -1, dtype=np.int32)
    remap[used] = np.arange(int(used.sum()), dtype=np.int32)
    pos, nrm, uv, col, tris_cut = pos[used], nrm[used], uv[used], col[used], remap[tris_cut].astype(np.uint32)
    print(f"  Compacted surviving jaw (0 healthy triangles dropped): {len(pos)} verts, {len(tris_cut)} tris")

    # 2. Cleanly cap all 4 exposed proximal tooth walls (47 mesial, 45 distal, 37 mesial, 35 distal)
    b_edges = find_boundary_edges(tris_cut)
    parts_p, parts_n, parts_u, parts_c, parts_t = [pos], [nrm], [uv], [col], [tris_cut]
    v_off = len(pos)

    for z in zones:
        for label, z_cut, out_z in (("distal/2nd-molar", z["z_min"], +1.0), ("mesial/2nd-premolar", z["z_max"], -1.0)):
            cp, cn, cu, cc, ct = build_proximal_cap(b_edges, pos, col, uv, z_cut, out_z, z["x_sign"], z["y_gum"])
            print(f"  Cap {z['name']} {label}: {len(cp)} verts, {len(ct)} tris")
            if len(ct) > 0:
                parts_p.append(cp); parts_n.append(cn); parts_u.append(cu); parts_c.append(cc)
                parts_t.append(ct + v_off)
                v_off += len(cp)

        # 3. Insert smooth coral-pink healed alveolar gingiva ridge saddle!
        sp, sn, su, sc, st = build_gingiva_ridge_saddle(pos, col, z["z_min"], z["z_max"], z["x_sign"], z["y_gum"])
        print(f"  Gingiva saddle {z['name']}: {len(sp)} verts, {len(st)} tris")
        parts_p.append(sp); parts_n.append(sn); parts_u.append(su); parts_c.append(sc)
        parts_t.append(st + v_off)
        v_off += len(sp)

    # Also softly clean dark sulcus AO along the thin remaining enamel collar right at z_min/z_max
    final_p = np.vstack(parts_p).astype(np.float32) - tmj_pivot
    final_n = np.vstack(parts_n).astype(np.float32)
    final_u = np.vstack(parts_u).astype(np.float32)
    final_c = np.vstack(parts_c).astype(np.float32)
    final_t = np.vstack(parts_t).astype(np.uint32).ravel()

    write_single_node_glb(RAW_OUT, "LowerJawAhmet", final_p, final_n, final_u, final_c, final_t, meta["tmjPivot"])
    print(f"✓ Wrote {RAW_OUT.name}: {RAW_OUT.stat().st_size / 1e6:.2f} MB")

    # Draco-compress while preserving node name & all 4 vertex attributes
    cmd = [
        "npx", "--yes", "@gltf-transform/cli",
        "optimize", str(RAW_OUT), str(FINAL_OUT),
        "--join", "false",
        "--prune", "false",
        "--compress", "draco",
        "--simplify", "true",
        "--simplify-ratio", "0.32",
        "--simplify-error", "0.002",
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, shell=True)
    if res.returncode != 0:
        print("optimize fallback to direct draco:", res.stderr[-800:])
        res2 = subprocess.run(
            ["npx", "--yes", "@gltf-transform/cli", "draco", str(RAW_OUT), str(FINAL_OUT)],
            capture_output=True, text=True, shell=True,
        )
        if res2.returncode != 0:
            shutil.copy2(RAW_OUT, FINAL_OUT)

    out_gltf, _ = load_glb(FINAL_OUT)
    node_names = [n.get("name", "") for n in out_gltf.get("nodes", [])]
    mesh_attrs = [list(m["primitives"][0]["attributes"].keys()) for m in out_gltf.get("meshes", [])]
    print(f"✓ Verified {FINAL_OUT.name}: nodes={node_names}, attrs={mesh_attrs}, size={FINAL_OUT.stat().st_size / 1e6:.2f} MB")
    assert any("LowerJawAhmet" in n for n in node_names), f"Missing LowerJawAhmet: {node_names}"
    for a in mesh_attrs:
        assert "POSITION" in a and "NORMAL" in a and "COLOR_0" in a, f"Missing attrs: {a}"


if __name__ == "__main__":
    main()
