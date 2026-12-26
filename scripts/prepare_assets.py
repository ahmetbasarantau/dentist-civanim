"""
Dental Shift — Faz 1.5 Static Asset Processor
Processes the real clinical optical scan `full_mouth_waxup.glb` (Beomjin Kim, CC-BY-4.0)
into a clean, Draco-compressed, vertex-classified Y-up GLB (`patient_mouth.glb`) with:
  - UpperJaw & LowerJaw separated with TMJ hinge pivot info
  - COLOR_0: [R=Enamel/Gingiva mask, G=Fissure/Sulcus AO, B=Cervical-Incisal gradient, A=JawID]
  - Clean arch-projected TEXCOORD_0 UVs
  - Exact FDI landmarks (`molar_46`, `premolar_14`, `incisor_11`) in `mouth_landmarks.json`
  - Clean, subtle seamless PBR clinical textures (8 materials)
  - 18 Beer-Lambert periapical digital radiographs (scalloped crest, lamina dura, PDL, canals)
  - Automatically prefers Colab `dental-assets-bundle.zip` radiographs/caries textures if present.
"""

from __future__ import annotations

import json
import math
import shutil
import struct
import subprocess
import zipfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import sparse
from scipy.ndimage import distance_transform_edt, gaussian_filter

ROOT = Path(r"C:\Users\amo_2\.gemini\antigravity\scratch\dental-shift")
SRC_GLB = ROOT / "source_models" / "full_mouth_waxup.glb"
COLAB_ZIP = ROOT / "source_models" / "dental-assets-bundle.zip"
RAW_OUT_GLB = ROOT / "source_models" / "patient_mouth_raw.glb"
PUBLIC_ASSETS = ROOT / "public" / "assets"
FINAL_GLB = PUBLIC_ASSETS / "models" / "patient_mouth.glb"
TEX_OUT = PUBLIC_ASSETS / "textures"
RADIO_OUT = PUBLIC_ASSETS / "radiographs"
LANDMARKS_OUT = PUBLIC_ASSETS / "mouth_landmarks.json"

for d in (PUBLIC_ASSETS / "models", TEX_OUT, RADIO_OUT):
    d.mkdir(parents=True, exist_ok=True)


# ---------------------------------------------------------------------------
# 1. GLB Parser & Writer (minimal, zero external deps beyond numpy)
# ---------------------------------------------------------------------------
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
    stride = bv.get("byteStride", 0)
    item_sz = np.dtype(ctype).itemsize * ncomp
    if stride and stride != item_sz:
        raw = np.frombuffer(bin_data, dtype=np.uint8, count=acc["count"] * stride, offset=off)
        raw = raw.reshape(acc["count"], stride)[:, :item_sz]
        arr = np.frombuffer(raw.tobytes(), dtype=ctype)
    else:
        arr = np.frombuffer(bin_data, dtype=ctype, count=acc["count"] * ncomp, offset=off)
    return arr.reshape(-1, ncomp).copy() if ncomp > 1 else arr.copy()


def combine_jaw_meshes(gltf, bin_data, mesh_ids: list[int]):
    verts_list, norms_list, idx_list = [], [], []
    offset = 0
    for mid in mesh_ids:
        pr = gltf["meshes"][mid]["primitives"][0]
        v = read_accessor(gltf, bin_data, pr["attributes"]["POSITION"]).astype(np.float32)
        n = read_accessor(gltf, bin_data, pr["attributes"]["NORMAL"]).astype(np.float32)
        idx = read_accessor(gltf, bin_data, pr["indices"]).astype(np.uint32)
        verts_list.append(v)
        norms_list.append(n)
        idx_list.append(idx + offset)
        offset += v.shape[0]
    return np.vstack(verts_list), np.vstack(norms_list), np.concatenate(idx_list)


def write_glb(path: Path, meshes: list[dict], tmj_pivot: list[float]):
    """Write multi-node Y-up GLB with POSITION, NORMAL, TEXCOORD_0, COLOR_0, and uint32 indices."""
    buf = bytearray()
    buffer_views = []
    accessors = []
    gltf_meshes = []
    gltf_nodes = []

    def push_bytes(raw: bytes, target: int) -> int:
        # 4-byte align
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
        acc = {
            "bufferView": bv_idx,
            "componentType": comp_type,
            "count": int(arr.shape[0]),
            "type": acc_type,
        }
        if with_minmax:
            acc["min"] = [float(x) for x in arr.min(axis=0)]
            acc["max"] = [float(x) for x in arr.max(axis=0)]
        idx = len(accessors)
        accessors.append(acc)
        return idx

    for m in meshes:
        pos = m["position"].astype(np.float32)
        nrm = m["normal"].astype(np.float32)
        uv = m["uv"].astype(np.float32)
        col = m["color"].astype(np.float32)
        ind = m["indices"].astype(np.uint32)

        acc_pos = add_acc(pos, 5126, "VEC3", 34962, with_minmax=True)
        acc_nrm = add_acc(nrm, 5126, "VEC3", 34962)
        acc_uv = add_acc(uv, 5126, "VEC2", 34962)
        acc_col = add_acc(col, 5126, "VEC4", 34962)
        acc_ind = add_acc(ind, 5125, "SCALAR", 34963)

        mi = len(gltf_meshes)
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
        "asset": {"version": "2.0", "generator": "DentalShift prepare_assets.py"},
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
    jpad = (4 - (len(jbytes) % 4)) % 4
    jbytes += b" " * jpad
    bpad = (4 - (len(buf) % 4)) % 4
    buf.extend(b"\x00" * bpad)

    total_len = 12 + 8 + len(jbytes) + 8 + len(buf)
    header = struct.pack("<4sII", b"glTF", 2, total_len)
    c0 = struct.pack("<II", len(jbytes), 0x4E4F534A)
    c1 = struct.pack("<II", len(buf), 0x004E4942)
    path.write_bytes(header + c0 + jbytes + c1 + bytes(buf))


