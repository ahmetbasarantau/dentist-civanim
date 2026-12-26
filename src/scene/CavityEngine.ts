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
  canalJustFound: string | null;
  apexRatio: number | null; // 0 at apex, 1 far
  particlePos: THREE.Vector3 | null;
  particleColor: number;
}

/**
 * Real 3D Conformal Sculptable Cavity Engine.
 * Projects a high-density 48x48 vertex patch directly onto the real optical scan crown surface.
 * Drilling physically displaces vertices inward along the crown normal and recomputes normals
 * in real time, while a dynamic 5-layer PBR texture blends:
 *   Wet Enamel -> Dark Infected Caries (magenta with Dye) -> Amber Affected Dentin
 *   -> Creamy Sound Dentin -> Pulpal Pink Blush / Bleeding Exposure -> Composite A2 Refill.
 */
export class CavityEngine {
  public readonly group = new THREE.Group();
  public mesh: THREE.Mesh;

  private readonly gridN = 48;
  private readonly texSz = 256;
  private readonly patchRadius = 0.52; // ~5.2 mm working zone on crown
  private readonly maxDepth = 0.36; // ~3.6 mm physical 3D cavity depth

  private basePositions: Float32Array;
  private baseNormals: Float32Array;
  private depth: Float32Array; // 0..1 physical depth carved
  private origCarieDepth: Float32Array; // target caries depth profile (0..1)
  private cariesLeft: Float32Array; // remaining infected caries (0..1)
  private affectedLeft: Float32Array; // remaining affected dentin (0..1)
  private compFill: Float32Array; // 0..1 composite resin fill
  private etchAmt: Float32Array;
  private bondAmt: Float32Array;
  private cureAmt: Float32Array;
  private highSpot: Float32Array;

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
  private occlusionChecked = false;
  private canalOrifices: Array<{ name: string; u: number; v: number; found: boolean; marker: THREE.Mesh }> = [];
  private apexDepth = 0; // 0..1
  private bestApexAcc = 0;
  private texDirty = true;
  private geomDirty = true;
  private lastPainAt = 0;
  private initCarieSum = 1;
  private initAffectedSum = 1;
  private soundRemovedAccum = 0;
  private unnecessaryAccum = 0;
  private hostJaw: THREE.Mesh | null = null;
  private hostOriginalPos: Float32Array | null = null;
  private lastUpdateTick = 0;

