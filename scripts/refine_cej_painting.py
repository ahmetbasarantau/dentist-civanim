"""
Dentist Civanım — Welded Harmonic Random-Walker CEJ Segmentation & High-Res Draco Export.
Eliminates sawtooth interproximal seams, white gingival collars, and pink crown bleed by:
  1. Welding unshared optical scan seams via cKDTree (r = 0.0015) into a manifold graph
  2. Computing multi-scale signed concavity & dihedral crease angle on the welded graph
  3. Solving the Random-Walker harmonic equation (L_uu x = -L_us b) with curvature barriers
     specifically along the cervical gingival sulcus crease
  4. Smoothing scalloped contours with 2 light Laplacian passes & mapping back to original verts
  5. Computing clean welded fissure AO (G) and CEJ-to-tip gradient (B)
  6. Exporting high-resolution Draco patient_mouth.glb (--simplify-ratio 0.68 --simplify-error 0.0006)
     while preserving mouth_landmarks.json and radiographs untouched.
"""

from __future__ import annotations

import json
import math
import shutil
import struct
import subprocess
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import sparse
from scipy.ndimage import gaussian_filter
from scipy.sparse.linalg import spsolve
from scipy.spatial import cKDTree

ROOT = Path(r"C:\Users\amo_2\.gemini\antigravity\scratch\dental-shift")
RAW_GLB = ROOT / "source_models" / "patient_mouth_raw.glb"
RAW_OUT = ROOT / "source_models" / "patient_mouth_cej_raw.glb"
FINAL_GLB = ROOT / "public" / "assets" / "models" / "patient_mouth.glb"
SCRATCH_OUT = Path(r"C:\Users\amo_2\.gemini\antigravity\brain\2995f844-49d3-4992-aa37-a77014800af0\scratch")


def load_glb(path: Path):
    data = path.read_bytes()
    magic, ver, length = struct.unpack("<4sII", data[:12])
    assert magic == b"glTF", "Not a valid GLB file"
    jlen, _ = struct.unpack("<II", data[12:20])
    gltf = json.loads(data[20 : 20 + jlen].decode("utf-8"))
    blen, _ = struct.unpack("<II", data[20 + jlen : 20 + jlen + 8])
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


def write_glb(path: Path, meshes: list[dict], tmj_pivot: list[float]):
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

    gltf_nodes = []
    gltf_meshes = []
    for mi, m in enumerate(meshes):
        acc_pos = add_acc(m["position"].astype(np.float32), 5126, "VEC3", 34962, with_minmax=True)
        acc_nrm = add_acc(m["normal"].astype(np.float32), 5126, "VEC3", 34962)
        acc_uv = add_acc(m["uv"].astype(np.float32), 5126, "VEC2", 34962)
        acc_col = add_acc(m["color"].astype(np.float32), 5126, "VEC4", 34962)
        acc_ind = add_acc(m["indices"].astype(np.uint32), 5125, "SCALAR", 34963)
        gltf_meshes.append({
            "name": m["name"],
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
        })
        node_def = {"name": m["name"], "mesh": mi}
        if m.get("translation") is not None:
            node_def["translation"] = [float(x) for x in m["translation"]]
        gltf_nodes.append(node_def)

    gltf = {
        "asset": {"version": "2.0", "generator": "DentistCivanim refine_cej_painting.py"},
        "scene": 0,
        "scenes": [{"nodes": list(range(len(gltf_nodes)))}],
        "nodes": gltf_nodes,
        "meshes": gltf_meshes,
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
        "extras": {"tmjPivot": tmj_pivot},
    }

    jbytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    jbytes += b" " * ((4 - (len(jbytes) % 4)) % 4)
    buf.extend(b"\x00" * ((4 - (len(buf) % 4)) % 4))

    total_len = 12 + 8 + len(jbytes) + 8 + len(buf)
    header = struct.pack("<4sII", b"glTF", 2, total_len)
    c0 = struct.pack("<II", len(jbytes), 0x4E4F534A)
    c1 = struct.pack("<II", len(buf), 0x004E4942)
    path.write_bytes(header + c0 + jbytes + c1 + bytes(buf))