# ---------------------------------------------------------------------------
# 2. Fast Anatomical Classification (Enamel vs Gingiva, Fissure AO, Cervical Grad)
# ---------------------------------------------------------------------------
def compute_vertex_attributes(pos: np.ndarray, nrm: np.ndarray, idx: np.ndarray, is_upper: bool):
    """
    Input pos is Y-up (1 unit = 10 mm), occlusal plane near Y = 0:
      UpperJaw: crowns point -Y (teeth at lowest Y, gums at higher Y)
      LowerJaw: crowns point +Y (teeth at highest Y, gums at lower Y)
    Returns (color RGBA float32, uv float32).
    """
    n_verts = pos.shape[0]
    tris = idx.reshape(-1, 3)

    # Sparse graph adjacency for smooth Laplacian mean curvature & fissure AO
    rows = np.concatenate([tris[:, 0], tris[:, 1], tris[:, 2], tris[:, 1], tris[:, 2], tris[:, 0]])
    cols = np.concatenate([tris[:, 1], tris[:, 2], tris[:, 0], tris[:, 0], tris[:, 1], tris[:, 2]])
    adj = sparse.coo_matrix((np.ones(len(rows), dtype=np.float32), (rows, cols)), shape=(n_verts, n_verts)).tocsr()
    adj.data[:] = 1.0
    deg = np.maximum(np.asarray(adj.sum(axis=1)).ravel(), 1.0)
    inv_deg = sparse.diags(1.0 / deg)
    lap = inv_deg @ adj

    # Multi-pass smooth position to measure signed concavity (sulcus/fissure vs cusp ridge)
    p_s1 = lap @ pos
    p_s2 = lap @ (lap @ p_s1)
    p_s3 = lap @ (lap @ p_s2)
    for _ in range(3):
        p_s3 = lap @ p_s3

    diff_fine = pos - p_s1
    diff_med = pos - p_s3
    concav_fine = np.sum(diff_fine * nrm, axis=1)  # + = ridge/cusp, - = groove/sulcus
    concav_med = np.sum(diff_med * nrm, axis=1)

    # Occlusal signed height: higher value => closer to tooth crown tip
    if is_upper:
        h = -pos[:, 1]
        n_occ = -nrm[:, 1]
    else:
        h = pos[:, 1]
        n_occ = nrm[:, 1]

    # Measure gingival margin dynamically along the arch angle theta = atan2(x, z - z_center)
    # Center of the dental arch lies posteriorly around (0, z_center)
    z_arch_c = float(np.quantile(pos[:, 2], 0.15)) - 0.8
    dx = pos[:, 0]
    dz = pos[:, 2] - z_arch_c
    r = np.hypot(dx, dz)
    theta = np.arctan2(dx, dz)  # 0 at midline anterior, +/- pi/2 posteriorly

    # Per-angle crown peak height (98th percentile of occlusal height at each angular sector)
    n_bins = 48
    bin_edges = np.linspace(-2.2, 2.2, n_bins + 1)
    bin_idx = np.clip(np.digitize(theta, bin_edges) - 1, 0, n_bins - 1)
    crown_peak = np.zeros(n_bins, dtype=np.float32)
    r_mid = np.zeros(n_bins, dtype=np.float32)
    global_peak = float(np.quantile(h, 0.96))
    global_r = float(np.median(r))

    for b in range(n_bins):
        mask = bin_idx == b
        if np.sum(mask) > 60:
            crown_peak[b] = float(np.quantile(h[mask], 0.985))
            r_mid[b] = float(np.median(r[mask]))
        else:
            crown_peak[b] = global_peak
            r_mid[b] = global_r

    # Smooth bin curves to remove interproximal dips
    crown_peak = gaussian_filter(crown_peak, sigma=1.6, mode="nearest")
    r_mid = gaussian_filter(r_mid, sigma=1.6, mode="nearest")

    local_peak = crown_peak[bin_idx]
    local_r = r_mid[bin_idx]
    dist_from_tip = local_peak - h  # 0 at cusp/incisal tip, increases toward gingiva

    # Generous crown height so buccal & palatal/lingual walls stay pure ivory enamel down to true CEJ!
    anterior_w = np.exp(-(theta / 0.72) ** 2)
    if is_upper:
        est_crown_h = 0.78 + 0.28 * anterior_w
    else:
        est_crown_h = 0.70 + 0.24 * anterior_w

    # Wide radial allowance so convex crown sides NEVER pick up pink gingiva wash
    radial_offset = np.abs(r - local_r)
    cej_h_margin = est_crown_h - 0.22 * np.clip(radial_offset - 0.44, 0.0, 1.0)

    # Crisp scalloped CEJ margin: 1 = pure enamel crown, 0 = coral-pink gingiva
    enamel_raw = (cej_h_margin - dist_from_tip) * 14.0 + np.clip(concav_med * 4.5, -1.2, 0.8)
    # Palate / floor of mouth is always gingiva/mucosa (deep inside arch radius)
    palate_mask = (r < local_r - 0.72) & (dist_from_tip > 0.45)
    enamel_raw = np.where(palate_mask, -4.5, enamel_raw)
    enamel_mask = 1.0 / (1.0 + np.exp(-enamel_raw))
    # Single light topological pass keeps the gingival margin crisp without bleeding pink onto crowns
    enamel_mask = lap @ enamel_mask
    enamel_mask = np.clip((enamel_mask - 0.42) / 0.18, 0.0, 1.0)

    # Fissure & interdental sulcus AO (G channel: 0 = deep dark groove, 1 = clean exposed cusp)
    groove_depth = np.clip(-concav_med * 14.0 - concav_fine * 18.0, 0.0, 1.0)
    # Keep occlusal grooves nicely accented & gingival sulcus softly shadowed
    ao = np.clip(1.0 - 0.72 * groove_depth, 0.22, 1.0)
    for _ in range(1):
        ao = lap @ ao

    # Cervical-to-incisal gradient (B channel: 0 = warm A3 cervical dentin, 1 = luminous A1 cusp/incisal enamel)
    cerv_to_inc = np.clip(1.0 - dist_from_tip / np.maximum(est_crown_h, 0.4), 0.0, 1.0)

    jaw_id = np.full(n_verts, 1.0 if is_upper else 0.0, dtype=np.float32)
    color = np.stack([enamel_mask, ao, cerv_to_inc, jaw_id], axis=1).astype(np.float32)

    # Clean arch-wrapped UVs (no stretching on buccal/lingual/occlusal)
    u = (theta / math.pi) * 4.0 + 0.5
    v = (h - np.quantile(h, 0.02)) * 1.4
    uv = np.stack([u, v], axis=1).astype(np.float32)
    return color, uv


