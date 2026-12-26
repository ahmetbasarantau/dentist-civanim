import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { CameraPresetId, DentalCase, MouthLandmarksFile, ToothLandmark, ToolId } from "../types";
import { addClinicLights, buildClinicEnvironment } from "./ClinicEnvironment";
import { CavityEngine, CavityTickResult } from "./CavityEngine";

interface Particle {
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
}

/**
 * Photorealistic Three.js intraoral dental unit scene:
 *  - Real clinical optical scan (`patient_mouth.glb`, 0.36 MB Draco)
 *  - Custom PBR shader blending COLOR_0 scalloped enamel/gingiva + fissure AO + cervical warmth
 *  - Natural flat resting tongue tucked inside LowerJaw (no raised/curled tongue!)
 *  - Cursor-tracked 3D dental instrument + water spray / debris particle system
 *  - Spring-damped camera presets + touch orbit/pinch-zoom + live pain wince tremor
 */
export class MouthScene {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly controls: OrbitControls;
  public readonly cavity = new CavityEngine();

  private container: HTMLElement;
  private landmarksData: MouthLandmarksFile | null = null;
  private mouthRoot = new THREE.Group();
  private upperJaw: THREE.Mesh | null = null;
  private lowerJaw: THREE.Mesh | null = null;
  private lowerJawAhmet: THREE.Mesh | null = null;
  private ahmetRidgesGroup = new THREE.Group();
  private lowerJawPivot = new THREE.Group();
  private lowerBaseRotX = 0;
  private toolGroup = new THREE.Group();
  private toolMeshes = new Map<string, THREE.Group>();
  private cureLight!: THREE.PointLight;
  private lampLight!: THREE.SpotLight;

  // Water mist & debris particles
  private particlePoints: THREE.Points;
  private particleMeta: Particle[] = [];
  private particlePositions: Float32Array;
  private particleColors: Float32Array;

  // Camera tween state (framed neatly to the right of the Start card!)
  private camGoalPos = new THREE.Vector3(1.6, 0.35, 10.2);
  private camGoalTarget = new THREE.Vector3(-1.1, 0.05, 0.15);
  private targetFov = 36;
  private activePreset: CameraPresetId = "buccal";
  private isActivelyCutting = false;
  private breathAmp = 1.0;
  private isTweeningCam = false;
  private winceAmt = 0;
  private resizeObserver: ResizeObserver | null = null;

  // Smoothly damped tool pose (never snapping to noisy per-triangle normals!)
  private toolTargetPos = new THREE.Vector3();
  private toolTargetQuat = new THREE.Quaternion();
  private toolHasPose = false;

  private activeCase: DentalCase | null = null;
  private activeLandmark: ToothLandmark | null = null;
  private activeJawMesh: THREE.Mesh | null = null;
  private raycaster = new THREE.Raycaster();
  private ndc = new THREE.Vector2();
  private rafId = 0;
  private clock = new THREE.Clock();

  constructor(container: HTMLElement) {
    this.container = container;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b131c);
    this.scene.fog = new THREE.FogExp2(0x0b131c, 0.032);

    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(36, w / h, 0.04, 80);
    this.camera.position.set(1.6, 0.35, 10.2);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.style.height = "100%";
    this.renderer.domElement.style.display = "block";
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    const env = buildClinicEnvironment(this.renderer);
    this.scene.environment = env;
    const lights = addClinicLights(this.scene);
    this.lampLight = lights.lampLight;
    this.cureLight = lights.cureLight;

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 1.05;
    this.controls.maxDistance = 14.0;
    this.controls.maxPolarAngle = Math.PI * 0.88;
    this.controls.minPolarAngle = Math.PI * 0.12;
    this.controls.addEventListener("start", () => {
      this.isTweeningCam = false;
    });

    this.scene.add(this.mouthRoot);
    this.buildOralBackdrop();
    this.buildToolModels();
    this.scene.add(this.toolGroup);