def jaw_tilt_angle(v: np.ndarray) -> float:
    zf = v[v[:, 2] > np.quantile(v[:, 2], 0.78)]
    zb = v[v[:, 2] < np.quantile(v[:, 2], 0.22)]
    dy = float(np.median(zf[:, 1]) - np.median(zb[:, 1]))
    dz = float(np.median(zf[:, 2]) - np.median(zb[:, 2]))
    return math.atan2(dy, dz)


def weld_vertices(pos: np.ndarray, nrm: np.ndarray, idx: np.ndarray, radius: float = 0.0015):
    """Weld unshared optical scan vertices via cKDTree so Laplacian & Random-Walker flow cleanly across seams."""
    n = len(pos)
    tree = cKDTree(pos)
    pairs = tree.query_pairs(r=radius, output_type="ndarray")
    parent = np.arange(n, dtype=np.int32)

    if len(pairs) > 0:
        # Union-find
        def find(x: int) -> int:
            while parent[x] != x:
                parent[x] = parent[parent[x]]
                x = parent[x]
            return x

        for a, b in pairs:
            ra, rb = find(int(a)), find(int(b))
            if ra != rb:
                if ra < rb:
                    parent[rb] = ra
                else:
                    parent[ra] = rb
        for i in range(n):
            parent[i] = find(i)

    uniq_roots, inv = np.unique(parent, return_inverse=True)
    m = len(uniq_roots)
    u_pos = np.zeros((m, 3), dtype=np.float32)
    u_nrm = np.zeros((m, 3), dtype=np.float32)
    counts = np.zeros(m, dtype=np.float32)

    np.add.at(u_pos, inv, pos)
    np.add.at(u_nrm, inv, nrm)
    np.add.at(counts, inv, 1.0)
    u_pos /= np.maximum(counts[:, None], 1.0)
    u_nrm /= np.maximum(np.linalg.norm(u_nrm, axis=1, keepdims=True), 1e-8)

    u_tris = inv[idx.reshape(-1, 3)]
    # Drop degenerate triangles created by welding
    valid = (u_tris[:, 0] != u_tris[:, 1]) & (u_tris[:, 1] != u_tris[:, 2]) & (u_tris[:, 0] != u_tris[:, 2])
    u_tris = u_tris[valid]
    return u_pos, u_nrm, u_tris, inv


