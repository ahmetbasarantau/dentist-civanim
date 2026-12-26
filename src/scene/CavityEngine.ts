import * as THREE from "three";
import { DentalCase, ToolId } from "../types";

export interface CavityTickResult {
  hit: boolean;
  resistance: number; // 0..1 (for turbine pitch drop)
  inCaries: boolean;
  inSound: boolean;
  nearPulp: boolean;
  pulpJustExposed: boolean;
  painTriggered: boolean;
  highSpotJustCleared: boolean;
  canalJustFound: string | null;
  apexRatio: number | null; // 0 at apex, 1 far
  particlePos: THREE.Vector3 | null;
  particleColor: number;
}

/**
 * Real 3D Conformal Sculptable Cavity Engine.
 * Projects a high-density 64x64 vertex patch directly onto the real optical scan crown surface.
 * Drilling physically displaces vertices inward along a single unified crown drillNormal
 * (eliminating folded/spiky triangles) and recomputes normals every frame in real time,
 * while a dynamic 5-layer PBR texture blends:
 *   Wet Enamel -> Dark Infected Caries (magenta with Dye) -> Amber Affected Dentin
 *   -> Creamy Sound Dentin -> Pulpal Pink Blush / Bleeding Exposure -> Composite A2 Refill.
 */
export class CavityEngine {
  public readonly group = new THREE.Group();
  public mesh: THREE.Mesh;

  private readonly gridN = 64;
  private readonly texSz = 256;
  private patchRadius = 0.38; // tuned per tooth family so patch stays strictly inside one crown
  private readonly maxDepth = 0.34; // physical 3D cavity depth

  private basePositions: Float32Array;
  private drillNormal = new THREE.Vector3(0, 1, 0);
  private depth: Float32Array; // 0..1 physical depth carved
  private depthScratch: Float32Array; // reusable buffer for 1-pass Laplacian relaxation
  private origCarieDepth: Float32Array; // target caries depth profile (0..1)
  private cariesLeft: Float32Array; // remaining infected caries (0..1)
  private affectedLeft: Float32Array; // remaining affected dentin (0..1)
  private compFill: Float32Array; // 0..1 composite resin fill
  private etchAmt: Float32Array;
  private bondAmt: Float32Array;
  private cureAmt: Float32Array;
  private highSpot: Float32Array;

  private lastStrokeUV: { u: number; v: number } | null = null;

  private albedoCanvas: HTMLCanvasElement;
  private albedoCtx: CanvasRenderingContext2D;
  private albedoTex: THREE.CanvasTexture;
  private roughCanvas: HTMLCanvasElement;
  private roughCtx: CanvasRenderingContext2D;
  private roughTex: THREE.CanvasTexture;

  private activeCase: DentalCase | null = null;
  private dyeApplied = false;
  private pulpExposed = false;
  private mtaCapped = false;
  private endoUsed = false;
  private endoIrrigated = false;
  private endoObturated = false;
  private occlusionChecked = false;
  private highSpotClearedNotified = false;
  private canalOrifices: Array<{ name: string; u: number; v: number; found: boolean; marker: THREE.Mesh }> = [];
  private apexDepth = 0; // 0..1
  private bestApexAcc = 0;
  private texDirty = true;
  private geomDirty = true;
  private lastPainAt = 0;
  private initCarieSum = 1;
  private initAffectedSum = 1;
  private initHighSpotSum = 1;
  private soundRemovedAccum = 0;
  private unnecessaryAccum = 0;
  private hostJaw: THREE.Mesh | null = null;
  private hostOriginalPos: Float32Array | null = null;
  private seatVerts: Array<{ idx: number; u: number; v: number; ox: number; oy: number; oz: number }> = [];
  private lastTexTick = 0;

  constructor() {
    const N = this.gridN;
    const total = N * N;
    this.basePositions = new Float32Array(total * 3);
    this.depth = new Float32Array(total);
    this.depthScratch = new Float32Array(total);
    this.origCarieDepth = new Float32Array(total);
    this.cariesLeft = new Float32Array(total);
    this.affectedLeft = new Float32Array(total);
    this.compFill = new Float32Array(total);
    this.etchAmt = new Float32Array(total);
    this.bondAmt = new Float32Array(total);
    this.cureAmt = new Float32Array(total);
    this.highSpot = new Float32Array(total);

    const geom = new THREE.PlaneGeometry(1, 1, N - 1, N - 1);

    this.albedoCanvas = document.createElement("canvas");
    this.albedoCanvas.width = this.texSz;
    this.albedoCanvas.height = this.texSz;
    this.albedoCtx = this.albedoCanvas.getContext("2d")!;
    this.albedoTex = new THREE.CanvasTexture(this.albedoCanvas);
    this.albedoTex.colorSpace = THREE.SRGBColorSpace;

    this.roughCanvas = document.createElement("canvas");
    this.roughCanvas.width = this.texSz;
    this.roughCanvas.height = this.texSz;
    this.roughCtx = this.roughCanvas.getContext("2d")!;
    this.roughTex = new THREE.CanvasTexture(this.roughCanvas);

    const mat = new THREE.MeshPhysicalMaterial({
      map: this.albedoTex,
      roughnessMap: this.roughTex,
      roughness: 1.0,
      metalness: 0.0,
      clearcoat: 0.65,
      clearcoatRoughness: 0.08,
      transparent: true,
      alphaTest: 0.06,
      depthWrite: true,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });

    this.mesh = new THREE.Mesh(geom, mat);
    this.mesh.name = "cavity_patch";
    this.mesh.renderOrder = 2;
    this.group.add(this.mesh);
  }