    // Particle pool (water mist & dentin/enamel dust)
    const maxP = 90;
    this.particlePositions = new Float32Array(maxP * 3);
    this.particleColors = new Float32Array(maxP * 3);
    for (let i = 0; i < maxP; i++) {
      this.particlePositions[i * 3 + 1] = -999;
      this.particleMeta.push({ vel: new THREE.Vector3(), life: 0, maxLife: 1 });
    }
    const pGeom = new THREE.BufferGeometry();
    pGeom.setAttribute("position", new THREE.BufferAttribute(this.particlePositions, 3));
    pGeom.setAttribute("color", new THREE.BufferAttribute(this.particleColors, 3));
    const pMat = new THREE.PointsMaterial({
      size: 0.09,
      vertexColors: true,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    this.particlePoints = new THREE.Points(pGeom, pMat);
    this.scene.add(this.particlePoints);

    this.controls.target.set(-1.1, 0.05, 0.15);
    this.controls.update();

    window.addEventListener("resize", this.handleResize);
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.handleResize());
      this.resizeObserver.observe(this.container);
    }
    this.startLoop();
  }

  public async loadAssets(): Promise<MouthLandmarksFile> {
    const metaResp = await fetch("./assets/mouth_landmarks.json");
    const meta = (await metaResp.json()) as MouthLandmarksFile;
    this.landmarksData = meta;

    const texLoader = new THREE.TextureLoader();
    const loadTex = (url: string, isSRGB: boolean) => {
      const t = texLoader.load(url);
      t.wrapS = THREE.RepeatWrapping;
      t.wrapT = THREE.RepeatWrapping;
      if (isSRGB) t.colorSpace = THREE.SRGBColorSpace;
      return t;
    };
    const enamelNorm = loadTex("./assets/textures/enamel/normal.webp", false);
    const gingivaNorm = loadTex("./assets/textures/gingiva/normal.webp", false);

    // Custom clinical PBR shader reading baked COLOR_0:
    //   R = smooth scalloped enamel/gingiva mask
    //   G = real optical fissure & sulcus AO
    //   B = cervical-to-incisal warmth gradient
    const scanMat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      roughness: 0.13,
      metalness: 0.0,
      clearcoat: 0.96,
      clearcoatRoughness: 0.042,
      reflectivity: 0.92,
      normalMap: enamelNorm,
      normalScale: new THREE.Vector2(0.14, 0.14),
      vertexColors: false,
      side: THREE.DoubleSide,
    });
    scanMat.userData.uGingivaNorm = { value: gingivaNorm };
    scanMat.onBeforeCompile = (shader) => {
      shader.uniforms.uGingivaNorm = scanMat.userData.uGingivaNorm;
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          `#include <common>
           attribute vec4 color;
           varying vec4 vScanMask;
           varying vec2 vScanUv;`
        )
        .replace(
          "#include <begin_vertex>",
          `#include <begin_vertex>
           vScanMask = color;
           vScanUv = uv;`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
           varying vec4 vScanMask;
           varying vec2 vScanUv;
           uniform sampler2D uGingivaNorm;`
        )
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
           float enamelMask = clamp(vScanMask.r, 0.0, 1.0);
           float fissureAO = clamp(vScanMask.g, 0.28, 1.0);
           float cervInc = clamp(vScanMask.b, 0.0, 1.0);

           // Smooth porcelain-ivory enamel (warm A3 cervical -> bright A1 incisal/cusp)
           vec3 enamelCerv = vec3(0.85, 0.78, 0.63);
           vec3 enamelTip = vec3(0.95, 0.93, 0.89);
           vec3 enamelCol = mix(enamelCerv, enamelTip, smoothstep(0.06, 0.86, cervInc));

           // Warm ochre occlusion strictly deep inside real fissures/embrasures (NO blue-grey rings!)
           float grooveDark = (1.0 - fissureAO);
           vec3 fissureTint = vec3(0.56, 0.44, 0.30);
           enamelCol = mix(enamelCol, fissureTint, clamp(grooveDark * 0.56, 0.0, 0.44));

           // Soft healthy coral-pink wet gingiva with subtle orange-peel stipple & rolled margin blush
           vec3 gTex = texture2D(uGingivaNorm, vScanUv * 2.2).rgb;
           float stipple = clamp((gTex.r - 0.5) * 0.10 + (gTex.g - 0.5) * 0.08, -0.045, 0.045);
           vec3 gingivaBase = vec3(0.79, 0.43, 0.45);
           vec3 gingivaMargin = vec3(0.87, 0.53, 0.54);
           float gRoll = smoothstep(0.08, 0.46, enamelMask);
           vec3 gingivaCol = mix(gingivaBase, gingivaMargin, gRoll) * (0.84 + 0.16 * fissureAO + stipple);

           // Crisp, silky scalloped CEJ transition hugging the real gingival sulcus
           float cejEdge = smoothstep(0.42, 0.58, enamelMask);
           diffuseColor.rgb = mix(gingivaCol, enamelCol, cejEdge);`
        )
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
           float eMaskR = clamp(vScanMask.r, 0.0, 1.0);
           roughnessFactor = mix(0.24, 0.09, smoothstep(0.42, 0.58, eMaskR));`
        );
    };

    const draco = new DRACOLoader();
    draco.setDecoderPath("./draco/");
    const loader = new GLTFLoader();
    loader.setDRACOLoader(draco);

    const gltf = await loader.loadAsync(meta.model);
    gltf.scene.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.material = scanMat;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        const n = mesh.name || obj.parent?.name || "";
        if (n.includes("UpperJaw")) {
          this.upperJaw = mesh;
        } else if (n.includes("LowerJaw")) {
          this.lowerJaw = mesh;
        }
      }
    });
    console.info("[DentalShift] Loaded mouth meshes:", {
      upper: this.upperJaw?.name ?? null,
      lower: this.lowerJaw?.name ?? null,
    });

    if (this.upperJaw) {
      this.mouthRoot.add(this.upperJaw);
    }
    if (this.lowerJaw) {
      // Mount LowerJaw cleanly at TMJ pivot
      this.lowerJawPivot.position.set(meta.tmjPivot[0], meta.tmjPivot[1], meta.tmjPivot[2]);
      this.lowerJaw.position.set(0, 0, 0);
      this.lowerBaseRotX = meta.recommendedOpenAngleRad || 0;
      this.lowerJawPivot.rotation.x = this.lowerBaseRotX;
      this.lowerJawPivot.add(this.lowerJaw);
      this.buildRestingTongue(meta.tmjPivot);
      this.mouthRoot.add(this.lowerJawPivot);

      // Load Ahmet Başaran's surgically extracted edentulous lower jaw (36 & 46 removed!)
      try {
        const ahmetGltf = await loader.loadAsync("./assets/models/lower_jaw_ahmet.glb");
        ahmetGltf.scene.traverse((obj) => {
          if ((obj as THREE.Mesh).isMesh) {
            const m = obj as THREE.Mesh;
            m.material = scanMat;
            m.castShadow = true;
            m.receiveShadow = true;
            m.position.set(0, 0, 0);
            m.visible = false;
            this.lowerJawAhmet = m;
            this.lowerJawPivot.add(m);
          }
        });
        this.buildAhmetEdentulousRidges(meta.tmjPivot);
        this.ahmetRidgesGroup.visible = false;
        this.lowerJawPivot.add(this.ahmetRidgesGroup);
      } catch (err) {
        console.warn("[DentistCivanim] Could not load lower_jaw_ahmet.glb:", err);
      }
    }

    this.mouthRoot.updateMatrixWorld(true);
    return meta;
  }

  /**
   * Builds a clean, NATURAL, FLAT RESTING tongue following the exact ~33° downward slope
   * of LowerJaw with generous lingual clearance behind every tooth (ZERO clipping!).
   */
  private buildRestingTongue(tmjPivot: [number, number, number]): void {
    const geom = new THREE.SphereGeometry(1.0, 40, 24);
    const pos = geom.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const xUnit = pos.getX(i);
      const yUnit = pos.getY(i);
      const zUnit = pos.getZ(i); // -1 back, +1 anterior tip

      // Span strictly from posterior base (-1.92) to rounded tip (+0.72), well behind incisor lingual wall (+0.85)
      const zWorld = -0.60 + zUnit * 1.32;
      const t = Math.max(0, Math.min(1, (zWorld + 1.92) / 2.64)); // 0 back -> 1 tip

      // Arch-matched half-width staying well inside molars, premolars, canines & incisors
      const halfW = 1.24 * (1.0 - 0.62 * t * t);
      const xWorld = xUnit * halfW;

      // Exact mandibular floor slope: Y_floor(z) ≈ -2.30 - 0.64 * z
      const yCenter = -2.30 - 0.64 * zWorld;
      let yOff: number;
      if (yUnit > 0) {
        yOff = yUnit * (0.24 * (1.0 - 0.35 * t)) - 0.04 * Math.exp(-(xWorld * xWorld) / 0.12);
      } else {
        yOff = yUnit * 0.26;
      }

      pos.setXYZ(
        i,
        xWorld - tmjPivot[0],
        yCenter + yOff - tmjPivot[1],
        zWorld - tmjPivot[2]
      );
    }
    geom.computeVertexNormals();

    const mat = new THREE.MeshPhysicalMaterial({
      color: 0xc26870,
      roughness: 0.46,
      clearcoat: 0.35,
      clearcoatRoughness: 0.22,
      metalness: 0.0,
    });
    const tongue = new THREE.Mesh(geom, mat);
    tongue.name = "resting_tongue";
    tongue.position.set(0, 0, 0);
    tongue.receiveShadow = true;
    this.lowerJawPivot.add(tongue);
  }

  /**
   * Builds smooth, watertight procedural coral-pink healed alveolar ridges and
   * rounded enamel proximal wall seals for Ahmet Başaran's extracted 46 & 36 sites
   * (zero non-manifold fan stripes, zero white enamel bleed, zero holes).
   */
  private buildAhmetEdentulousRidges(tmjPivot: [number, number, number]): void {
    this.ahmetRidgesGroup.clear();
    const gingivaMat = new THREE.MeshPhysicalMaterial({
      color: 0xcc7276,
      roughness: 0.24,
      clearcoat: 0.88,
      clearcoatRoughness: 0.08,
      metalness: 0.0,
    });
    const enamelSealMat = new THREE.MeshPhysicalMaterial({
      color: 0xe7e2d7,
      roughness: 0.22,
      clearcoat: 0.65,
      clearcoatRoughness: 0.12,
      metalness: 0.0,
    });

    const sites = [
      {
        name: "ahmet_ridge_46",
        zStart: -0.94,
        zEnd: 0.06,
        xAtZ: (z: number) => -2.02 + 0.30 * (z + 0.42),
        yCrestAtZ: (z: number) => -1.70 - 0.68 * z,
      },
      {
        name: "ahmet_ridge_36",
        zStart: -1.02,
        zEnd: 0.02,
        xAtZ: (z: number) => 2.05 - 0.30 * (z + 0.48),
        yCrestAtZ: (z: number) => -1.72 - 0.66 * z,
      },
    ];

    for (const s of sites) {
      const zMid = 0.5 * (s.zStart + s.zEnd);
      const zHalf = 0.5 * (s.zEnd - s.zStart);
      const geom = new THREE.SphereGeometry(1.0, 36, 24);
      const pos = geom.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const xUnit = pos.getX(i);
        const yUnit = pos.getY(i);
        const zUnit = pos.getZ(i);
        const zWorld = zMid + zUnit * zHalf;
        const taper = Math.sqrt(Math.max(0.28, 1.0 - zUnit * zUnit * 0.48));
        const halfW = 0.54 * taper;
        const xWorld = s.xAtZ(zWorld) + xUnit * halfW;
        const yOff = yUnit >= 0 ? Math.pow(yUnit, 0.70) * 0.16 * taper : yUnit * 0.85;
        const yWorld = s.yCrestAtZ(zWorld) + yOff;
        pos.setXYZ(
          i,
          xWorld - tmjPivot[0],
          yWorld - tmjPivot[1],
          zWorld - tmjPivot[2]
        );
      }
      geom.computeVertexNormals();
      const ridge = new THREE.Mesh(geom, gingivaMat);
      ridge.name = s.name;
      ridge.castShadow = true;
      ridge.receiveShadow = true;
      this.ahmetRidgesGroup.add(ridge);
    }

    const seals: Array<{ name: string; pos: [number, number, number]; radii: [number, number, number] }> = [
      { name: "ahmet_seal_47", pos: [-2.22, -1.16, -0.83], radii: [0.46, 0.34, 0.08] },
      { name: "ahmet_seal_37", pos: [2.24, -1.15, -0.94], radii: [0.46, 0.34, 0.08] },
    ];
    for (const seal of seals) {
      const sg = new THREE.SphereGeometry(1.0, 20, 16);
      sg.scale(seal.radii[0], seal.radii[1], seal.radii[2]);
      const sm = new THREE.Mesh(sg, enamelSealMat);
      sm.name = seal.name;
      sm.position.set(
        seal.pos[0] - tmjPivot[0],
        seal.pos[1] - tmjPivot[1],
        seal.pos[2] - tmjPivot[2]
      );
      sm.castShadow = true;
      sm.receiveShadow = true;
      this.ahmetRidgesGroup.add(sm);
    }
  }

  /** Subtle warm intraoral fill light (dark clinic studio backdrop replaces artificial maroon spheres). */
  private buildOralBackdrop(): void {
    const oralFill = new THREE.PointLight(0xffbfb8, 3.6, 9.5, 1.4);
    oralFill.position.set(0, 0.15, 0.8);
    this.mouthRoot.add(oralFill);
  }

  /** Lightweight miniature PBR 3D clinical instruments pivoted strictly at their working tip (0,0,0).
   *  Handles sweep laterally toward the cheek (+X, slight +Y) perpendicular to the camera ray
   *  so instruments NEVER collide with or clip the camera near-plane! */
  private buildToolModels(): void {
    const steel = new THREE.MeshStandardMaterial({ color: 0xdce2e8, metalness: 0.92, roughness: 0.16 });
    const diamond = new THREE.MeshStandardMaterial({ color: 0x8e98a4, metalness: 0.72, roughness: 0.55 });
    const blueBody = new THREE.MeshStandardMaterial({ color: 0x1a74d4, metalness: 0.25, roughness: 0.3 });
    const redRing = new THREE.MeshStandardMaterial({ color: 0xe03238, metalness: 0.2, roughness: 0.28 });
    const darkBody = new THREE.MeshStandardMaterial({ color: 0x18212b, metalness: 0.3, roughness: 0.32 });
    const ledTip = new THREE.MeshBasicMaterial({ color: 0x3b8bff });
    const dyeMat = new THREE.MeshStandardMaterial({ color: 0xe62092, roughness: 0.55 });

    const makeHandpiece = (isHighSpeed: boolean) => {
      const g = new THREE.Group();
      const bur = new THREE.Mesh(
        isHighSpeed
          ? new THREE.CylinderGeometry(0.015, 0.022, 0.25, 16)
          : new THREE.SphereGeometry(0.028, 14, 12),
        isHighSpeed ? diamond : steel
      );
      bur.position.y = isHighSpeed ? 0.125 : 0.028;
      bur.name = "spinning_bur";
      g.add(bur);
      if (!isHighSpeed) {
        const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.21, 12), steel);
        shaft.position.y = 0.13;
        g.add(shaft);
      }
      const head = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.068, 0.16, 24), isHighSpeed ? steel : blueBody);
      head.position.y = 0.27;
      g.add(head);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.068, 0.028, 24), isHighSpeed ? steel : blueBody);
      cap.position.y = 0.364;
      g.add(cap);
      const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.038, 1.32, 18), isHighSpeed ? steel : blueBody);
      neck.rotation.z = -Math.PI * 0.44;
      neck.position.set(0.68, 0.37, 0.0);
      g.add(neck);
      const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.056, 0.08, 18), isHighSpeed ? redRing : blueBody);
      ring.rotation.z = -Math.PI * 0.44;
      ring.position.set(1.15, 0.46, 0.0);
      g.add(ring);
      const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.056, 0.9, 18), isHighSpeed ? steel : blueBody);
      handle.rotation.z = -Math.PI * 0.46;
      handle.position.set(1.58, 0.53, 0.0);
      g.add(handle);
      return g;
    };

    const makeWand = (tipMat: THREE.Material, tipR: number, len = 1.55) => {
      const g = new THREE.Group();
      const tip = new THREE.Mesh(new THREE.ConeGeometry(tipR * 0.72, 0.19, 12), tipMat);
      tip.rotation.x = Math.PI;
      tip.position.y = 0.095;
      g.add(tip);
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.036, len, 14), steel);
      shaft.rotation.z = -Math.PI * 0.40;
      shaft.position.set(0.70, 0.41, 0.0);
      g.add(shaft);
      return g;
    };

    const makeCuringLight = () => {
      const g = new THREE.Group();
      const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.072, 0.22, 18), ledTip);
      tip.position.y = 0.11;
      g.add(tip);
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.088, 1.35, 18), darkBody);
      body.rotation.z = -Math.PI * 0.42;
      body.position.set(0.66, 0.39, 0.0);
      g.add(body);
      return g;
    };

    this.toolMeshes.set("fissure_bur", makeHandpiece(true));
    this.toolMeshes.set("round_bur", makeHandpiece(false));
    this.toolMeshes.set("explorer", makeWand(steel, 0.025));
    this.toolMeshes.set("cold", makeWand(new THREE.MeshStandardMaterial({ color: 0x6cd8ff, roughness: 0.2 }), 0.055));
    this.toolMeshes.set("percussion", makeWand(steel, 0.11));
    this.toolMeshes.set("caries_dye", makeWand(dyeMat, 0.05));
    this.toolMeshes.set("etch_bond", makeWand(new THREE.MeshStandardMaterial({ color: 0x2682ff, roughness: 0.2 }), 0.045));
    this.toolMeshes.set("composite", makeWand(new THREE.MeshStandardMaterial({ color: 0xe6dbc0, roughness: 0.22 }), 0.065));
    this.toolMeshes.set("curing_light", makeCuringLight());
    this.toolMeshes.set("articulating_paper", makeWand(new THREE.MeshStandardMaterial({ color: 0x2a5be0, roughness: 0.7 }), 0.08));
    this.toolMeshes.set("endo_kfile", makeWand(redRing, 0.02, 1.1));
    this.toolMeshes.set("endo_irrigate", makeWand(new THREE.MeshStandardMaterial({ color: 0x46d8ff, roughness: 0.2 }), 0.032, 1.25));
    this.toolMeshes.set("gutta_percha", makeWand(new THREE.MeshStandardMaterial({ color: 0xe8744a, roughness: 0.24 }), 0.036, 1.2));

    for (const m of this.toolMeshes.values()) {
      m.visible = false;
      this.toolGroup.add(m);
    }
    this.toolGroup.visible = false;
  }

  public activateCase(c: DentalCase): void {
    this.activeCase = c;
    if (!this.landmarksData) return;

    // Restore any prior cavity recess BEFORE swapping jaw mesh
    this.cavity.restoreHostJaw();
    const isEdentulous = Boolean(c.missingLowerFirstMolars && this.lowerJawAhmet);
    if (this.lowerJaw) this.lowerJaw.visible = !isEdentulous;
    if (this.lowerJawAhmet) this.lowerJawAhmet.visible = isEdentulous;
    this.ahmetRidgesGroup.visible = isEdentulous;

    const lm = this.landmarksData.landmarks[c.toothFamily];
    this.activeLandmark = lm;
    const isUpper = lm.jaw === "UpperJaw";
    this.activeJawMesh = isUpper ? this.upperJaw : (isEdentulous ? this.lowerJawAhmet : this.lowerJaw);

    if (this.activeJawMesh) {
      // Attach cavity patch directly inside the active jaw so it tracks any jaw motion!
      const center = new THREE.Vector3(...lm.position);
      const normal = new THREE.Vector3(...lm.normal);
      const tangent = new THREE.Vector3(...lm.tangent);
      const bitangent = new THREE.Vector3(...lm.bitangent);
      if (!isUpper) {
        // Convert world closed landmark -> LowerJaw local coords (shifted by tmjPivot)
        center.sub(new THREE.Vector3(...this.landmarksData.tmjPivot));
      }
      this.cavity.group.removeFromParent();
      this.activeJawMesh.add(this.cavity.group);
      this.cavity.configureForCase(c, this.activeJawMesh, center, normal, tangent, bitangent, lm.patchRadius);
    }

    this.setCameraPreset("buccal");
  }

  public setCutting(active: boolean): void {
    this.isActivelyCutting = active;
  }

  public setCameraPreset(preset: CameraPresetId): void {
    this.activePreset = preset;
    this.targetFov = preset === "loupe" ? 30 : 36;

    if (!this.activeLandmark || !this.activeJawMesh) {
      this.camGoalPos.set(0.4, 0.2, 8.8);
      this.camGoalTarget.set(0, 0.1, 0.2);
      this.isTweeningCam = true;
      return;
    }

    this.mouthRoot.updateMatrixWorld(true);
    const isUpper = this.activeLandmark.jaw === "UpperJaw";
    const localC = new THREE.Vector3(...this.activeLandmark.position);
    if (!isUpper && this.landmarksData) {
      localC.sub(new THREE.Vector3(...this.landmarksData.tmjPivot));
    }
    const worldC = localC.clone().applyMatrix4(this.activeJawMesh.matrixWorld);
    const worldN = new THREE.Vector3(...this.activeLandmark.normal)
      .transformDirection(this.activeJawMesh.matrixWorld)
      .normalize();

    const sideSign = worldC.x >= 0 ? 1 : -1;
    if (preset === "occlusal") {
      this.camGoalPos.copy(worldC).addScaledVector(worldN, 2.75).add(new THREE.Vector3(sideSign * 0.35, 0.0, 1.35));
      this.camGoalTarget.copy(worldC);
    } else if (preset === "buccal") {
      // Clinical chair overview framing BOTH arches + flat resting tongue comfortably inside cockpit!
      const isPortrait = this.camera.aspect < 0.85;
      this.camGoalPos.set(worldC.x * 0.38 + sideSign * 0.55, isUpper ? 0.35 : -0.2, isPortrait ? 13.8 : 11.2);
      this.camGoalTarget.set(worldC.x * 0.22, 0.0, 0.05);
    } else if (preset === "proximal") {
      this.camGoalPos.copy(worldC).addScaledVector(worldN, 2.05).add(new THREE.Vector3(sideSign * 1.9, isUpper ? -0.35 : 0.35, 1.45));
      this.camGoalTarget.copy(worldC);
    } else {
      // Loupe macro close-up (strictly > minDistance=1.05 with telephoto FOV=30 => ZERO camera hopping!)
      this.camGoalPos.copy(worldC).addScaledVector(worldN, 2.25).add(new THREE.Vector3(sideSign * 0.14, 0.0, 0.32));
      this.camGoalTarget.copy(worldC);
    }
    this.isTweeningCam = true;
  }

  public triggerPainWince(): void {
    this.winceAmt = 1.0;
  }

  /**
   * Raycast a screen coordinate onto the active 3D cavity patch.
   */
  public applyToolAtClientPoint(
    clientX: number,
    clientY: number,
    tool: ToolId,
    dt: number,
    anesthesiaOk: boolean
  ): { result: CavityTickResult; hitWorld: THREE.Vector3 | null; hitToothOnly: boolean } {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.ndc, this.camera);

    const hits = this.raycaster.intersectObject(this.cavity.mesh, false);
    if (hits.length > 0 && hits[0].uv) {
      const uv = hits[0].uv;
      const hitWorld = hits[0].point.clone();
      const result = this.cavity.applyToolAtUV(tool, uv.x, 1.0 - uv.y, dt, anesthesiaOk);
      this.positionActiveTool(tool, hitWorld, true);

      if (result.particlePos && this.activeJawMesh && (tool === "fissure_bur" || tool === "round_bur")) {
        const pw = result.particlePos.clone().applyMatrix4(this.activeJawMesh.matrixWorld);
        this.spawnParticles(pw, result.particleColor, tool === "fissure_bur" ? 4 : 2);
      }

      if (tool === "curing_light") {
        this.cureLight.intensity = 18;
        this.cureLight.position.copy(hitWorld).add(new THREE.Vector3(0, 0.35, 0.35));
      } else {
        this.cureLight.intensity = 0;
      }

      return { result, hitWorld, hitToothOnly: false };
    }

    // Missed patch — reset continuous stroke so next re-entry doesn't draw a jump line
    this.cavity.resetStroke();
    this.cureLight.intensity = 0;
    const jawHits = this.activeJawMesh ? this.raycaster.intersectObject(this.activeJawMesh, false) : [];
    return {
      result: {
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
      },
      hitWorld: jawHits.length > 0 ? jawHits[0].point.clone() : null,
      hitToothOnly: jawHits.length > 0,
    };
  }

  public hideTool(): void {
    this.toolGroup.visible = false;
    this.toolHasPose = false;
    this.cureLight.intensity = 0;
  }

  private positionActiveTool(tool: ToolId, worldPt: THREE.Vector3, spin: boolean): void {
    this.toolGroup.visible = true;
    for (const [k, m] of this.toolMeshes.entries()) {
      m.visible = k === tool;
    }
    // Use stable unified crown drillNormal (NEVER noisy per-triangle face normal!)
    const localN = this.cavity.getDrillNormal();
    const nWorld = this.activeJawMesh
      ? localN.transformDirection(this.activeJawMesh.matrixWorld).normalize()
      : localN.normalize();
    this.toolTargetPos.copy(worldPt);
    this.toolTargetQuat.setFromUnitVectors(new THREE.Vector3(0, 1, 0), nWorld);
    if (!this.toolHasPose) {
      this.toolGroup.position.copy(this.toolTargetPos);
      this.toolGroup.quaternion.copy(this.toolTargetQuat);
      this.toolHasPose = true;
    }

    if (spin && (tool === "fissure_bur" || tool === "round_bur")) {
      const m = this.toolMeshes.get(tool);
      const bur = m?.getObjectByName("spinning_bur");
      if (bur) bur.rotation.y += 0.85;
    }
  }

  private spawnParticles(origin: THREE.Vector3, hexColor: number, count: number): void {
    const col = new THREE.Color(hexColor);
    let spawned = 0;
    for (let i = 0; i < this.particleMeta.length && spawned < count; i++) {
      const pm = this.particleMeta[i];
      if (pm.life <= 0) {
        pm.life = 0.28 + Math.random() * 0.24;
        pm.maxLife = pm.life;
        pm.vel.set(
          (Math.random() - 0.5) * 1.4,
          0.6 + Math.random() * 1.2,
          (Math.random() - 0.5) * 1.4
        );
        this.particlePositions[i * 3] = origin.x;
        this.particlePositions[i * 3 + 1] = origin.y;
        this.particlePositions[i * 3 + 2] = origin.z;
        // Blend white water mist + tooth dust
        const mist = Math.random() > 0.55;
        this.particleColors[i * 3] = mist ? 0.88 : col.r;
        this.particleColors[i * 3 + 1] = mist ? 0.96 : col.g;
        this.particleColors[i * 3 + 2] = mist ? 1.0 : col.b;
        spawned++;
      }
    }
  }

  private handleResize = (): void => {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  private startLoop(): void {
    const tick = () => {
      this.rafId = requestAnimationFrame(tick);
      const dt = Math.min(0.05, this.clock.getDelta());

      // Smooth spring camera preset lerp
      if (this.isTweeningCam) {
        const k = 1.0 - Math.exp(-dt * 6.5);
        this.camera.position.lerp(this.camGoalPos, k);
        this.controls.target.lerp(this.camGoalTarget, k);
        if (
          this.camera.position.distanceTo(this.camGoalPos) < 0.02 &&
          this.controls.target.distanceTo(this.camGoalTarget) < 0.02
        ) {
          this.camera.position.copy(this.camGoalPos);
          this.controls.target.copy(this.camGoalTarget);
          this.isTweeningCam = false;
        }
      }

      // Smooth telephoto FOV transition for Loupe macro view
      if (Math.abs(this.camera.fov - this.targetFov) > 0.02) {
        this.camera.fov += (this.targetFov - this.camera.fov) * (1.0 - Math.exp(-dt * 7.5));
        this.camera.updateProjectionMatrix();
      } else if (this.camera.fov !== this.targetFov) {
        this.camera.fov = this.targetFov;
        this.camera.updateProjectionMatrix();
      }

      // Smoothly damp tool pose toward target crown position/orientation
      if (this.toolGroup.visible && this.toolHasPose) {
        const tk = 1.0 - Math.exp(-dt * 22);
        this.toolGroup.position.lerp(this.toolTargetPos, tk);
        this.toolGroup.quaternion.slerp(this.toolTargetQuat, tk);
      }

      // Stabilize living patient breathing smoothly to 0 in working views / while cutting
      const stabilize = this.activePreset === "occlusal" || this.activePreset === "loupe" || this.isActivelyCutting;
      const goalBreath = stabilize ? 0.0 : 1.0;
      this.breathAmp += (goalBreath - this.breathAmp) * (1.0 - Math.exp(-dt * 6.0));

      const t = performance.now() * 0.001;
      const breath = Math.sin(t * 1.4) * 0.012 * this.breathAmp;
      if (this.winceAmt > 0.005) {
        this.winceAmt *= Math.exp(-dt * 5.0);
      } else {
        this.winceAmt = 0;
      }
      const winceShake = this.winceAmt * Math.sin(t * 44) * 0.014;
      this.lowerJawPivot.rotation.x = this.lowerBaseRotX + breath - this.winceAmt * 0.035;
      this.mouthRoot.position.y = Math.sin(t * 1.4) * 0.02 * this.breathAmp + winceShake * 0.4;
      this.mouthRoot.rotation.y = winceShake;

      // Keep dental lamp gently tracking camera for wet enamel specular shimmer
      this.lampLight.position.lerp(
        new THREE.Vector3(this.camera.position.x + 1.2, this.camera.position.y + 3.2, this.camera.position.z + 2.0),
        0.12
      );

      // Update water mist & debris particles
      for (let i = 0; i < this.particleMeta.length; i++) {
        const pm = this.particleMeta[i];
        if (pm.life > 0) {
          pm.life -= dt;
          if (pm.life <= 0) {
            this.particlePositions[i * 3 + 1] = -999;
          } else {
            pm.vel.y -= 2.6 * dt;
            this.particlePositions[i * 3] += pm.vel.x * dt;
            this.particlePositions[i * 3 + 1] += pm.vel.y * dt;
            this.particlePositions[i * 3 + 2] += pm.vel.z * dt;
          }
        }
      }
      (this.particlePoints.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;

      this.cavity.syncToGPU();
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    };
    tick();
  }

  public dispose(): void {
    cancelAnimationFrame(this.rafId);
    window.removeEventListener("resize", this.handleResize);
    this.resizeObserver?.disconnect();
    this.controls.dispose();
    this.renderer.dispose();
  }
}