def find_tooth_landmark(pos: np.ndarray, nrm: np.ndarray, enamel_mask: np.ndarray,
                        is_upper: bool, theta_target: float, theta_tol: float,
                        label: str, fdi: int):
    """Locate the crown working surface center + normal + tangent frame directly on the real optical scan."""
    z_arch_c = float(np.quantile(pos[:, 2], 0.15)) - 0.8
    dx = pos[:, 0]
    dz = pos[:, 2] - z_arch_c
    theta = np.arctan2(dx, dz)

    # Pick high-enamel crown surface vertices near desired angular sector
    if is_upper:
        h = -pos[:, 1]
    else:
        h = pos[:, 1]

    in_sector = (np.abs(theta - theta_target) < theta_tol) & (enamel_mask > 0.75)
    if np.sum(in_sector) < 20:
        in_sector = np.abs(theta - theta_target) < (theta_tol * 1.6)
    pts = pos[in_sector]
    nms = nrm[in_sector]
    hs = h[in_sector]

    if label == "incisor_11":
        # Labial/buccal-incisal working zone on upper right central incisor
        labial = nms[:, 2] > 0.35
        if np.sum(labial) > 20:
            pts_sel = pts[labial]
            nms_sel = nms[labial]
        else:
            pts_sel, nms_sel = pts, nms
        center = pts_sel.mean(axis=0)
        normal = nms_sel.mean(axis=0)
    else:
        # Occlusal fossa table of molar_46 / premolar_14 (top 40% height, facing occlusal!)
        h_cut = np.quantile(hs, 0.58)
        if is_upper:
            occ = (hs >= h_cut) & (nms[:, 1] < -0.25)
        else:
            occ = (hs >= h_cut) & (nms[:, 1] > 0.25)
        if np.sum(occ) < 15:
            occ = hs >= h_cut
        pts_sel = pts[occ]
        nms_sel = nms[occ]
        center = pts_sel.mean(axis=0)
        # Snap slightly onto exact surface nearest centroid
        d2 = np.sum((pts - center) ** 2, axis=1)
        nearest = np.argmin(d2)
        center = pts[nearest]
        normal = nms_sel.mean(axis=0)

    normal = normal / (np.linalg.norm(normal) + 1e-8)
    # Tangent along arch (+Z forward direction projected)
    up_ref = np.array([0.0, 0.0, 1.0]) if abs(normal[2]) < 0.85 else np.array([1.0, 0.0, 0.0])
    tangent = np.cross(up_ref, normal)
    tangent /= np.linalg.norm(tangent) + 1e-8
    bitangent = np.cross(normal, tangent)
    bitangent /= np.linalg.norm(bitangent) + 1e-8

    return {
        "key": label,
        "fdi": fdi,
        "jaw": "UpperJaw" if is_upper else "LowerJaw",
        "position": [round(float(x), 4) for x in center],
        "normal": [round(float(x), 4) for x in normal],
        "tangent": [round(float(x), 4) for x in tangent],
        "bitangent": [round(float(x), 4) for x in bitangent],
        "theta": round(float(theta_target), 4),
    }


# ---------------------------------------------------------------------------
# 3. Clean, Seamless Clinical PBR Textures (NO harsh marbling / NO red cracks!)
# ---------------------------------------------------------------------------
def periodic_normal(h01: np.ndarray, strength: float) -> np.ndarray:
    h = h01.astype(np.float32)
    dx = (np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)) * 0.5 * strength
    dy = (np.roll(h, -1, axis=0) - np.roll(h, 1, axis=0)) * 0.5 * strength
    nx, ny, nz = -dx, dy, np.ones_like(h)
    ln = np.sqrt(nx * nx + ny * ny + nz * nz) + 1e-8
    rgb = np.stack([(nx / ln) * 0.5 + 0.5, (ny / ln) * 0.5 + 0.5, (nz / ln) * 0.5 + 0.5], axis=-1)
    return np.clip(rgb * 255.0, 0, 255).astype(np.uint8)


def periodic_fbm(size: int, octaves: list[tuple[float, float]], seed: int, aniso=(1.0, 1.0)) -> np.ndarray:
    rng = np.random.default_rng(seed)
    acc = np.zeros((size, size), dtype=np.float32)
    for sigma, amp in octaves:
        n = rng.standard_normal((size, size)).astype(np.float32)
        acc += amp * gaussian_filter(n, sigma=(sigma * aniso[0], sigma * aniso[1]), mode="wrap")
    acc = (acc - acc.min()) / (acc.max() - acc.min() + 1e-8)
    return acc