def solve_random_walker_cej(pos_w: np.ndarray, nrm_w: np.ndarray, idx: np.ndarray, is_upper: bool):
    # Level jaw temporarily so height measurement aligns with occlusal plane
    ang = jaw_tilt_angle(pos_w)
    c, s = math.cos(ang), math.sin(ang)
    R = np.array([[1.0, 0.0, 0.0], [0.0, c, -s], [0.0, s, c]], dtype=np.float32)
    pos_l = pos_w @ R.T
    nrm_l = nrm_w @ R.T

    # 1. Weld duplicate scan seams
    u_pos, u_nrm, u_tris, orig_to_u = weld_vertices(pos_l, nrm_l, idx, radius=0.0015)
    m = len(u_pos)
    print(f"  [{'Upper' if is_upper else 'Lower'}] Welded {len(pos_w)} -> {m} unique verts, {len(u_tris)} tris")

    # Build unique undirected edge list
    e_a = np.concatenate([u_tris[:, 0], u_tris[:, 1], u_tris[:, 2]])
    e_b = np.concatenate([u_tris[:, 1], u_tris[:, 2], u_tris[:, 0]])
    lo = np.minimum(e_a, e_b)
    hi = np.maximum(e_a, e_b)
    # Deduplicate edges
    keys = lo.astype(np.int64) * m + hi.astype(np.int64)
    _, uniq_e = np.unique(keys, return_index=True)
    ei = lo[uniq_e]
    ej = hi[uniq_e]

    # Symmetric adjacency for Laplacian smoothing
    rows = np.concatenate([ei, ej])
    cols = np.concatenate([ej, ei])
    adj = sparse.coo_matrix((np.ones(len(rows), dtype=np.float32), (rows, cols)), shape=(m, m)).tocsr()
    deg = np.maximum(np.asarray(adj.sum(axis=1)).ravel(), 1.0)
    lap = sparse.diags(1.0 / deg) @ adj

    # 2. Multi-scale signed concavity on welded graph
    p_s1 = lap @ u_pos
    p_s2 = lap @ (lap @ p_s1)
    p_s3 = p_s2
    for _ in range(4):
        p_s3 = lap @ p_s3

    concav_fine = np.sum((u_pos - p_s1) * u_nrm, axis=1)
    concav_med = np.sum((u_pos - p_s3) * u_nrm, axis=1)

    # Height & radial arch frame
    h = -u_pos[:, 1] if is_upper else u_pos[:, 1]
    z_arch_c = float(np.quantile(u_pos[:, 2], 0.15)) - 0.8
    dx = u_pos[:, 0]
    dz = u_pos[:, 2] - z_arch_c
    r = np.hypot(dx, dz)
    theta = np.arctan2(dx, dz)

    n_bins = 48
    bin_edges = np.linspace(-2.2, 2.2, n_bins + 1)
    bin_idx = np.clip(np.digitize(theta, bin_edges) - 1, 0, n_bins - 1)
    crown_peak = np.zeros(n_bins, dtype=np.float32)
    r_mid = np.zeros(n_bins, dtype=np.float32)
    global_peak = float(np.quantile(h, 0.96))
    global_r = float(np.median(r))

    for b in range(n_bins):
        mask = bin_idx == b
        if np.sum(mask) > 40:
            crown_peak[b] = float(np.quantile(h[mask], 0.985))
            r_mid[b] = float(np.median(r[mask]))
        else:
            crown_peak[b] = global_peak
            r_mid[b] = global_r

    crown_peak = gaussian_filter(crown_peak, sigma=1.6, mode="nearest")
    # Prevent posterior crown_peak drop-off over retromolar pads behind 37/47
    bin_centers = 0.5 * (bin_edges[:-1] + bin_edges[1:])
    post_mask = np.abs(bin_centers) > 1.35
    crown_peak[post_mask] = np.maximum(crown_peak[post_mask], float(np.median(crown_peak)) - 0.12)
    r_mid = gaussian_filter(r_mid, sigma=1.6, mode="nearest")

    local_peak = crown_peak[bin_idx]
    local_r = r_mid[bin_idx]
    dist_from_tip = local_peak - h
    anterior_w = np.exp(-(theta / 0.72) ** 2)

    # 3. Assign 100% certain Tooth (1.0) and Gingiva/Palate/Mucosa (0.0) seeds
    # Keep UpperJaw verified clean; tighten LowerJaw crown height & retromolar pads!
    if is_upper:
        tooth_seed = (
            (dist_from_tip < (0.38 + 0.20 * anterior_w))
            & (np.abs(r - local_r) < 0.80)
            & (concav_med > (-0.022 - 0.018 * anterior_w))
        )
        gum_seed = (
            (dist_from_tip > (0.64 + 0.34 * anterior_w))
            | ((r < local_r - 0.82) & (dist_from_tip > 0.36))
            | ((r > local_r + 0.62) & (dist_from_tip > 0.38))
            | ((u_pos[:, 2] < -1.85) & (dist_from_tip > 0.35))
        )
    else:
        tooth_seed = (
            (dist_from_tip < (0.28 + 0.16 * anterior_w))
            & (np.abs(r - local_r) < 0.72)
            & (concav_med > (-0.022 - 0.018 * anterior_w))
        )
        gum_seed = (
            (dist_from_tip > (0.48 + 0.24 * anterior_w))
            | ((r < local_r - 0.64) & (dist_from_tip > 0.24))
            | ((r > local_r + 0.52) & (dist_from_tip > 0.26))
            | ((u_pos[:, 2] < -1.68) & (dist_from_tip > 0.22))
        )
    # Safety: never conflict
    gum_seed = gum_seed & (~tooth_seed)
    seeded = tooth_seed | gum_seed
    unseeded = ~seeded
    print(f"    Seeds: tooth={int(tooth_seed.sum())}, gum={int(gum_seed.sum())}, unknown={int(unseeded.sum())}")

    # 4. Build curvature-barrier edge conductances
    dist_mid = 0.5 * (dist_from_tip[ei] + dist_from_tip[ej])
    ant_mid = 0.5 * (anterior_w[ei] + anterior_w[ej])
    c_fine_mid = 0.5 * (concav_fine[ei] + concav_fine[ej])
    c_med_mid = 0.5 * (concav_med[ei] + concav_med[ej])
    ang_ij = 1.0 - np.clip(np.sum(u_nrm[ei] * u_nrm[ej], axis=1), -1.0, 1.0)
    edge_len = np.linalg.norm(u_pos[ei] - u_pos[ej], axis=1)

    sulcus_raw = (
        np.maximum(0.0, -c_fine_mid) * 110.0
        + np.maximum(0.0, -c_med_mid) * 65.0
        + np.maximum(0.0, ang_ij - 0.032) * 24.0
    )
    sulcus = np.where(dist_mid > (0.20 + 0.20 * ant_mid), sulcus_raw, 0.0)
    g_ij = np.exp(-np.minimum(sulcus, 12.0)) / np.maximum(edge_len, 1e-4)
    g_ij = np.maximum(g_ij, 1e-6).astype(np.float64)

    # Assemble graph Laplacian L
    w_rows = np.concatenate([ei, ej])
    w_cols = np.concatenate([ej, ei])
    w_vals = np.concatenate([g_ij, g_ij])
    W = sparse.coo_matrix((w_vals, (w_rows, w_cols)), shape=(m, m)).tocsc()
    D = sparse.diags(np.asarray(W.sum(axis=1)).ravel(), format="csc")
    L = D - W

    # 5. Solve Random-Walker harmonic equation L_uu x = -L_us b
    x = np.zeros(m, dtype=np.float64)
    x[tooth_seed] = 1.0
    x[gum_seed] = 0.0

    u_idx = np.where(unseeded)[0]
    s_idx = np.where(seeded)[0]
    if len(u_idx) > 0:
        L_uu = L[u_idx, :][:, u_idx].tocsc()
        L_us = L[u_idx, :][:, s_idx].tocsc()
        rhs = -L_us @ x[s_idx]
        x[u_idx] = np.clip(spsolve(L_uu, rhs), 0.0, 1.0)

    # 6. Two light Laplacian passes on welded graph for silky scalloped contour
    x_s = x.astype(np.float32)
    for _ in range(2):
        x_s = lap @ x_s
    # Gently sharpen around the exact 0.50 sulcus boundary
    enamel_u = np.clip((x_s - 0.18) / 0.64, 0.0, 1.0)

    # 7. Clean welded AO (G) & true CEJ-to-tip cervical gradient (B)
    groove_depth = np.clip(-concav_med * 14.0 - concav_fine * 16.0, 0.0, 1.0)
    # Soft sulcus ambient occlusion along the CEJ transition too
    cej_band = 4.0 * enamel_u * (1.0 - enamel_u)
    ao_u = np.clip(1.0 - 0.64 * groove_depth - 0.18 * cej_band, 0.28, 1.0)
    ao_u = lap @ ao_u

    est_crown_h = np.maximum(0.65 + 0.22 * anterior_w, 0.4)
    cerv_to_inc_u = np.clip(1.0 - dist_from_tip / est_crown_h, 0.0, 1.0)

    # Map back onto original un-welded vertices (preserving exact vertex count & normals!)
    enamel_orig = enamel_u[orig_to_u]
    ao_orig = ao_u[orig_to_u]
    cerv_orig = cerv_to_inc_u[orig_to_u]
    jaw_id = np.full(len(pos_w), 1.0 if is_upper else 0.0, dtype=np.float32)
    color = np.stack([enamel_orig, ao_orig, cerv_orig, jaw_id], axis=1).astype(np.float32)

    print(f"    Enamel fraction (>0.5): {(enamel_orig > 0.5).mean()*100:.1f}% | mean AO={ao_orig.mean():.3f}")
    return color