  constructor() {
    const N = this.gridN;
    const total = N * N;
    this.basePositions = new Float32Array(total * 3);
    this.baseNormals = new Float32Array(total * 3);
    this.depth = new Float32Array(total);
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

  /**
   * Project the 48x48 patch tightly onto the real optical scan jaw mesh around the active landmark.
   */
  public configureForCase(
    c: DentalCase,
    targetJaw: THREE.Mesh,
    centerLocal: THREE.Vector3,
    normalLocal: THREE.Vector3,
    tangentLocal: THREE.Vector3,
    bitangentLocal: THREE.Vector3
  ): void {
    this.activeCase = c;
    this.dyeApplied = false;
    this.pulpExposed = false;
    this.mtaCapped = false;
    this.occlusionChecked = false;
    this.apexDepth = 0;
    this.bestApexAcc = 0;
    this.soundRemovedAccum = 0;
    this.unnecessaryAccum = 0;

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
    if (this.hostJaw && this.hostOriginalPos) {
      const prevAttr = this.hostJaw.geometry.attributes.position as THREE.BufferAttribute;
      (prevAttr.array as Float32Array).set(this.hostOriginalPos);
      prevAttr.needsUpdate = true;
      this.hostJaw.geometry.computeVertexNormals();
    }
    this.hostJaw = targetJaw;
    const jawPosAttr = targetJaw.geometry.attributes.position as THREE.BufferAttribute;
    this.hostOriginalPos = new Float32Array(jawPosAttr.array as Float32Array);

    // Recess host jaw vertices directly beneath the active caries patch so the 48x48
    // sculptable cavity patch can carve DEEP in true 3D with ZERO white enamel poking through!
    if (c.cariesDepthFraction > 0.05) {
      const seatR = this.patchRadius * 0.80;
      const vTmp = new THREE.Vector3();
      let modified = false;
      for (let i = 0; i < jawPosAttr.count; i++) {
        vTmp.fromBufferAttribute(jawPosAttr, i).sub(centerLocal);
        const alongN = vTmp.dot(normalLocal);
        if (Math.abs(alongN) > 0.55) continue;
        const projT = vTmp.dot(tangentLocal);
        const projB = vTmp.dot(bitangentLocal);
        const r = Math.hypot(projT, projB);
        if (r < seatR) {
          const w = Math.pow(1.0 - r / seatR, 0.65);
          jawPosAttr.setXYZ(
            i,
            jawPosAttr.getX(i) - normalLocal.x * 0.42 * w,
            jawPosAttr.getY(i) - normalLocal.y * 0.42 * w,
            jawPosAttr.getZ(i) - normalLocal.z * 0.42 * w
          );
          modified = true;
        }
      }
      if (modified) {
        jawPosAttr.needsUpdate = true;
        targetJaw.geometry.computeVertexNormals();
      }
    }

    // Raycast each grid vertex back onto ORIGINAL (un-recessed) targetJaw positions
    const origBackup = new Float32Array(jawPosAttr.array as Float32Array);
    (jawPosAttr.array as Float32Array).set(this.hostOriginalPos);
    jawPosAttr.needsUpdate = true;
    targetJaw.updateMatrixWorld(true);
    const invJaw = targetJaw.matrixWorld.clone().invert();
    const raycaster = new THREE.Raycaster();
    raycaster.near = 0.01;
    raycaster.far = 2.0;
    const nWorld = normalLocal.clone().transformDirection(targetJaw.matrixWorld).normalize();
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
        let localN: THREE.Vector3;
        if (hits.length > 0) {
          localPt = hits[0].point.clone().applyMatrix4(invJaw);
          localN = hits[0].face
            ? hits[0].face.normal.clone().normalize()
            : normalLocal.clone();
          // Ensure normal points outward
          if (localN.dot(normalLocal) < 0) localN.negate();
        } else {
          localPt = centerLocal.clone().addScaledVector(tangentLocal, lx).addScaledVector(bitangentLocal, ly);
          localN = normalLocal.clone();
        }

        // Lift slightly so uncarved feathered patch never z-fights real optical fissure ridges
        localPt.addScaledVector(localN, 0.028);

        this.basePositions[idx * 3] = localPt.x;
        this.basePositions[idx * 3 + 1] = localPt.y;
        this.basePositions[idx * 3 + 2] = localPt.z;
        this.baseNormals[idx * 3] = localN.x;
        this.baseNormals[idx * 3 + 1] = localN.y;
        this.baseNormals[idx * 3 + 2] = localN.z;

        posAttr.setXYZ(idx, localPt.x, localPt.y, localPt.z);

        // Build organic caries lesion profile matching case radiograph depth!
        if (c.cariesDepthFraction > 0.05) {
          const rx = c.blackClass === "Black II" ? 0.34 : 0.30;
          const ry = c.blackClass === "Black II" ? 0.28 : 0.26;
          const offX = c.blackClass === "Black II" ? 0.08 : 0.0;
          const wob = 0.06 * Math.sin(u * 19.0 + v * 7.0) + 0.04 * Math.cos(v * 23.0 - u * 11.0);
          const dx = (u - 0.5 - offX) / rx;
          const dy = (v - 0.5) / ry;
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

    // Re-apply the recessed seat so true 3D cavity floor is never occluded by host tooth!
    (jawPosAttr.array as Float32Array).set(origBackup);
    jawPosAttr.needsUpdate = true;

    // Create high-spot zones for articulating paper check (restorative)
    for (let i = 0; i < total; i++) {
      const ix = i % N;
      const iy = Math.floor(i / N);
      const u = ix / (N - 1);
      const v = iy / (N - 1);
      const hs = Math.exp(-((u - 0.44) ** 2 + (v - 0.52) ** 2) / 0.006);
      this.highSpot[i] = hs > 0.35 ? 1 : 0;
    }

    // Compute initial sums for % remaining metrics
    let cs = 0;
    let as = 0;
    for (let i = 0; i < total; i++) {
      cs += this.cariesLeft[i];
      as += this.affectedLeft[i];
    }
    this.initCarieSum = Math.max(1, cs);
    this.initAffectedSum = Math.max(1, as);

    // Build endo canal orifice markers tucked inside the cavity floor
    if (c.requiresEndo) {
      const layouts: Record<string, Array<[number, number]>> = {
        molar_46: [
          [0.37, 0.40],
          [0.37, 0.60],
          [0.63, 0.50],
        ],
        premolar_14: [
          [0.50, 0.38],
          [0.50, 0.62],
        ],
        incisor_11: [[0.50, 0.50]],
      };
      const pts = layouts[c.toothFamily] ?? [[0.5, 0.5]];
      c.canalNames.forEach((name, idx) => {
        const [u, v] = pts[idx] ?? [0.5, 0.5];
        const m = new THREE.Mesh(
          new THREE.SphereGeometry(0.032, 12, 10),
          new THREE.MeshStandardMaterial({
            color: 0x3b0c0f,
            emissive: 0x000000,
            roughness: 0.2,
          })
        );
        m.visible = false;
        this.group.add(m);
        this.canalOrifices.push({ name, u, v, found: false, marker: m });
      });
    }

    this.geomDirty = true;
    this.texDirty = true;
    this.syncToGPU();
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

  public applyOcclusionCheck(): boolean {
    this.occlusionChecked = true;
    this.texDirty = true;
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
      canalJustFound: null,
      apexRatio: null,
      particlePos: null,
      particleColor: 0xf4eee0,
    };
    if (!this.activeCase) return res;

    const N = this.gridN;
    const rad =
      tool === "fissure_bur"
        ? 0.085
        : tool === "round_bur"
          ? 0.105
          : tool === "composite" || tool === "etch_bond"
            ? 0.15
            : tool === "curing_light"
              ? 0.28
              : 0.12;

    const isDrill = tool === "fissure_bur" || tool === "round_bur";
    let touched = false;
    let avgDepth = 0;
    let touchCount = 0;
    let maxD = 0;

    for (let iy = 0; iy < N; iy++) {
      const py = iy / (N - 1);
      const dy = py - v;
      if (Math.abs(dy) > rad) continue;
      for (let ix = 0; ix < N; ix++) {
        const px = ix / (N - 1);
        const dx = px - u;
        if (Math.abs(dx) > rad) continue;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist > rad) continue;

        const w = Math.pow(1.0 - dist / rad, 1.35);
        const idx = iy * N + ix;
        touched = true;
        touchCount++;

        if (isDrill) {
          const isFissure = tool === "fissure_bur";
          const hadCaries = this.cariesLeft[idx] > 0.05 || this.affectedLeft[idx] > 0.05;
          // Fissure bur cuts hard enamel fast & aggressively; round bur gently clears soft caries
          const rate = hadCaries
            ? isFissure
              ? 0.68
              : 0.48
            : isFissure
              ? 0.36
              : 0.10;
          const dStep = rate * w * dt;
          const prevD = this.depth[idx];
          this.depth[idx] = Math.min(1.0, prevD + dStep);
          this.compFill[idx] = Math.max(0, this.compFill[idx] - dStep * 2.0);
          if (hadCaries) {
            res.inCaries = true;
            this.cariesLeft[idx] = Math.max(0, this.cariesLeft[idx] - dStep * 2.4);
            this.affectedLeft[idx] = Math.max(0, this.affectedLeft[idx] - dStep * 1.45);
          } else {
            res.inSound = true;
            if (this.activeCase.cariesDepthFraction < 0.05) {
              this.unnecessaryAccum += dStep;
            } else {
              this.soundRemovedAccum += dStep;
            }
          }
          // Pulp exposure threshold
          if (this.depth[idx] > 0.87 && !this.activeCase.requiresEndo && !this.pulpExposed && !this.mtaCapped) {
            this.pulpExposed = true;
            res.pulpJustExposed = true;
          }
          avgDepth += this.depth[idx];
          if (this.depth[idx] > maxD) maxD = this.depth[idx];
          this.geomDirty = true;
          this.texDirty = true;
        } else if (tool === "caries_dye") {
          if (!this.dyeApplied) {
            this.dyeApplied = true;
            this.texDirty = true;
          }
        } else if (tool === "etch_bond") {
          this.etchAmt[idx] = Math.min(1.0, this.etchAmt[idx] + w * dt * 2.2);
          this.bondAmt[idx] = Math.min(1.0, this.bondAmt[idx] + w * dt * 1.8);
          this.texDirty = true;
        } else if (tool === "composite") {
          if (this.depth[idx] > 0.04) {
            this.compFill[idx] = Math.min(1.0, this.compFill[idx] + w * dt * 1.55);
            this.geomDirty = true;
            this.texDirty = true;
          }
        } else if (tool === "curing_light") {
          if (this.compFill[idx] > 0.05) {
            this.cureAmt[idx] = Math.min(1.0, this.cureAmt[idx] + w * dt * 1.15);
            this.texDirty = true;
          }
        } else if (tool === "articulating_paper") {
          this.occlusionChecked = true;
          if (this.highSpot[idx] > 0.1) {
            this.highSpot[idx] = Math.max(0, this.highSpot[idx] - w * dt * 2.0);
          }
          this.texDirty = true;
        } else if (tool === "endo_kfile" && this.activeCase.requiresEndo) {
          this.apexDepth = Math.min(1.0, this.apexDepth + dt * 0.16);
          const distFromIdeal = Math.abs(this.apexDepth - 0.88);
          res.apexRatio = Math.min(1.0, distFromIdeal * 2.0);
          this.bestApexAcc = Math.max(this.bestApexAcc, Math.max(0, 1.0 - distFromIdeal * 2.8));
          // Check canal discovery
          for (const o of this.canalOrifices) {
            if (!o.found && Math.hypot(u - o.u, v - o.v) < 0.14) {
              o.found = true;
              (o.marker.material as THREE.MeshStandardMaterial).emissive.setHex(0x28d6a8);
              (o.marker.material as THREE.MeshStandardMaterial).emissiveIntensity = 1.6;
              res.canalJustFound = o.name;
            }
          }
        }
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
    const now = performance.now();
    if (!force && now - this.lastUpdateTick < 32) return;
    this.lastUpdateTick = now;

    if (this.geomDirty) {
      const N = this.gridN;
      const posAttr = this.mesh.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < N * N; i++) {
        const effD = Math.max(0, this.depth[i] * (1.0 - this.compFill[i] * 0.92));
        const shift = -effD * this.maxDepth;
        posAttr.setXYZ(
          i,
          this.basePositions[i * 3] + this.baseNormals[i * 3] * shift,
          this.basePositions[i * 3 + 1] + this.baseNormals[i * 3 + 1] * shift,
          this.basePositions[i * 3 + 2] + this.baseNormals[i * 3 + 2] * shift
        );
      }
      posAttr.needsUpdate = true;
      this.mesh.geometry.computeVertexNormals();
      this.mesh.geometry.computeBoundingSphere();
      this.geomDirty = false;

      // Update canal orifice markers on carved pulp floor
      for (const o of this.canalOrifices) {
        const ix = Math.round(o.u * (N - 1));
        const iy = Math.round(o.v * (N - 1));
        const idx = iy * N + ix;
        o.marker.visible = this.depth[idx] > 0.42;
        o.marker.position.set(posAttr.getX(idx), posAttr.getY(idx), posAttr.getZ(idx));
        o.marker.position.addScaledVector(
          new THREE.Vector3(this.baseNormals[idx * 3], this.baseNormals[idx * 3 + 1], this.baseNormals[idx * 3 + 2]),
          0.025
        );
      }
    }

    if (this.texDirty) {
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

        // Smooth bilinear sampling across 48x48 arrays => ZERO stair-stepped sawtooth edges!
        const d = this.bilerp(this.depth, u, v);
        const car = this.bilerp(this.cariesLeft, u, v);
        const aff = this.bilerp(this.affectedLeft, u, v);
        const cf = this.bilerp(this.compFill, u, v);
        const etch = this.bilerp(this.etchAmt, u, v);
        const cure = this.bilerp(this.cureAmt, u, v);
        const hs = this.bilerp(this.highSpot, u, v);

        // Smooth organic feathered alpha blending into real enamel cusps
        const edgeDist = Math.hypot((u - 0.5) * 2.0, (v - 0.5) * 2.0);
        const radialFade = 1.0 - this.smoothstep(0.68, 0.98, edgeDist);
        const activity = Math.max(d, car * 1.1, aff * 0.9, cf, etch);
        const alpha = radialFade * this.smoothstep(0.025, 0.16, activity);
        if (alpha <= 0.01) {
          ad[p + 3] = 0;
          rd[p] = 28;
          rd[p + 1] = 28;
          rd[p + 2] = 28;
          rd[p + 3] = 255;
          continue;
        }

        // Micro organic tissue grain scaled cleanly for 256px
        const grain = 0.5 + 0.5 * Math.sin(x * 0.38 + Math.cos(y * 0.29) * 2.3);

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

        // Articulating paper high-spot marks (red/blue carbon spot)
        if (this.occlusionChecked && hs > 0.2 && cf > 0.3) {
          r = r * 0.45 + 28 * 0.55;
          g = g * 0.45 + 88 * 0.55;
          b = b * 0.45 + 210 * 0.55;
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
    let curedSum = 0;
    let dSum = 0;
    let dCount = 0;
    const total = this.gridN * this.gridN;
    for (let i = 0; i < total; i++) {
      cs += this.cariesLeft[i];
      if (this.depth[i] > 0.08) {
        dCount++;
        dSum += this.depth[i];
        cfSum += this.compFill[i];
        curedSum += this.cureAmt[i] * (this.compFill[i] > 0.15 ? 1 : 0);
      }
    }
    const cariesRemainingPct = this.activeCase && this.activeCase.cariesDepthFraction > 0.05 ? Math.min(100, (cs / this.initCarieSum) * 100) : 0;
    const compositeFilledPct = dCount > 0 ? Math.min(100, (cfSum / dCount) * 100) : 0;
    const curedPct = dCount > 0 ? Math.min(100, (curedSum / dCount) * 100) : 0;
    const soundRemovedPct = Math.min(100, (this.soundRemovedAccum / 18) * 100);
    const unnecessaryDrillingPct = Math.min(100, (this.unnecessaryAccum / 5) * 100);
    const maxDepthPct = Math.round(Math.min(1, dCount > 0 ? dSum / dCount : 0) * 100);
    const canalsFound = this.canalOrifices.filter((o) => o.found).length;
    return {
      cariesRemainingPct,
      compositeFilledPct,
      curedPct,
      soundRemovedPct,
      unnecessaryDrillingPct,
      maxDepthPct,
      pulpExposed: this.pulpExposed,
      mtaCapped: this.mtaCapped,
      occlusionChecked: this.occlusionChecked,
      canalsFound,
      canalsTotal: this.canalOrifices.length,
      apexHitAccuracy: this.bestApexAcc,
      apexDepthMm: Number((this.apexDepth * 2.2 - 1.9).toFixed(1)), // -1.9 -> 0.0 -> +0.3
      dyeApplied: this.dyeApplied,
    };
  }
}