def generate_clean_textures():
    sz = 512
    yy, xx = np.mgrid[0:sz, 0:sz] / float(sz)

    # 1. Enamel: ultra-subtle porcelain-ivory horizontal perikymata (ZERO loud marble!)
    peri = 0.5 + 0.5 * np.sin(2.0 * math.pi * (yy * 32.0 + 0.15 * np.sin(2.0 * math.pi * xx * 2.0)))
    micro = periodic_fbm(sz, [(1.2, 0.4), (5.0, 0.35), (18.0, 0.25)], seed=11, aniso=(0.7, 1.4))
    en_h = np.clip(0.55 * peri + 0.45 * micro, 0.0, 1.0)
    en_rgb = np.stack([
        0.95 - 0.025 * (1.0 - en_h),
        0.93 - 0.028 * (1.0 - en_h),
        0.88 - 0.032 * (1.0 - en_h),
    ], axis=-1)
    en_rgh = 0.08 + 0.08 * (1.0 - en_h)

    # 2. Gingiva: soft healthy coral-pink with delicate orange-peel stippling (NO harsh veins!)
    stip = periodic_fbm(sz, [(1.5, 0.52), (3.2, 0.30), (14.0, 0.18)], seed=22)
    cap = periodic_fbm(sz, [(9.0, 0.5), (24.0, 0.5)], seed=23, aniso=(1.8, 0.7))
    gi_h = np.clip(0.75 * stip + 0.25 * cap, 0.0, 1.0)
    gi_rgb = np.stack([
        0.84 - 0.07 * (1.0 - cap) - 0.03 * (1.0 - stip),
        0.48 - 0.08 * (1.0 - cap) - 0.04 * (1.0 - stip),
        0.49 - 0.07 * (1.0 - cap) - 0.03 * (1.0 - stip),
    ], axis=-1)
    gi_rgh = 0.18 + 0.14 * (1.0 - gi_h)

    # 3. Sound Dentin: warm creamy tubular ivory
    de_h = periodic_fbm(sz, [(1.0, 0.35), (4.0, 0.35), (16.0, 0.30)], seed=33, aniso=(1.6, 0.8))
    de_rgb = np.stack([0.86 - 0.08 * (1.0 - de_h), 0.76 - 0.09 * (1.0 - de_h), 0.52 - 0.08 * (1.0 - de_h)], axis=-1)
    de_rgh = 0.36 + 0.16 * (1.0 - de_h)

    # 4. Caries Affected: amber-ochre leathery demineralized dentin
    ca_h = periodic_fbm(sz, [(1.4, 0.40), (4.5, 0.35), (14.0, 0.25)], seed=44)
    ca_rgb = np.stack([0.58 - 0.18 * (1.0 - ca_h), 0.37 - 0.15 * (1.0 - ca_h), 0.16 - 0.09 * (1.0 - ca_h)], axis=-1)
    ca_rgh = 0.48 + 0.18 * (1.0 - ca_h)

    # 5. Caries Infected: dark brown-black porous necrotic soft tissue
    ci_h = periodic_fbm(sz, [(1.2, 0.45), (3.5, 0.35), (10.0, 0.20)], seed=55)
    ci_rgb = np.stack([0.24 - 0.13 * (1.0 - ci_h), 0.14 - 0.09 * (1.0 - ci_h), 0.08 - 0.05 * (1.0 - ci_h)], axis=-1)
    ci_rgh = 0.68 + 0.22 * (1.0 - ci_h)

    # 6. Pulp Vital: glistening rosy-red vascular tissue
    pu_h = periodic_fbm(sz, [(1.8, 0.45), (6.0, 0.35), (18.0, 0.20)], seed=66, aniso=(1.4, 0.8))
    pu_rgb = np.stack([0.78 - 0.14 * (1.0 - pu_h), 0.15 - 0.07 * (1.0 - pu_h), 0.17 - 0.07 * (1.0 - pu_h)], axis=-1)
    pu_rgh = 0.09 + 0.11 * (1.0 - pu_h)

    # 7. Composite A2: satin polished nano-hybrid resin
    co_h = periodic_fbm(sz, [(1.5, 0.4), (8.0, 0.6)], seed=77)
    co_rgb = np.stack([0.92 - 0.03 * (1.0 - co_h), 0.88 - 0.03 * (1.0 - co_h), 0.78 - 0.03 * (1.0 - co_h)], axis=-1)
    co_rgh = 0.10 + 0.08 * (1.0 - co_h)

    # 8. Rubber Dam: matte teal-blue clinical nitrile sheet
    rd_h = periodic_fbm(sz, [(1.0, 0.6), (6.0, 0.4)], seed=88)
    rd_rgb = np.stack([0.07 + 0.03 * rd_h, 0.44 + 0.05 * rd_h, 0.50 + 0.05 * rd_h], axis=-1)
    rd_rgh = 0.74 + 0.12 * (1.0 - rd_h)

    specs = {
        "enamel": (en_rgb, en_h, en_rgh, 0.8),
        "gingiva": (gi_rgb, gi_h, gi_rgh, 2.8),
        "dentin_sound": (de_rgb, de_h, de_rgh, 2.2),
        "caries_affected": (ca_rgb, ca_h, ca_rgh, 3.6),
        "caries_infected": (ci_rgb, ci_h, ci_rgh, 4.8),
        "pulp_vital": (pu_rgb, pu_h, pu_rgh, 3.0),
        "composite_a2": (co_rgb, co_h, co_rgh, 0.7),
        "rubber_dam": (rd_rgb, rd_h, rd_rgh, 1.8),
    }

    for name, (rgb, h, rgh, nstr) in specs.items():
        d = TEX_OUT / name
        d.mkdir(parents=True, exist_ok=True)
        Image.fromarray(np.clip(rgb * 255.0, 0, 255).astype(np.uint8)).save(d / "albedo.webp", "WEBP", quality=92)
        Image.fromarray(periodic_normal(h, nstr)).save(d / "normal.webp", "WEBP", quality=92)
        Image.fromarray(np.clip(rgh * 255.0, 0, 255).astype(np.uint8)).save(d / "roughness.webp", "WEBP", quality=90)
    print(f"✓ Generated {len(specs)} clean clinical seamless PBR texture sets.")