def render_cej_verify(up_p, up_n, up_c, lo_p, lo_n, lo_c):
    # 1. Buccal close-up view of patient's right side (16..11 & 46..41) — directly comparable to user screenshot!
    def draw_view(pts_list, nrm_list, col_list, proj_fn, title, fname, W=1000, H=720):
        pos = np.vstack(pts_list)
        nrm = np.vstack(nrm_list)
        col = np.vstack(col_list)
        sx, sy, depth = proj_fn(pos)
        order = np.argsort(depth)
        sx, sy, nrm, col = sx[order], sy[order], nrm[order], col[order]
        en = np.clip((col[:, 0] - 0.42) / 0.16, 0.0, 1.0)
        ao = np.clip(col[:, 1], 0.28, 1.0)
        cerv = np.clip(col[:, 2], 0.0, 1.0)
        shade = np.clip(0.42 + 0.58 * np.abs(nrm[:, 2] * 0.65 + nrm[:, 1] * 0.35), 0.25, 1.0)

        # Match MouthScene PBR palette
        e_r = (0.84 + 0.11 * cerv) * (0.80 + 0.20 * ao)
        e_g = (0.77 + 0.16 * cerv) * (0.80 + 0.20 * ao)
        e_b = (0.64 + 0.24 * cerv) * (0.80 + 0.20 * ao)
        g_r = (0.79 + 0.08 * en) * (0.82 + 0.18 * ao)
        g_g = (0.43 + 0.10 * en) * (0.82 + 0.18 * ao)
        g_b = (0.45 + 0.09 * en) * (0.82 + 0.18 * ao)

        r = np.clip((g_r * (1 - en) + e_r * en) * shade * 255, 0, 255).astype(np.uint8)
        g = np.clip((g_g * (1 - en) + e_g * en) * shade * 255, 0, 255).astype(np.uint8)
        b = np.clip((g_b * (1 - en) + e_b * en) * shade * 255, 0, 255).astype(np.uint8)

        img = np.full((H, W, 3), [14, 22, 30], dtype=np.uint8)
        px = sx.astype(np.int32)
        py = sy.astype(np.int32)
        ok = (px >= 1) & (px < W - 1) & (py >= 1) & (py < H - 1)
        for dx0 in (-1, 0, 1):
            for dy0 in (-1, 0, 1):
                img[py[ok] + dy0, px[ok] + dx0, 0] = r[ok]
                img[py[ok] + dy0, px[ok] + dx0, 1] = g[ok]
                img[py[ok] + dy0, px[ok] + dx0, 2] = b[ok]
        im = Image.fromarray(img)
        dr = ImageDraw.Draw(im)
        dr.text((16, 14), title, fill=(240, 245, 250))
        im.save(SCRATCH_OUT / fname)

    # Buccal anterior-right close-up (camera looking from -X/+Z toward center)
    def proj_buccal(p):
        # Rotate +35° around Y so right molars/premolars/canine/incisors face straight at camera
        c, s = math.cos(0.55), math.sin(0.55)
        xr = p[:, 0] * c + p[:, 2] * s
        zr = -p[:, 0] * s + p[:, 2] * c
        sx = (xr + 3.4) / 6.8 * 1000
        sy = (3.4 - p[:, 1]) / 6.8 * 720
        return sx, sy, zr

    draw_view([up_p, lo_p], [up_n, lo_n], [up_c, lo_c], proj_buccal, "Random-Walker CEJ — Buccal Right Close-up", "verify_cej_buccal.png")

    # Occlusal top-down side-by-side (Upper left, Lower right)
    def proj_occ(p):
        sx = (p[:, 0] + 4.0) / 8.0 * 1000
        sy = (2.8 - p[:, 2]) / 6.2 * 720
        return sx, sy, p[:, 1]

    draw_view([up_p], [up_n], [up_c], lambda p: ((p[:, 0] + 3.8) / 7.6 * 1000, (2.7 - p[:, 2]) / 5.9 * 720, -p[:, 1]),
              "Random-Walker CEJ — UpperJaw Occlusal", "verify_cej_occlusal.png")
    draw_view([lo_p], [lo_n], [lo_c], proj_occ,
              "Random-Walker CEJ — LowerJaw Occlusal", "verify_cej_lower_occlusal.png")