  public getDrillNormal(): THREE.Vector3 {
    return this.drillNormal.clone();
  }

  public resetStroke(): void {
    this.lastStrokeUV = null;
  }

  public restoreHostJaw(): void {
    if (this.hostJaw && this.hostOriginalPos) {
      const prevAttr = this.hostJaw.geometry.attributes.position as THREE.BufferAttribute;
      (prevAttr.array as Float32Array).set(this.hostOriginalPos);
      prevAttr.needsUpdate = true;
    }
    this.hostJaw = null;
    this.hostOriginalPos = null;
    this.seatVerts = [];
  }

  /**
   * Project the 64x64 patch tightly onto the real optical scan jaw mesh around the active landmark.
   */
  public configureForCase(
    c: DentalCase,
    targetJaw: THREE.Mesh,
    centerLocal: THREE.Vector3,
    normalLocal: THREE.Vector3,
    tangentLocal: THREE.Vector3,
    bitangentLocal: THREE.Vector3,
    patchRadiusOverride?: number
  ): void {
    this.activeCase = c;
    this.patchRadius =
      patchRadiusOverride ??
      (c.fdi % 10 >= 6 ? 0.36 : c.fdi % 10 >= 4 ? 0.30 : 0.27);
    this.dyeApplied = false;
    this.pulpExposed = false;
    this.mtaCapped = false;
    this.endoUsed = false;
    this.endoIrrigated = false;
    this.endoObturated = false;
    this.occlusionChecked = false;
    this.highSpotClearedNotified = false;
    this.apexDepth = 0;
    this.bestApexAcc = 0;
    this.soundRemovedAccum = 0;
    this.unnecessaryAccum = 0;
    this.drillNormal.copy(normalLocal).normalize();
    this.resetStroke();

    // Clear old canal markers
    for (const o of this.canalOrifices) {
      this.group.remove(o.marker);
      o.marker.geometry.dispose();
    }
    this.canalOrifices = [];

    const N = this.gridN;
    const total = N * N;
    this.depth.fill(0);
    this.origCarieDepth.fill(0);
    this.cariesLeft.fill(0);
    this.affectedLeft.fill(0);
    this.compFill.fill(0);
    this.etchAmt.fill(0);
    this.bondAmt.fill(0);
    this.cureAmt.fill(0);
    this.highSpot.fill(0);

    // Restore previous host jaw vertices before configuring a new tooth/case
    // (original GLB normals are preserved untouched, eliminating dark steep-normal rim cliffs)
    this.restoreHostJaw();
    this.hostJaw = targetJaw;
    const jawPosAttr = targetJaw.geometry.attributes.position as THREE.BufferAttribute;
    this.hostOriginalPos = new Float32Array(jawPosAttr.array as Float32Array);

    // Raycast each grid vertex onto ORIGINAL (un-recessed) targetJaw positions
    targetJaw.updateMatrixWorld(true);
    const invJaw = targetJaw.matrixWorld.clone().invert();
    const raycaster = new THREE.Raycaster();
    raycaster.near = 0.01;
    raycaster.far = 2.0;
    const nWorld = this.drillNormal.clone().transformDirection(targetJaw.matrixWorld).normalize();
    const tWorld = tangentLocal.clone().transformDirection(targetJaw.matrixWorld).normalize();
    const bWorld = bitangentLocal.clone().transformDirection(targetJaw.matrixWorld).normalize();
    const cWorld = centerLocal.clone().applyMatrix4(targetJaw.matrixWorld);

    const origin = new THREE.Vector3();
    const dir = nWorld.clone().negate();

    const posAttr = this.mesh.geometry.attributes.position as THREE.BufferAttribute;

    for (let iy = 0; iy < N; iy++) {
      const v = iy / (N - 1);
      const ly = (0.5 - v) * 2.0 * this.patchRadius;
      for (let ix = 0; ix < N; ix++) {
        const u = ix / (N - 1);
        const lx = (u - 0.5) * 2.0 * this.patchRadius;
        const idx = iy * N + ix;

        origin.copy(cWorld).addScaledVector(tWorld, lx).addScaledVector(bWorld, ly).addScaledVector(nWorld, 0.55);
        raycaster.set(origin, dir);
        const hits = raycaster.intersectObject(targetJaw, false);

        let localPt: THREE.Vector3;
        if (hits.length > 0) {
          localPt = hits[0].point.clone().applyMatrix4(invJaw);
        } else {
          localPt = centerLocal.clone().addScaledVector(tangentLocal, lx).addScaledVector(bitangentLocal, ly);
        }

        // Lift minimally along the unified crown normal so uncarved patch hugs real tooth cleanly
        localPt.addScaledVector(this.drillNormal, 0.018);

        this.basePositions[idx * 3] = localPt.x;
        this.basePositions[idx * 3 + 1] = localPt.y;
        this.basePositions[idx * 3 + 2] = localPt.z;

        // Build organic caries lesion matching the EXACT radiograph location:
        //   occlusal -> central fossa; mesial/distal -> side proximal wall; cervical -> gingival margin!
        if (c.cariesDepthFraction > 0.05 && c.cariesLocation !== "none") {
          let rx = 0.30;
          let ry = 0.28;
          let offX = 0.0;
          let offY = 0.0;
          if (c.cariesLocation === "mesial") {
            rx = 0.24;
            ry = 0.32;
            offX = -0.22;
          } else if (c.cariesLocation === "distal") {
            rx = 0.24;
            ry = 0.32;
            offX = 0.22;
          } else if (c.cariesLocation === "cervical") {
            rx = 0.34;
            ry = 0.19;
            offY = 0.22;
          }
          const wob = 0.055 * Math.sin(u * 19.0 + v * 7.0) + 0.04 * Math.cos(v * 23.0 - u * 11.0);
          const dx = (u - 0.5 - offX) / rx;
          const dy = (v - 0.5 - offY) / ry;
          const d = Math.sqrt(dx * dx + dy * dy) + wob;
          if (d < 1.0) {
            const prof = Math.pow(1.0 - d * d, 0.65);
            const targetD = Math.min(0.95, prof * c.cariesDepthFraction);
            this.origCarieDepth[idx] = targetD;
            this.cariesLeft[idx] = Math.min(1.0, prof * (0.72 + 0.35 * c.cariesDepthFraction));
            this.affectedLeft[idx] = Math.min(1.0, prof * 0.95);
            // Pre-carve a natural slight surface cavitation into dark caries!
            this.depth[idx] = Math.min(0.42, targetD * 0.36);
          }
        }
      }
    }

    // 2 passes of gentle 4-neighbor Laplacian relaxation on interior basePositions
    // to eliminate single-triangle scan jaggies while hugging the real crown contour
    const smoothTmp = new Float32Array(this.basePositions.length);
    for (let pass = 0; pass < 2; pass++) {
      smoothTmp.set(this.basePositions);
      for (let iy = 1; iy < N - 1; iy++) {
        for (let ix = 1; ix < N - 1; ix++) {
          const i3 = (iy * N + ix) * 3;
          const l3 = (iy * N + (ix - 1)) * 3;
          const r3 = (iy * N + (ix + 1)) * 3;
          const u3 = ((iy - 1) * N + ix) * 3;
          const d3 = ((iy + 1) * N + ix) * 3;
          for (let k = 0; k < 3; k++) {
            const avg = (smoothTmp[l3 + k] + smoothTmp[r3 + k] + smoothTmp[u3 + k] + smoothTmp[d3 + k]) * 0.25;
            this.basePositions[i3 + k] = smoothTmp[i3 + k] * 0.55 + avg * 0.45;
          }
        }
      }
    }

    for (let i = 0; i < total; i++) {
      posAttr.setXYZ(i, this.basePositions[i * 3], this.basePositions[i * 3 + 1], this.basePositions[i * 3 + 2]);
    }

    // Record candidate hostJaw vertices beneath this patch for DYNAMIC per-cell recessing.
    // Uncarved outer cusps stay 100% untouched (ZERO sunken rim, ZERO overlapping "2 teeth" look!),
    // while carved lesion cells sink smoothly out of the way (ZERO white breakthrough!).
    this.seatVerts = [];
    if (c.cariesDepthFraction > 0.05) {
      const seatR = this.patchRadius * 0.96;
      const vTmp = new THREE.Vector3();
      for (let i = 0; i < jawPosAttr.count; i++) {
        const ox = jawPosAttr.getX(i);
        const oy = jawPosAttr.getY(i);
        const oz = jawPosAttr.getZ(i);
        vTmp.set(ox, oy, oz).sub(centerLocal);
        const alongN = vTmp.dot(this.drillNormal);
        if (Math.abs(alongN) > 0.45) continue;
        const projT = vTmp.dot(tangentLocal);
        const projB = vTmp.dot(bitangentLocal);
        if (Math.hypot(projT, projB) >= seatR) continue;
        const u = 0.5 + projT / (2.0 * this.patchRadius);
        const v = 0.5 - projB / (2.0 * this.patchRadius);
        if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
          this.seatVerts.push({ idx: i, u, v, ox, oy, oz });
        }
      }
    }

