import * as THREE from "three";

/**
 * Generates a high-contrast clinical PMREM environment map mimicking a real
 * scialytic dental operating lamp overhead, cool clinic ceiling panels, and
 * warm oral-cavity bounce underneath — giving wet tooth enamel & gingiva crisp speculars.
 */
export function buildClinicEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const w = 512;
  const h = 256;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;

  // Base clinical room gradient (cool upper -> neutral slate -> warm oral cavity bounce below)
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0.0, "#dce8f7");
  bg.addColorStop(0.32, "#6c859e");
  bg.addColorStop(0.55, "#23303d");
  bg.addColorStop(0.78, "#2b1918");
  bg.addColorStop(1.0, "#1d1010");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Scialytic overhead circular dental lamp (crisp HDR-like specular hotspot)
  const lampX = w * 0.56;
  const lampY = h * 0.16;
  const lampGrad = ctx.createRadialGradient(lampX, lampY, 4, lampX, lampY, 64);
  lampGrad.addColorStop(0.0, "rgba(255, 253, 244, 1.0)");
  lampGrad.addColorStop(0.38, "rgba(255, 248, 232, 0.92)");
  lampGrad.addColorStop(0.68, "rgba(215, 232, 252, 0.35)");
  lampGrad.addColorStop(1.0, "rgba(215, 232, 252, 0.0)");
  ctx.fillStyle = lampGrad;
  ctx.beginPath();
  ctx.arc(lampX, lampY, 64, 0, Math.PI * 2);
  ctx.fill();

  // Secondary clinical LED softbox strip on patient-left
  ctx.fillStyle = "rgba(218, 236, 255, 0.65)";
  ctx.fillRect(w * 0.14, h * 0.18, w * 0.22, h * 0.08);
  ctx.fillRect(w * 0.72, h * 0.24, w * 0.16, h * 0.06);

  const tex = new THREE.CanvasTexture(canvas);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const envRT = pmrem.fromEquirectangular(tex);
  tex.dispose();
  pmrem.dispose();
  return envRT.texture;
}

export function addClinicLights(scene: THREE.Scene): { lampLight: THREE.SpotLight; cureLight: THREE.PointLight } {
  const hemi = new THREE.HemisphereLight(0xd9e9ff, 0x4b2b28, 0.78);
  scene.add(hemi);

  // Scialytic dental operating lamp
  const lampLight = new THREE.SpotLight(0xfffaf0, 52, 28, Math.PI * 0.28, 0.42, 1.35);
  lampLight.position.set(1.6, 5.2, 6.2);
  lampLight.target.position.set(0, -0.1, 0.2);
  lampLight.castShadow = true;
  lampLight.shadow.mapSize.set(1024, 1024);
  lampLight.shadow.bias = -0.0005;
  scene.add(lampLight, lampLight.target);

  // Cool clinical rim light separating glossy tooth cusps
  const rim = new THREE.DirectionalLight(0xaad0ff, 1.05);
  rim.position.set(-5.0, 2.5, -4.5);
  scene.add(rim);

  // Subtle warm anterior oral fill
  const fill = new THREE.DirectionalLight(0xffdfd3, 0.65);
  fill.position.set(-2.5, -1.5, 5.5);
  scene.add(fill);

  // Dynamic blue LED curing light (0 intensity unless active)
  const cureLight = new THREE.PointLight(0x2876ff, 0, 5.5, 1.5);
  scene.add(cureLight);

  return { lampLight, cureLight };
}