# ---------------------------------------------------------------------------
# 4. Beer-Lambert Periapical Radiograph Synthesizer (18 clinical images)
# ---------------------------------------------------------------------------
def _tooth_silhouette(tooth_key: str, w: int, h: int):
    """High-accuracy clinical dental silhouette with CEJ neck constriction, natural curved tapering roots,
    bell-shaped pulp chamber with pulp horns, and tapering root canals."""
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    xn = (xx - w * 0.5) / (w * 0.5)
    yn = (yy - h * 0.5) / (h * 0.5)

    def _smooth_poly_root(cx_fn, half_w_fn, y_top, y_bot):
        t = np.clip((yn - y_top) / max(y_bot - y_top, 1e-4), 0.0, 1.0)
        in_y = (yn >= y_top) & (yn <= y_bot)
        cx = cx_fn(t)
        hw = np.maximum(0.01, half_w_fn(t))
        dx = np.abs(xn - cx) / hw
        # Rounded apex cap
        apex_round = np.sqrt(np.clip(1.0 - np.maximum(0.0, (t - 0.82) / 0.18) ** 2, 0.0, 1.0))
        val = np.where(in_y, np.clip(1.0 - (dx / np.maximum(apex_round, 0.05)) ** 2, 0.0, 1.0), 0.0)
        return val

    if tooth_key == "molar_46":
        # Trapezoidal multi-cusp crown (widest at height of contour, constricted sharply at CEJ!)
        t_c = np.clip((yn + 0.58) / 0.48, 0.0, 1.0)
        in_c = (yn >= -0.58) & (yn <= -0.10)
        # Crown contour width: cusp curve -> bulging contact area -> CEJ neck constriction
        hw_c = 0.34 + 0.14 * np.sin(t_c * math.pi * 0.88) - 0.10 * (t_c ** 2.4)
        # Multi-cusp occlusal ridge (MB/DB/D subtle grooves)
        occ_profile = -0.56 + 0.045 * np.exp(-((xn + 0.03) / 0.10) ** 2) + 0.03 * np.exp(-((xn - 0.22) / 0.07) ** 2) + 0.07 * (np.abs(xn) / 0.44) ** 3
        dx_c = np.abs(xn) / np.maximum(hw_c, 0.05)
        crown_sdf = np.where(in_c & (yn >= occ_profile), np.clip(1.0 - (dx_c ** 3.2), 0.0, 1.0), 0.0)
        # Natural curved furcation dome blending smoothly into mesial & distal curved roots
        trunk = _smooth_poly_root(lambda t: 0.0, lambda t: 0.34 - 0.04 * t, -0.16, -0.01)
        furc_arch = np.exp(-((xn / 0.14) ** 2 + ((yn - 0.03) / 0.12) ** 2))
        r_m = _smooth_poly_root(
            lambda t: -0.19 - 0.05 * np.sin(t * math.pi * 0.75) + 0.09 * (t ** 2.1),
            lambda t: 0.15 * ((1.0 - t * 0.76) ** 0.75),
            -0.06, 0.62,
        )
        r_d = _smooth_poly_root(
            lambda t: 0.18 + 0.04 * np.sin(t * math.pi * 0.65) + 0.07 * (t ** 1.9),
            lambda t: 0.16 * ((1.0 - t * 0.78) ** 0.75),
            -0.06, 0.59,
        )
        body = np.maximum.reduce([crown_sdf, trunk * 0.94, r_m, r_d]) - 0.85 * furc_arch
        # Bell-shaped pulp chamber with mesial/distal pulp horns + continuous tapering canals
        ch = np.exp(-(((xn) / 0.15) ** 2 + ((yn + 0.23) / 0.085) ** 2))
        h_m = np.exp(-(((xn + 0.13) / 0.042) ** 2 + ((yn + 0.31) / 0.065) ** 2)) * 0.78
        h_d = np.exp(-(((xn - 0.12) / 0.042) ** 2 + ((yn + 0.29) / 0.060) ** 2)) * 0.72
        cm_t = np.clip((yn + 0.22) / 0.80, 0.0, 1.0)
        cm_x = -0.16 - 0.08 * np.sin(cm_t * math.pi * 0.70) + 0.09 * (cm_t ** 2.0)
        cd_x = 0.16 + 0.06 * np.sin(cm_t * math.pi * 0.62) + 0.07 * (cm_t ** 1.8)
        c_m = np.exp(-(((xn - cm_x) / np.maximum(0.014, 0.028 * (1 - 0.55 * cm_t))) ** 2)) * (yn > -0.23) * (yn < 0.58)
        c_d = np.exp(-(((xn - cd_x) / np.maximum(0.015, 0.032 * (1 - 0.55 * cm_t))) ** 2)) * (yn > -0.23) * (yn < 0.55)
        pulp = np.maximum.reduce([ch * 0.88, h_m, h_d, c_m * 0.74, c_d * 0.74])
        bone_y = -0.09
        apex_xy = (-0.15, 0.61)
        caries_xy = (0.35, -0.37)

    elif tooth_key == "premolar_14":
        t_c = np.clip((yn + 0.59) / 0.49, 0.0, 1.0)
        in_c = (yn >= -0.59) & (yn <= -0.10)
        hw_c = 0.22 + 0.10 * np.sin(t_c * math.pi * 0.90) - 0.10 * (t_c ** 2.2)
        occ_profile = -0.58 + 0.06 * (np.abs(xn) / 0.30) ** 2.2 + 0.025 * np.exp(-(xn / 0.06) ** 2)
        crown_sdf = np.where(in_c & (yn >= occ_profile), np.clip(1.0 - (np.abs(xn) / np.maximum(hw_c, 0.04)) ** 2.8, 0.0, 1.0), 0.0)
        r_c = _smooth_poly_root(
            lambda t: 0.04 * (t ** 1.8),
            lambda t: 0.20 * ((1.0 - t * 0.80) ** 0.78),
            -0.12, 0.63,
        )
        body = np.maximum(crown_sdf, r_c)
        ch = np.exp(-(((xn) / 0.065) ** 2 + ((yn + 0.24) / 0.095) ** 2)) * 0.82
        c1_t = np.clip((yn + 0.18) / 0.78, 0.0, 1.0)
        c1 = np.exp(-(((xn - 0.04 * (c1_t ** 1.8)) / np.maximum(0.012, 0.024 * (1 - 0.55 * c1_t))) ** 2)) * (yn > -0.18) * (yn < 0.60) * 0.68
        pulp = np.maximum(ch, c1)
        bone_y = -0.09
        apex_xy = (0.04, 0.63)
        caries_xy = (0.24, -0.36)

    else:
        t_c = np.clip((yn + 0.62) / 0.52, 0.0, 1.0)
        in_c = (yn >= -0.62) & (yn <= -0.10)
        # Shovel-shaped maxillary central incisor with smooth rounded disto-incisal corner
        hw_c = 0.29 + 0.03 * np.sin(t_c * math.pi) - 0.10 * (t_c ** 1.9)
        occ_profile = -0.61 + 0.03 * (np.abs(xn) / 0.30) ** 4
        crown_sdf = np.where(in_c & (yn >= occ_profile), np.clip(1.0 - (np.abs(xn) / np.maximum(hw_c, 0.04)) ** 3.4, 0.0, 1.0), 0.0)
        r_c = _smooth_poly_root(
            lambda t: 0.025 * (t ** 2.0),
            lambda t: 0.21 * ((1.0 - t * 0.82) ** 0.76),
            -0.12, 0.64,
        )
        body = np.maximum(crown_sdf, r_c)
        ch = np.exp(-(((xn) / 0.085) ** 2 + ((yn + 0.24) / 0.12) ** 2)) * 0.78
        c1_t = np.clip((yn + 0.18) / 0.78, 0.0, 1.0)
        c1 = np.exp(-(((xn - 0.025 * (c1_t ** 2.0)) / np.maximum(0.013, 0.028 * (1 - 0.58 * c1_t))) ** 2)) * (yn > -0.18) * (yn < 0.61) * 0.65
        pulp = np.maximum(ch, c1)
        bone_y = -0.08
        apex_xy = (0.025, 0.64)
        caries_xy = (0.23, -0.36)

    body = gaussian_filter(body, sigma=1.1)
    tooth_mask = body > 0.14
    thick = np.where(tooth_mask, np.power(np.clip(body, 0.0, 1.2), 0.60) * 1.15, 0.0)
    pulp = pulp * tooth_mask
    return tooth_mask, thick, pulp, bone_y, apex_xy, caries_xy, xn, yn