    // Create central high-spot zone on top of composite for articulating paper + aerator check
    let hsSum = 0;
    for (let i = 0; i < total; i++) {
      const ix = i % N;
      const iy = Math.floor(i / N);
      const u = ix / (N - 1);
      const v = iy / (N - 1);
      const hs = Math.exp(-((u - 0.48) ** 2 + (v - 0.50) ** 2) / 0.0085);
      this.highSpot[i] = hs > 0.30 ? 1 : 0;
      hsSum += this.highSpot[i];
    }
    this.initHighSpotSum = Math.max(1, hsSum);

    // Compute initial sums for % remaining metrics
    let cs = 0;
    let as = 0;
    for (let i = 0; i < total; i++) {
      cs += this.cariesLeft[i];
      as += this.affectedLeft[i];
    }
    this.initCarieSum = Math.max(1, cs);
    this.initAffectedSum = Math.max(1, as);

    // Build endo canal orifice markers for ALL carious cases so player chooses freely (no spoilers!)
    if (c.cariesDepthFraction > 0.05) {
      const layoutsByCount: Record<number, Array<[number, number]>> = {
        3: [
          [0.37, 0.40],
          [0.37, 0.60],
          [0.63, 0.50],
        ],
        2: [
          [0.50, 0.38],
          [0.50, 0.62],
        ],
        1: [[0.50, 0.50]],
      };
      const pts = layoutsByCount[c.canalNames.length] ?? [[0.5, 0.5]];
      c.canalNames.forEach((name, idx) => {
        const [u, v] = pts[idx] ?? [0.5, 0.5];
        const m = new THREE.Mesh(
          new THREE.SphereGeometry(0.030, 12, 10),
          new THREE.MeshStandardMaterial({
            color: 0x3b0c0f,
            emissive: 0x000000,
            roughness: 0.22,
          })
        );
        m.visible = false;
        this.group.add(m);
        this.canalOrifices.push({ name, u, v, found: false, marker: m });
      });
    }