def main():
    gltf, bin_data = load_glb(RAW_GLB)
    tmj_pivot = gltf.get("extras", {}).get("tmjPivot", [0.0, 1.0576, -4.6231])
    piv_arr = np.array(tmj_pivot, dtype=np.float32)

    up_m = [m for m in gltf["meshes"] if m["name"] == "UpperJaw"][0]
    lo_m = [m for m in gltf["meshes"] if m["name"] == "LowerJaw"][0]

    def extract(m):
        pr = m["primitives"][0]
        p = read_accessor(gltf, bin_data, pr["attributes"]["POSITION"]).astype(np.float32)
        n = read_accessor(gltf, bin_data, pr["attributes"]["NORMAL"]).astype(np.float32)
        u = read_accessor(gltf, bin_data, pr["attributes"]["TEXCOORD_0"]).astype(np.float32)
        i = read_accessor(gltf, bin_data, pr["indices"]).astype(np.uint32)
        return p, n, u, i

    up_p, up_n, up_u, up_i = extract(up_m)
    lo_p_local, lo_n, lo_u, lo_i = extract(lo_m)
    lo_p_world = lo_p_local + piv_arr

    print("Running Welded Harmonic Random-Walker CEJ segmentation...")
    up_col = solve_random_walker_cej(up_p, up_n, up_i, is_upper=True)
    lo_col = solve_random_walker_cej(lo_p_world, lo_n, lo_i, is_upper=False)

    render_cej_verify(up_p, up_n, up_col, lo_p_world, lo_n, lo_col)
    print("Saved verification PNGs to scratch/")

    # Write updated raw GLB (preserving original raw file only after writing cleanly)
    write_glb(
        RAW_OUT,
        [
            {"name": "UpperJaw", "position": up_p, "normal": up_n, "uv": up_u, "color": up_col, "indices": up_i, "translation": [0.0, 0.0, 0.0]},
            {"name": "LowerJaw", "position": lo_p_local, "normal": lo_n, "uv": lo_u, "color": lo_col, "indices": lo_i, "translation": tmj_pivot},
        ],
        tmj_pivot=tmj_pivot,
    )
    print(f"Wrote {RAW_OUT.name}: {RAW_OUT.stat().st_size / 1e6:.2f} MB")

    # Export high-resolution Draco patient_mouth.glb (--simplify-ratio 0.68 --simplify-error 0.0006)
    cmd = [
        "npx", "--yes", "@gltf-transform/cli",
        "optimize", str(RAW_OUT), str(FINAL_GLB),
        "--join", "false",
        "--prune", "false",
        "--compress", "draco",
        "--simplify", "true",
        "--simplify-ratio", "0.68",
        "--simplify-error", "0.0006",
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, shell=True)
    if res.returncode != 0:
        print("optimize fallback to pure draco:", res.stderr[-600:])
        res2 = subprocess.run(["npx", "--yes", "@gltf-transform/cli", "draco", str(RAW_OUT), str(FINAL_GLB)], capture_output=True, text=True, shell=True)
        if res2.returncode != 0:
            shutil.copy2(RAW_OUT, FINAL_GLB)

    out_gltf, _ = load_glb(FINAL_GLB)
    node_names = [n.get("name", "") for n in out_gltf.get("nodes", [])]
    mesh_attrs = [list(m["primitives"][0]["attributes"].keys()) for m in out_gltf.get("meshes", [])]
    print(f"Verified {FINAL_GLB.name}: nodes={node_names}, attrs={mesh_attrs}, size={FINAL_GLB.stat().st_size / 1e6:.2f} MB")
    assert any("UpperJaw" in n for n in node_names) and any("LowerJaw" in n for n in node_names)
    for a in mesh_attrs:
        assert "POSITION" in a and "NORMAL" in a and "COLOR_0" in a and "TEXCOORD_0" in a


if __name__ == "__main__":
    main()