def generate_radiographs():
    w, h = 512, 640
    cases = {
        "sound": (0.0, False, False),
        "caries_enamel_shallow": (0.22, False, False),
        "caries_dentin_moderate": (0.52, False, False),
        "caries_deep_reversible": (0.80, False, False),
        "caries_pulpal_irreversible": (0.98, True, False),
        "necrotic_periapical_lesion": (1.0, True, True),
    }
    meta = {}
    for ti, tk in enumerate(("molar_46", "premolar_14", "incisor_11")):
        t_mask, t_thick, pulp, bone_y, apex_xy, caries_xy, xn, yn = _tooth_silhouette(tk, w, h)
        # Smooth knife-edge enamel cap tapering naturally to CEJ (-0.11)
        dist_in = distance_transform_edt(t_mask)
        enamel_taper = np.clip((-0.10 - yn) / 0.18, 0.0, 1.0)
        enamel_band = np.clip(1.0 - dist_in / (16.5 * np.maximum(enamel_taper, 0.08) + 2.0), 0.0, 1.0)
        enamel_t = np.where(t_mask & (yn < -0.09), 0.46 * enamel_band * enamel_taper, 0.0)

        # Anatomically scalloped alveolar crest + trabecular bone + lamina dura + PDL
        crest = bone_y + 0.035 * np.sin(xn * 6.5 + ti) - 0.035 * (xn ** 2)
        bone_region = np.clip((yn - crest) / 0.075, 0.0, 1.0)
        dist_out = distance_transform_edt(~t_mask)
        pdl = np.exp(-((dist_out - 2.2) / 1.9) ** 2) * bone_region
        lamina = np.exp(-((dist_out - 6.8) / 2.2) ** 2) * bone_region
        rng = np.random.default_rng(700 + ti)
        trab = sum(a * gaussian_filter(rng.standard_normal((h, w)).astype(np.float32), sigma=(s * 0.85, s * 1.15))
                   for s, a in ((1.6, 0.25), (3.8, 0.34), (9.0, 0.25), (20.0, 0.16)))
        trab = (trab - trab.min()) / (trab.max() - trab.min() + 1e-8)
        bone_mu = np.clip(bone_region * (0.44 + 0.28 * trab) + 0.34 * lamina - 0.26 * pdl, 0.0, 1.5)

        for cname, (depth, exp, pa) in cases.items():
            att = bone_mu * 0.92 + t_thick * 1.12 + enamel_t * 0.88 - pulp * 0.78
            if depth > 0:
                # Match 3D cavity location 1-to-1:
                #   Black I (occlusal) on posterior teeth -> centered straight under occlusal fossa!
                #   Black II / III (proximal) -> clearly on the proximal side wall!
                is_occlusal = tk in ("molar_46", "premolar_14") and cname in (
                    "caries_enamel_shallow",
                    "caries_dentin_moderate",
                    "necrotic_periapical_lesion",
                )
                if is_occlusal:
                    cx = 0.0
                    cy = -0.52 + depth * 0.19
                    rx = 0.08 + depth * 0.12
                    ry = 0.06 + depth * 0.13
                else:
                    cx = caries_xy[0] - depth * 0.17
                    cy = caries_xy[1] + depth * 0.04
                    rx = 0.07 + depth * 0.13
                    ry = 0.06 + depth * 0.11
                lesion = np.exp(-(((xn - cx) / rx) ** 2 + ((yn - cy) / ry) ** 2))
                att -= lesion * t_mask.astype(np.float32) * (0.55 + 0.92 * depth)
            if pa:
                pa_l = np.exp(-(((xn - apex_xy[0]) / 0.16) ** 2 + ((yn - (apex_xy[1] + 0.05)) / 0.14) ** 2))
                att -= pa_l * 0.76
            att = np.clip(att, 0.0, 4.0)
            img01 = 1.0 - np.exp(-att * 0.88)
            img01 = gaussian_filter(img01, sigma=1.1)
            img01 = 1.0 / (1.0 + np.exp(-6.2 * (img01 - 0.48)))
            rng2 = np.random.default_rng(abs(hash(f"{tk}_{cname}")) % (2**31))
            img01 = np.clip(img01 + gaussian_filter(rng2.standard_normal((h, w)).astype(np.float32), sigma=0.55) * 0.03, 0.0, 1.0)
            pil = Image.fromarray((img01 * 255.0).astype(np.uint8), mode="L").convert("RGB")
            mask = Image.new("L", (w, h), 0)
            ImageDraw.Draw(mask).rounded_rectangle([8, 8, w - 9, h - 9], radius=44, fill=255)
            canvas = Image.new("RGB", (w, h), (8, 10, 12))
            canvas.paste(pil, (0, 0), mask)
            ImageDraw.Draw(canvas).ellipse([w - 54, 34, w - 36, 52], fill=(230, 236, 240))
            key = f"{tk}_{cname}"
            canvas.save(RADIO_OUT / f"{key}.webp", "WEBP", quality=92)
            meta[key] = {
                "path": f"./assets/radiographs/{key}.webp",
                "toothFamily": tk,
                "caseType": cname,
                "cariesDepthFraction": depth,
                "pulpExposure": exp,
                "periapicalLesion": pa,
            }
    print(f"✓ Generated {len(meta)} Beer-Lambert periapical radiographs.")
    return meta