    this.geomDirty = true;
    this.texDirty = true;
    this.syncHostSeat();
    this.syncToGPU(true);
  }

  private syncHostSeat(): void {
    if (!this.hostJaw || this.seatVerts.length === 0) return;
    const jawPosAttr = this.hostJaw.geometry.attributes.position as THREE.BufferAttribute;
    const nx = this.drillNormal.x;
    const ny = this.drillNormal.y;
    const nz = this.drillNormal.z;
    const eps = 0.03;
    let moved = false;

    const effAt = (u: number, v: number): number => {
      const d = this.bilerp(this.depth, u, v);
      const c = this.bilerp(this.compFill, u, v);
      return Math.max(0, d * (1.0 - c * 0.92));
    };

    for (let k = 0; k < this.seatVerts.length; k++) {
      const sv = this.seatVerts[k];
      const localDepth = this.bilerp(this.depth, sv.u, sv.v);
      const localComp = this.bilerp(this.compFill, sv.u, sv.v);
      const maxEffD = Math.max(
        effAt(sv.u, sv.v),
        effAt(sv.u - eps, sv.v),
        effAt(sv.u + eps, sv.v),
        effAt(sv.u, sv.v - eps),
        effAt(sv.u, sv.v + eps)
      );
      const localAct = Math.max(
        localDepth,
        this.bilerp(this.cariesLeft, sv.u, sv.v) * 1.1,
        this.bilerp(this.affectedLeft, sv.u, sv.v) * 0.9,
        localComp
      );
      let tx = sv.ox;
      let ty = sv.oy;
      let tz = sv.oz;
      if (maxEffD > 0.03 && localAct > 0.18) {
        const wDepth = this.smoothstep(0.03, 0.12, maxEffD);
        const wMask = this.smoothstep(0.18, 0.38, localAct);
        const shift = -(maxEffD * this.maxDepth + 0.065) * wDepth * wMask;
        tx += nx * shift;
        ty += ny * shift;
        tz += nz * shift;
      }
      if (
        Math.abs(jawPosAttr.getX(sv.idx) - tx) > 1e-4 ||
        Math.abs(jawPosAttr.getY(sv.idx) - ty) > 1e-4 ||
        Math.abs(jawPosAttr.getZ(sv.idx) - tz) > 1e-4
      ) {
        jawPosAttr.setXYZ(sv.idx, tx, ty, tz);
        moved = true;
      }
    }
    // Intentionally DO NOT call computeVertexNormals() on hostJaw so the original smooth
    // optical-scan normals stay intact with ZERO dark sawtooth cliff shadows at the caries rim.
    if (moved) {
      jawPosAttr.needsUpdate = true;
    }
  }

  public applyCariesDye(): void {
    this.dyeApplied = true;
    this.texDirty = true;
    this.syncToGPU(true);
  }

  public applyMTACap(): void {
    if (!this.pulpExposed) return;
    this.mtaCapped = true;
    this.texDirty = true;
    this.syncToGPU(true);
  }

  public applyEndoIrrigation(): boolean {
    const anyFound = this.canalOrifices.some((o) => o.found);
    if (!anyFound && !this.endoUsed) return false;
    this.endoUsed = true;
    this.endoIrrigated = true;
    for (const o of this.canalOrifices) {
      if (o.found && !this.endoObturated) {
        const mat = o.marker.material as THREE.MeshStandardMaterial;
        mat.color.setHex(0x46d8ff);
        mat.emissive.setHex(0x1cb2d8);
        mat.emissiveIntensity = 1.2;
      }
    }
    this.texDirty = true;
    this.syncToGPU(true);
    return true;
  }

  public applyGuttaPercha(): boolean {
    const anyFound = this.canalOrifices.some((o) => o.found);
    if (!anyFound) return false;
    this.endoUsed = true;
    this.endoObturated = true;
    for (const o of this.canalOrifices) {
      const mat = o.marker.material as THREE.MeshStandardMaterial;
      mat.color.setHex(0xe8744a); // warm coral-orange gutta-percha cone seal!
      mat.emissive.setHex(0xc24922);
      mat.emissiveIntensity = 0.55;
      mat.roughness = 0.16;
      o.marker.visible = true;
      o.found = true;
    }
    this.texDirty = true;
    this.syncToGPU(true);
    return true;
  }

  public applyOcclusionCheck(): boolean {
    this.occlusionChecked = true;
    this.texDirty = true;
    this.syncToGPU(true);
    return true;
  }

  public applyToolAtUV(
    tool: ToolId,
    u: number,
    v: number,
    dt: number,
    anesthesiaOk: boolean
  ): CavityTickResult {
    const res: CavityTickResult = {
      hit: false,
      resistance: 0,
      inCaries: false,
      inSound: false,
      nearPulp: false,
      pulpJustExposed: false,
      painTriggered: false,
      highSpotJustCleared: false,
      canalJustFound: null,
      apexRatio: null,
      particlePos: null,
      particleColor: 0xf4eee0,
    };
    if (!this.activeCase) return res;

    const N = this.gridN;
    const rad =
      tool === "fissure_bur"
        ? 0.088
        : tool === "round_bur"
          ? 0.112
          : tool === "composite" || tool === "etch_bond"
            ? 0.17
            : tool === "curing_light"
              ? 0.32
              : 0.13;

    const isDrill = tool === "fissure_bur" || tool === "round_bur";
    let touched = false;
    let avgDepth = 0;
    let touchCount = 0;
    let maxD = 0;

    // Continuous stroke interpolation from lastStrokeUV -> (u, v) for silky-smooth drags
    const startU = this.lastStrokeUV ? this.lastStrokeUV.u : u;
    const startV = this.lastStrokeUV ? this.lastStrokeUV.v : v;
    const segLen = Math.hypot(u - startU, v - startV);
    const steps = Math.max(1, Math.min(24, Math.ceil(segLen / 0.018)));
    const stepDt = dt / steps;
    this.lastStrokeUV = { u, v };

    // Track modified brush bounds for gentle Laplacian smoothing
    let minIx = N - 1;
    let maxIx = 0;
    let minIy = N - 1;
    let maxIy = 0;

    for (let s = 1; s <= steps; s++) {
      const tSeg = s / steps;
      const su = startU + (u - startU) * tSeg;
      const sv = startV + (v - startV) * tSeg;

      for (let iy = 0; iy < N; iy++) {
        const py = iy / (N - 1);
        const dy = py - sv;
        if (Math.abs(dy) > rad) continue;
        for (let ix = 0; ix < N; ix++) {
          const px = ix / (N - 1);
          const dx = px - su;
          if (Math.abs(dx) > rad) continue;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist > rad) continue;

          const normR = dist / rad;
          // Smooth Gaussian brush kernel tapered smoothly to 0 at brush edge
          const w = Math.exp(-2.6 * normR * normR) * (1.0 - this.smoothstep(0.75, 1.0, normR));
          if (w <= 0.002) continue;

          const idx = iy * N + ix;
          touched = true;
          touchCount++;
          if (ix < minIx) minIx = ix;
          if (ix > maxIx) maxIx = ix;
          if (iy < minIy) minIy = iy;
          if (iy > maxIy) maxIy = iy;

          if (isDrill) {
            // If articulating paper has marked a blue high spot on top of composite,
            // trim ONLY the high spot smoothly without digging away the restoration!
            if (this.occlusionChecked && this.compFill[idx] > 0.30 && this.highSpot[idx] > 0.06) {
              this.highSpot[idx] = Math.max(0, this.highSpot[idx] - w * stepDt * 3.4);
              this.texDirty = true;
              res.inSound = true;
            } else if (!(this.occlusionChecked && this.compFill[idx] > 0.45 && this.cariesLeft[idx] < 0.08)) {
              const isFissure = tool === "fissure_bur";
              const hadCaries = this.cariesLeft[idx] > 0.05 || this.affectedLeft[idx] > 0.05;
              // Fissure bur cuts hard enamel fast & aggressively; round bur gently clears soft caries
              const rate = hadCaries
                ? isFissure
                  ? 0.72
                  : 0.56
                : isFissure
                  ? 0.32
                  : 0.06;
              const dStep = rate * w * stepDt;
              const prevD = this.depth[idx];
              this.depth[idx] = Math.min(1.0, prevD + dStep);
              this.compFill[idx] = Math.max(0, this.compFill[idx] - dStep * 2.0);
              if (hadCaries) {
                res.inCaries = true;
                this.cariesLeft[idx] = Math.max(0, this.cariesLeft[idx] - dStep * 2.85);
                this.affectedLeft[idx] = Math.max(0, this.affectedLeft[idx] - dStep * 1.75);
              } else {
                res.inSound = true;
                if (this.activeCase.cariesDepthFraction < 0.05) {
                  this.unnecessaryAccum += dStep;
                } else {
                  this.soundRemovedAccum += dStep;
                }
              }
              // More forgiving pulp exposure threshold (steel round bur gives extra safety margin)
              const expoLim = isFissure ? 0.91 : 0.96;
              if (this.depth[idx] > expoLim && !this.activeCase.requiresEndo && !this.pulpExposed && !this.mtaCapped) {
                this.pulpExposed = true;
                res.pulpJustExposed = true;
              }
              avgDepth += this.depth[idx];
              if (this.depth[idx] > maxD) maxD = this.depth[idx];
              this.geomDirty = true;
              this.texDirty = true;
            }
          } else if (tool === "caries_dye") {
            if (!this.dyeApplied) {
              this.dyeApplied = true;
              this.texDirty = true;
            }
          } else if (tool === "etch_bond") {
            this.etchAmt[idx] = Math.min(1.0, this.etchAmt[idx] + w * stepDt * 2.6);
            this.bondAmt[idx] = Math.min(1.0, this.bondAmt[idx] + w * stepDt * 2.2);
            this.texDirty = true;
          } else if (tool === "composite") {
            if (this.depth[idx] > 0.04) {
              this.compFill[idx] = Math.min(1.0, this.compFill[idx] + w * stepDt * 1.95);
              this.geomDirty = true;
              this.texDirty = true;
            }
          } else if (tool === "curing_light") {
            if (this.compFill[idx] > 0.05) {
              this.cureAmt[idx] = Math.min(1.0, this.cureAmt[idx] + w * stepDt * 1.45);
              this.texDirty = true;
            }
          } else if (tool === "articulating_paper") {
            // Articulating paper ONLY marks the high spot blue — adjust it with Aeratör!
            if (!this.occlusionChecked) {
              this.occlusionChecked = true;
              this.texDirty = true;
            }
          } else if (tool === "endo_kfile") {
            this.endoUsed = true;
            this.apexDepth = Math.min(1.0, this.apexDepth + stepDt * 0.16);
            const distFromIdeal = Math.abs(this.apexDepth - 0.88);
            res.apexRatio = Math.min(1.0, distFromIdeal * 2.0);
            this.bestApexAcc = Math.max(this.bestApexAcc, Math.max(0, 1.0 - distFromIdeal * 2.8));
            // Check canal discovery (works on any tooth so player chooses freely)
            for (const o of this.canalOrifices) {
              if (!o.found && Math.hypot(su - o.u, sv - o.v) < 0.20) {
                o.found = true;
                (o.marker.material as THREE.MeshStandardMaterial).emissive.setHex(0x28d6a8);
                (o.marker.material as THREE.MeshStandardMaterial).emissiveIntensity = 1.6;
                res.canalJustFound = o.name;
              }
            }
          }
        }
      }
    }

    // Gentle 1-pass Laplacian relaxation (0.18 blend) inside the brushed zone for velvety cavity walls
    if (isDrill && touched && this.geomDirty) {
      const x0 = Math.max(1, minIx - 1);
      const x1 = Math.min(N - 2, maxIx + 1);
      const y0 = Math.max(1, minIy - 1);
      const y1 = Math.min(N - 2, maxIy + 1);
      this.depthScratch.set(this.depth);
      for (let iy = y0; iy <= y1; iy++) {
        for (let ix = x0; ix <= x1; ix++) {
          const idx = iy * N + ix;
          const avg =
            (this.depthScratch[idx - 1] +
              this.depthScratch[idx + 1] +
              this.depthScratch[idx - N] +
              this.depthScratch[idx + N]) *
            0.25;
          this.depth[idx] = this.depthScratch[idx] * 0.82 + avg * 0.18;
        }
      }
    }

    // Fire one-shot notification once player finishes adjusting the marked blue high spot
    if (isDrill && touched && this.occlusionChecked && !this.highSpotClearedNotified) {
      let hsLeft = 0;
      for (let i = 0; i < N * N; i++) hsLeft += this.highSpot[i];
      if ((hsLeft / this.initHighSpotSum) * 100 < 20) {
        this.highSpotClearedNotified = true;
        // Clear tiny remaining carbon specks so polished composite looks spotless
        this.highSpot.fill(0);
        this.texDirty = true;
        res.highSpotJustCleared = true;
      }
    }

    if (touched) {
      res.hit = true;
      if (touchCount > 0) avgDepth /= touchCount;
      res.resistance = res.inCaries ? 0.35 : 0.78;
      res.nearPulp = maxD > 0.66;
      res.particleColor = res.inCaries ? 0x4b2f19 : tool === "composite" ? 0xe8dfc8 : 0xf6f1e4;
      // Pick particle spawn position from hit UV
      const ix = Math.max(0, Math.min(N - 1, Math.round(u * (N - 1))));
      const iy = Math.max(0, Math.min(N - 1, Math.round(v * (N - 1))));
      const idx = iy * N + ix;
      res.particlePos = new THREE.Vector3(
        this.basePositions[idx * 3],
        this.basePositions[idx * 3 + 1],
        this.basePositions[idx * 3 + 2]
      );
      if (isDrill && !anesthesiaOk && this.activeCase.cariesDepthFraction > 0.05) {
        const now = performance.now();
        if (now - this.lastPainAt > 1400) {
          this.lastPainAt = now;
          res.painTriggered = true;
        }
      }
    }

    return res;
  }

  public syncToGPU(force = false): void {
    // Flush sculpted 3D geometry EVERY frame (0ms latency for instant carving feel)
    if (this.geomDirty) {
      const N = this.gridN;
      const nx = this.drillNormal.x;
      const ny = this.drillNormal.y;
      const nz = this.drillNormal.z;
      const posAttr = this.mesh.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < N * N; i++) {
        const effD = Math.max(0, this.depth[i] * (1.0 - this.compFill[i] * 0.92));
        const shift = -effD * this.maxDepth;
        posAttr.setXYZ(
          i,
          this.basePositions[i * 3] + nx * shift,
          this.basePositions[i * 3 + 1] + ny * shift,
          this.basePositions[i * 3 + 2] + nz * shift
        );
      }
      posAttr.needsUpdate = true;
      this.mesh.geometry.computeVertexNormals();
      this.mesh.geometry.computeBoundingSphere();
      this.geomDirty = false;

      // Update canal orifice markers on carved pulp floor
      const depthThreshold = this.activeCase?.requiresEndo ? 0.42 : 0.58;
      for (const o of this.canalOrifices) {
        const ix = Math.round(o.u * (N - 1));
        const iy = Math.round(o.v * (N - 1));
        const idx = iy * N + ix;
        o.marker.visible = this.endoObturated || (this.compFill[idx] < 0.35 && this.depth[idx] > depthThreshold);
        o.marker.position.set(posAttr.getX(idx), posAttr.getY(idx), posAttr.getZ(idx));
        o.marker.position.addScaledVector(this.drillNormal, 0.025);
      }
    }

    // Throttle 256px canvas texture + dynamic hostJaw seat update to ~28ms for smooth GPU framerate
    const now = performance.now();
    if (this.texDirty && (force || now - this.lastTexTick >= 28)) {
      this.lastTexTick = now;
      this.syncHostSeat();
      this.rebuildTextures();
      this.texDirty = false;
    }
  }

  private bilerp(arr: Float32Array, u: number, v: number): number {
    const N = this.gridN;
    const fx = Math.max(0, Math.min(N - 1.0001, u * (N - 1)));
    const fy = Math.max(0, Math.min(N - 1.0001, v * (N - 1)));
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    const i00 = y0 * N + x0;
    const a = arr[i00] * (1 - tx) + arr[i00 + 1] * tx;
    const b = arr[i00 + N] * (1 - tx) + arr[i00 + N + 1] * tx;
    return a * (1 - ty) + b * ty;
  }

  private valueNoise2D(x: number, y: number): number {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    const ux = fx * fx * (3 - 2 * fx);
    const uy = fy * fy * (3 - 2 * fy);
    const h = (px: number, py: number) => {
      const s = Math.sin(px * 127.1 + py * 311.7) * 43758.5453123;
      return s - Math.floor(s);
    };
    const a = h(ix, iy);
    const b = h(ix + 1, iy);
    const c = h(ix, iy + 1);
    const d = h(ix + 1, iy + 1);
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  }

  private smoothstep(e0: number, e1: number, x: number): number {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  }

  private rebuildTextures(): void {
    const S = this.texSz;
    const aImg = this.albedoCtx.createImageData(S, S);
    const rImg = this.roughCtx.createImageData(S, S);
    const ad = aImg.data;
    const rd = rImg.data;

    for (let y = 0; y < S; y++) {
      const v = y / (S - 1);
      for (let x = 0; x < S; x++) {
        const u = x / (S - 1);
        const p = (y * S + x) * 4;

        // Smooth bilinear sampling across 64x64 arrays => ZERO stair-stepped sawtooth edges!
        const d = this.bilerp(this.depth, u, v);
        const car = this.bilerp(this.cariesLeft, u, v);
        const aff = this.bilerp(this.affectedLeft, u, v);
        const cf = this.bilerp(this.compFill, u, v);
        const etch = this.bilerp(this.etchAmt, u, v);
        const cure = this.bilerp(this.cureAmt, u, v);
        const hs = this.bilerp(this.highSpot, u, v);

        // Smooth organic feathered alpha blending into real optical-scan enamel cusps.
        // Reaches full opacity well before hostJaw begins recessing at 0.28 => ZERO black notch seam!
        const edgeDist = Math.hypot((u - 0.5) * 2.0, (v - 0.5) * 2.0);
        const radialFade = 1.0 - this.smoothstep(0.68, 0.98, edgeDist);
        const activity = Math.max(d, car * 1.1, aff * 0.9, cf, etch);
        const alpha = radialFade * this.smoothstep(0.01, 0.09, activity);
        if (alpha <= 0.01) {
          ad[p + 3] = 0;
          rd[p] = 28;
          rd[p + 1] = 28;
          rd[p + 2] = 28;
          rd[p + 3] = 255;
          continue;
        }

        // Fine isotropic organic tissue noise (zero sine-wave chevron/stripe artifacts!)
        const grain =
          this.valueNoise2D(x * 0.085, y * 0.085) * 0.65 +
          this.valueNoise2D(x * 0.24 + 13.7, y * 0.24 + 7.3) * 0.35;

        // Layer 0: healthy porcelain-ivory enamel
        let r = 240, g = 235, b = 221, rgh = 34;

        // Layer 1: creamy warm healthy dentin (exposed once carved past enamel!)
        if (d > 0.14) {
          const t = Math.min(1, (d - 0.14) / 0.20);
          r = r * (1 - t) + (216 - 16 * grain) * t;
          g = g * (1 - t) + (190 - 18 * grain) * t;
          b = b * (1 - t) + (126 - 16 * grain) * t;
          rgh = rgh * (1 - t) + 112 * t;
        }

        // Layer 2: amber-ochre affected dentin
        if (aff > 0.04) {
          const t = Math.min(1, aff * 0.92);
          r = r * (1 - t) + (152 - 18 * grain) * t;
          g = g * (1 - t) + (98 - 14 * grain) * t;
          b = b * (1 - t) + (42 - 10 * grain) * t;
          rgh = rgh * (1 - t) + 148 * t;
        }

        // Layer 3: dark necrotic infected caries (vivid magenta when caries dye is applied!)
        if (car > 0.04) {
          const t = Math.min(1, car * 1.15);
          if (this.dyeApplied) {
            r = r * (1 - t) + 250 * t;
            g = g * (1 - t) + (18 + 20 * grain) * t;
            b = b * (1 - t) + (148 + 22 * grain) * t;
            rgh = 140;
          } else {
            r = r * (1 - t) + (58 - 18 * grain) * t;
            g = g * (1 - t) + (34 - 12 * grain) * t;
            b = b * (1 - t) + (20 - 8 * grain) * t;
            rgh = rgh * (1 - t) + 208 * t;
          }
        }

        // Layer 4: Pulpal pink blush (<0.5mm warning!) or bleeding pinpoint exposure
        if (d > 0.68 && cf < 0.25) {
          const pb = Math.min(1, (d - 0.68) / 0.20);
          if (this.mtaCapped) {
            r = r * (1 - pb) + 236 * pb;
            g = g * (1 - pb) + 234 * pb;
            b = b * (1 - pb) + 225 * pb;
            rgh = 135;
          } else if (this.pulpExposed && d > 0.84) {
            r = 186 - 24 * grain;
            g = 22;
            b = 28;
            rgh = 28;
          } else {
            r = r * (1 - pb * 0.62) + 226 * (pb * 0.62);
            g = g * (1 - pb * 0.62) + 84 * (pb * 0.62);
            b = b * (1 - pb * 0.62) + 98 * (pb * 0.62);
          }
        }

        // Subtle cavity wall AO darkening so 3D depth pops under dental spotlight
        const cavityAO = 1.0 - Math.min(0.28, d * (1.0 - cf) * 0.30);
        r *= cavityAO;
        g *= cavityAO;
        b *= cavityAO;

        // Etch blue gel tint (before composite covers it)
        if (etch > 0.05 && cf < 0.2) {
          const et = etch * 0.45;
          r = r * (1 - et) + 46 * et;
          g = g * (1 - et) + 128 * et;
          b = b * (1 - et) + 235 * et;
          rgh = 42;
        }

        // Composite A2 refill
        if (cf > 0.04) {
          const ct = Math.min(1, cf);
          const cr = cure > 0.5 ? 236 : 226;
          const cg = cure > 0.5 ? 228 : 216;
          const cb = cure > 0.5 ? 204 : 190;
          r = r * (1 - ct) + cr * ct;
          g = g * (1 - ct) + cg * ct;
          b = b * (1 - ct) + cb * ct;
          rgh = rgh * (1 - ct) + (cure > 0.5 ? 26 : 110) * ct;
        }

        // Articulating paper high-spot marks (vivid cobalt carbon spot to polish with aerator!)
        if (this.occlusionChecked && hs > 0.15 && cf > 0.25) {
          r = r * 0.25 + 18 * 0.75;
          g = g * 0.25 + 82 * 0.75;
          b = b * 0.25 + 235 * 0.75;
        }

        ad[p] = Math.max(0, Math.min(255, Math.round(r)));
        ad[p + 1] = Math.max(0, Math.min(255, Math.round(g)));
        ad[p + 2] = Math.max(0, Math.min(255, Math.round(b)));
        ad[p + 3] = Math.round(alpha * 255);

        const rg = Math.max(0, Math.min(255, Math.round(rgh)));
        rd[p] = rg;
        rd[p + 1] = rg;
        rd[p + 2] = rg;
        rd[p + 3] = 255;
      }
    }

    this.albedoCtx.putImageData(aImg, 0, 0);
    this.roughCtx.putImageData(rImg, 0, 0);
    this.albedoTex.needsUpdate = true;
    this.roughTex.needsUpdate = true;
  }

  public getStats() {
    let cs = 0;
    let cfSum = 0;
    let etchSum = 0;
    let curedSum = 0;
    let dSum = 0;
    let dCount = 0;
    let hsLeft = 0;
    const total = this.gridN * this.gridN;
    for (let i = 0; i < total; i++) {
      cs += this.cariesLeft[i];
      hsLeft += this.highSpot[i];
      if (this.depth[i] > 0.08) {
        dCount++;
        dSum += this.depth[i];
        cfSum += this.compFill[i];
        etchSum += this.etchAmt[i];
        curedSum += this.cureAmt[i] * (this.compFill[i] > 0.15 ? 1 : 0);
      }
    }
    const cariesRemainingPct = this.activeCase && this.activeCase.cariesDepthFraction > 0.05 ? Math.min(100, (cs / this.initCarieSum) * 100) : 0;
    const compositeFilledPct = dCount > 0 ? Math.min(100, (cfSum / dCount) * 100) : 0;
    const etchPct = dCount > 0 ? Math.min(100, (etchSum / dCount) * 100) : 0;
    const curedPct = dCount > 0 ? Math.min(100, (curedSum / dCount) * 100) : 0;
    const soundRemovedPct = Math.min(100, (this.soundRemovedAccum / 18) * 100);
    const unnecessaryDrillingPct = Math.min(100, (this.unnecessaryAccum / 5) * 100);
    const maxDepthPct = Math.round(Math.min(1, dCount > 0 ? dSum / dCount : 0) * 100);
    const highSpotRemainingPct = Math.min(100, (hsLeft / this.initHighSpotSum) * 100);
    const highSpotCleared = this.occlusionChecked && highSpotRemainingPct < 20;
    const canalsFound = this.canalOrifices.filter((o) => o.found).length;
    return {
      cariesRemainingPct,
      compositeFilledPct,
      etchPct,
      curedPct,
      soundRemovedPct,
      unnecessaryDrillingPct,
      maxDepthPct,
      pulpExposed: this.pulpExposed,
      mtaCapped: this.mtaCapped,
      occlusionChecked: this.occlusionChecked,
      highSpotRemainingPct,
      highSpotCleared,
      canalsFound,
      canalsTotal: this.canalOrifices.length,
      apexHitAccuracy: this.bestApexAcc,
      apexDepthMm: Number((this.apexDepth * 2.2 - 1.9).toFixed(1)), // -1.9 -> 0.0 -> +0.3
      endoUsed: this.endoUsed,
      endoIrrigated: this.endoIrrigated,
      endoObturated: this.endoObturated,
      dyeApplied: this.dyeApplied,
    };
  }
}