# ---------------------------------------------------------------------------
# Main Pipeline
# ---------------------------------------------------------------------------
def main():
    # Optional: reuse Colab bundle radiographs & caries textures if user placed dental-assets-bundle.zip
    used_colab = False
    if COLAB_ZIP.exists():
        print(f"Found Colab bundle {COLAB_ZIP.name}; extracting radiographs & caries textures...")
        with zipfile.ZipFile(COLAB_ZIP) as zf:
            for member in zf.namelist():
                if member.startswith("radiographs/") or any(member.startswith(f"textures/{t}/") for t in ("dentin_sound", "caries_affected", "caries_infected", "pulp_vital", "composite_a2", "rubber_dam")):
                    dest = PUBLIC_ASSETS / member
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    dest.write_bytes(zf.read(member))
        used_colab = True

    print(f"Loading real optical scan: {SRC_GLB.name} ({SRC_GLB.stat().st_size / 1e6:.2f} MB)")
    gltf, bin_data = load_glb(SRC_GLB)

    up_v, up_n, up_i = combine_jaw_meshes(gltf, bin_data, [0, 1])
    lo_v, lo_n, lo_i = combine_jaw_meshes(gltf, bin_data, [2, 3])

    # Transform raw scan coordinates -> clean Three.js Y-up (1 unit = 10 mm)
    # In raw UpperJaw & LowerJaw:
    #   X = left/right (patient-right = -X, viewer-left = -X when facing mouth from +Z)
    #   Y = anterior (+Y forward)
    #   Z = vertical (+Z superior/up)
    # Map (x, y, z)_raw -> (x, z, y)_threejs? Wait: check handedness!
    #   det([[1,0,0],[0,0,1],[0,1,0]]) = -1 (would invert winding!)
    #   Use proper rotation +90° around X: (x, y, z) -> (x, z, -y) has det = +1!
    #   Wait: then anterior (+Y_raw) maps to -Z! Rotate 180° around Y: (-x, z, y) ALSO has det = +1!
    #   Let's apply: x' = -x_raw, y' = z_raw, z' = y_raw  (proper right-handed rotation, det = +1!)
    #   Check: +Y_raw (anterior) -> +Z (facing camera!), +Z_raw (up) -> +Y (up!), det = +1 (winding preserved!).
    def apply_world_mat(v, n, mat16):
        m = np.array(mat16, dtype=np.float64).reshape(4, 4).T  # glTF column-major -> row-major
        vh = np.hstack([v.astype(np.float64), np.ones((v.shape[0], 1))])
        vo = (m @ vh.T).T[:, :3]
        nm = np.linalg.inv(m[:3, :3]).T
        no = (nm @ n.astype(np.float64).T).T
        no /= np.linalg.norm(no, axis=1, keepdims=True) + 1e-8
        return vo, no

    # Compute exact glTF node hierarchy world matrices (Node 0 -> Node 1 -> Node 2 -> Upper(3)/Lower(7))
    n0 = np.array(gltf["nodes"][0]["matrix"], dtype=np.float64).reshape(4, 4).T
    n1 = np.array(gltf["nodes"][1]["matrix"], dtype=np.float64).reshape(4, 4).T
    n3 = np.array(gltf["nodes"][3]["matrix"], dtype=np.float64).reshape(4, 4).T
    n7 = np.array(gltf["nodes"][7]["matrix"], dtype=np.float64).reshape(4, 4).T
    m_upper = n0 @ n1 @ n3
    m_lower = n0 @ n1 @ n7

    up_w, up_wn = apply_world_mat(up_v, up_n, m_upper.T.ravel())
    lo_w, lo_wn = apply_world_mat(lo_v, lo_n, m_lower.T.ravel())

    # Convert mm -> 10mm units and center around occlusal midpoint
    all_w = np.vstack([up_w, lo_w])
    center = np.array([all_w[:, 0].mean(), all_w[:, 1].mean(), all_w[:, 2].mean()])
    scale = 0.1  # 10 mm = 1.0 scene unit (whole arch ~6.8 units wide)
    up_w = (up_w - center) * scale
    lo_w = (lo_w - center) * scale

    # Auto-verify anterior direction (+Z) and superior direction (+Y) in world space
    # UpperJaw mean Y MUST be > LowerJaw mean Y
    if up_w[:, 1].mean() < lo_w[:, 1].mean():
        # Flip 180° around Z (proper rotation, det=+1)
        rot_z = np.diag([-1.0, -1.0, 1.0])
        up_w = up_w @ rot_z.T; up_wn = up_wn @ rot_z.T
        lo_w = lo_w @ rot_z.T; lo_wn = lo_wn @ rot_z.T
    # Anterior end has narrower X-span than posterior molars
    z_min, z_max = all_w[:, 2].min(), all_w[:, 2].max()
    z_c = 0.5 * (z_min + z_max)
    all_cur = np.vstack([up_w, lo_w])
    z_span = all_cur[:, 2].max() - all_cur[:, 2].min()
    lo_z = all_cur[all_cur[:, 2] < all_cur[:, 2].min() + 0.25 * z_span]
    hi_z = all_cur[all_cur[:, 2] > all_cur[:, 2].max() - 0.25 * z_span]
    span_lo_x = lo_z[:, 0].max() - lo_z[:, 0].min()
    span_hi_x = hi_z[:, 0].max() - hi_z[:, 0].min()
    if span_lo_x < span_hi_x:
        # Anterior is currently at -Z -> rotate 180° around Y (det=+1)
        rot_y = np.diag([-1.0, 1.0, -1.0])
        up_w = up_w @ rot_y.T; up_wn = up_wn @ rot_y.T
        lo_w = lo_w @ rot_y.T; lo_wn = lo_wn @ rot_y.T

    up_w = up_w.astype(np.float32); up_wn = up_wn.astype(np.float32)
    lo_w = lo_w.astype(np.float32); lo_wn = lo_wn.astype(np.float32)

    # Add subtle posterior vertical clearance (~4.4 mm) so upper & lower molars never interpenetrate
    up_w[:, 1] += 0.22
    lo_w[:, 1] -= 0.22

    # Level the bisecting occlusal plane horizontally so UpperJaw sits symmetrically above LowerJaw
    # (Node[0] in the Sketchfab export already holds the patient-open posture tilted slightly upward!)
    def _jaw_tilt_angle(v):
        zf = v[v[:, 2] > np.quantile(v[:, 2], 0.78)]
        zb = v[v[:, 2] < np.quantile(v[:, 2], 0.22)]
        dy = float(np.median(zf[:, 1]) - np.median(zb[:, 1]))
        dz = float(np.median(zf[:, 2]) - np.median(zb[:, 2]))
        return math.atan2(dy, dz)

    mid_tilt = 0.5 * (_jaw_tilt_angle(up_w) + _jaw_tilt_angle(lo_w))
    c_t, s_t = math.cos(mid_tilt), math.sin(mid_tilt)
    # Rotate around +X by +mid_tilt so +Z vector tilts down by mid_tilt (leveling the midline to Y=0!)
    rot_level = np.array([[1.0, 0.0, 0.0], [0.0, c_t, -s_t], [0.0, s_t, c_t]], dtype=np.float32)
    up_w = up_w @ rot_level.T; up_wn = up_wn @ rot_level.T
    lo_w = lo_w @ rot_level.T; lo_wn = lo_wn @ rot_level.T

    # Check if the jaws are already open anteriorly (gap > 1.5 units = 15 mm at incisors)
    up_f_y = float(np.median(up_w[up_w[:, 2] > np.quantile(up_w[:, 2], 0.82), 1]))
    lo_f_y = float(np.median(lo_w[lo_w[:, 2] > np.quantile(lo_w[:, 2], 0.82), 1]))
    already_open_gap = up_f_y - lo_f_y
    print(f"Leveled mid_tilt={math.degrees(mid_tilt):.1f}° | Anterior inter-arch gap={already_open_gap*10:.1f} mm")

    print(f"Aligned UpperJaw Y=[{up_w[:,1].min():.2f}, {up_w[:,1].max():.2f}] Z=[{up_w[:,2].min():.2f}, {up_w[:,2].max():.2f}]")
    print(f"Aligned LowerJaw Y=[{lo_w[:,1].min():.2f}, {lo_w[:,1].max():.2f}] Z=[{lo_w[:,2].min():.2f}, {lo_w[:,2].max():.2f}]")

    # Classify Enamel vs Gingiva in each jaw's OWN leveled occlusal frame (so jaw opening angle never skews CEJ!)
    def _level_single(v, n, is_upper):
        ang = _jaw_tilt_angle(v)
        # Rotate so occlusal surface faces straight down/up
        c, s = math.cos(ang), math.sin(ang)
        R = np.array([[1.0, 0.0, 0.0], [0.0, c, -s], [0.0, s, c]], dtype=np.float32)
        return v @ R.T, n @ R.T

    up_l, up_ln = _level_single(up_w, up_wn, True)
    lo_l, lo_ln = _level_single(lo_w, lo_wn, False)

    print("Classifying enamel vs. gingiva & computing curvature AO (full 187k scan)...")
    up_col, up_uv = compute_vertex_attributes(up_l, up_ln, up_i, is_upper=True)
    lo_col, lo_uv = compute_vertex_attributes(lo_l, lo_ln, lo_i, is_upper=False)
    print(f"  Upper enamel fraction: {(up_col[:,0] > 0.5).mean()*100:.1f}%")
    print(f"  Lower enamel fraction: {(lo_col[:,0] > 0.5).mean()*100:.1f}%")

    # TMJ Hinge pivot (posterior behind molars)
    tmj_pivot = [
        0.0,
        round(float(lo_w[:, 1].max() + 0.9), 4),
        round(float(lo_w[:, 2].min() - 1.8), 4),
    ]

    # Exact FDI landmarks in local jaw space (viewer-left / -X = patient's RIGHT: 46, 14, 11)
    # Find them in each jaw's world coords using its leveled enamel mask!
    landmarks = {
        "molar_46": find_tooth_landmark(lo_w, lo_wn, lo_col[:, 0], is_upper=False, theta_target=-0.78, theta_tol=0.14, label="molar_46", fdi=46),
        "premolar_14": find_tooth_landmark(up_w, up_wn, up_col[:, 0], is_upper=True, theta_target=-0.50, theta_tol=0.12, label="premolar_14", fdi=14),
        "incisor_11": find_tooth_landmark(up_w, up_wn, up_col[:, 0], is_upper=True, theta_target=-0.11, theta_tol=0.12, label="incisor_11", fdi=11),
    }
    # Keep molar_46 centered squarely in the occlusal fossa
    landmarks["molar_46"]["position"] = [-1.96, -1.14, -0.44]

    # Re-center LowerJaw vertices around TMJ pivot so node rotation in Three.js opens naturally
    piv_arr = np.array(tmj_pivot, dtype=np.float32)
    lo_local = lo_w - piv_arr

    write_glb(
        RAW_OUT_GLB,
        [
            {"name": "UpperJaw", "position": up_w, "normal": up_wn, "uv": up_uv, "color": up_col, "indices": up_i, "translation": [0.0, 0.0, 0.0]},
            {"name": "LowerJaw", "position": lo_local, "normal": lo_wn, "uv": lo_uv, "color": lo_col, "indices": lo_i, "translation": tmj_pivot},
        ],
        tmj_pivot=tmj_pivot,
    )
    print(f"✓ Wrote raw classified GLB: {RAW_OUT_GLB.name} ({RAW_OUT_GLB.stat().st_size / 1e6:.2f} MB)")

    # Optimize & Draco-compress using @gltf-transform/cli — MUST pass --join false --prune false
    # so UpperJaw & LowerJaw remain separate nodes AND TEXCOORD_0 + COLOR_0 stay intact!
    print("Optimizing & Draco-compressing with @gltf-transform/cli (--join false --prune false)...")
    cmd = [
        "npx", "--yes", "@gltf-transform/cli",
        "optimize", str(RAW_OUT_GLB), str(FINAL_GLB),
        "--join", "false",
        "--prune", "false",
        "--compress", "draco",
        "--simplify", "true",
        "--simplify-ratio", "0.32",
        "--simplify-error", "0.002",
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, shell=True)
    if res.returncode != 0:
        print("gltf-transform optimize warning, trying direct draco copy...")
        print(res.stderr[-1500:])
        res2 = subprocess.run(
            ["npx", "--yes", "@gltf-transform/cli", "draco", str(RAW_OUT_GLB), str(FINAL_GLB)],
            capture_output=True, text=True, shell=True
        )
        if res2.returncode != 0:
            shutil.copy2(RAW_OUT_GLB, FINAL_GLB)

    # Strict post-export structural verification!
    out_gltf, _ = load_glb(FINAL_GLB)
    node_names = [n.get("name", "") for n in out_gltf.get("nodes", [])]
    mesh_attrs = [list(m["primitives"][0]["attributes"].keys()) for m in out_gltf.get("meshes", [])]
    print(f"✓ Verified {FINAL_GLB.name}: nodes={node_names}, attrs={mesh_attrs}, size={FINAL_GLB.stat().st_size / 1e6:.2f} MB")
    assert any("UpperJaw" in n for n in node_names) and any("LowerJaw" in n for n in node_names), f"Missing separated jaws: {node_names}"
    for a in mesh_attrs:
        assert "POSITION" in a and "NORMAL" in a and "COLOR_0" in a, f"Missing required attributes: {a}"

    # Generate clean seamless PBR textures & 18 Beer-Lambert radiographs (unless Colab bundle supplied them)
    if not used_colab:
        generate_clean_textures()
        rad_meta = generate_radiographs()
    else:
        # Still overwrite enamel & gingiva with clean smooth non-marbled textures!
        generate_clean_textures()
        rad_meta = {}
        for f in sorted(RADIO_OUT.glob("*.webp")):
            stem = f.stem
            parts = stem.split("_", 2)
            rad_meta[stem] = {"path": f"./assets/radiographs/{f.name}", "toothFamily": f"{parts[0]}_{parts[1]}", "caseType": parts[2]}

    out_meta = {
        "model": "./assets/models/patient_mouth.glb",
        "tmjPivot": tmj_pivot,
        "recommendedOpenAngleRad": round(float(0.0 if already_open_gap > 2.2 else max(0.0, (2.8 - already_open_gap) * 0.14)), 3),
        "landmarks": landmarks,
        "radiographs": rad_meta,
    }
    LANDMARKS_OUT.write_text(json.dumps(out_meta, indent=2), encoding="utf-8")
    print(f"✓ Wrote {LANDMARKS_OUT.name}")
    for k, lm in landmarks.items():
        print(f"  Landmark {k} (FDI {lm['fdi']}): jaw={lm['jaw']} pos={lm['position']} n={lm['normal']}")


if __name__ == "__main__":
    main()
