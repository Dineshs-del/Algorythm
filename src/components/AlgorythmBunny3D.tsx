import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { AvatarMood } from '../../shared/types.ts';

interface AlgorythmBunny3DProps {
  mood: AvatarMood;
  resetSignal?: number;
  className?: string;
}

function createMatteNoiseTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#EAEAEA';
    ctx.fillRect(0, 0, size, size);
    const img = ctx.getImageData(0, 0, size, size);
    let seed = 4219;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < img.data.length; i += 4) {
      const n = 224 + Math.floor((rand() - 0.5) * 26);
      img.data[i] = n;
      img.data[i + 1] = n;
      img.data[i + 2] = n;
      img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  return tex;
}

function createSoftShadowTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(
      size / 2,
      size / 2,
      size * 0.04,
      size / 2,
      size / 2,
      size * 0.48
    );
    grad.addColorStop(0.0, 'rgba(138, 72, 34, 0.34)');
    grad.addColorStop(0.45, 'rgba(155, 86, 46, 0.16)');
    grad.addColorStop(0.78, 'rgba(170, 102, 62, 0.04)');
    grad.addColorStop(1.0, 'rgba(170, 102, 62, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function buildDomeBodyGeometry(): THREE.LatheGeometry {
  // Smooth plush dome sitting squarely on y = 0 with gently rounded base edge.
  const pts: THREE.Vector2[] = [];
  const profile: Array<[number, number]> = [
    [0.0, 0.0],
    [0.42, 0.002],
    [0.68, 0.02],
    [0.86, 0.08],
    [0.98, 0.2],
    [1.02, 0.36],
    [0.99, 0.56],
    [0.92, 0.78],
    [0.8, 0.99],
    [0.64, 1.18],
    [0.44, 1.32],
    [0.22, 1.4],
    [0.0, 1.42],
  ];
  const curve = new THREE.SplineCurve(profile.map(([x, y]) => new THREE.Vector2(x, y)));
  const sampled = curve.getPoints(36);
  for (const p of sampled) {
    pts.push(new THREE.Vector2(Math.max(0, p.x), Math.max(0, p.y)));
  }
  const geom = new THREE.LatheGeometry(pts, 64);
  geom.computeVertexNormals();
  return geom;
}

function buildEarGeometry(): THREE.LatheGeometry {
  // Thick, plump rounded bunny ear with base anchored at y = 0 and soft rounded tip.
  const profile: Array<[number, number]> = [
    [0.0, 0.0],
    [0.145, 0.02],
    [0.195, 0.16],
    [0.225, 0.42],
    [0.23, 0.68],
    [0.205, 0.89],
    [0.15, 1.03],
    [0.075, 1.1],
    [0.0, 1.12],
  ];
  const curve = new THREE.SplineCurve(profile.map(([x, y]) => new THREE.Vector2(x, y)));
  const pts = curve.getPoints(28).map((p) => new THREE.Vector2(Math.max(0, p.x), Math.max(0, p.y)));
  const geom = new THREE.LatheGeometry(pts, 40);
  geom.computeVertexNormals();
  return geom;
}

const DEFAULT_CAM_POS = new THREE.Vector3(0.05, 1.45, 4.75);
const DEFAULT_TARGET = new THREE.Vector3(0.02, 0.92, 0);

export function AlgorythmBunny3D({ mood, resetSignal = 0, className = '' }: AlgorythmBunny3DProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const moodRef = useRef<AvatarMood>(mood);
  const controlsRef = useRef<OrbitControls | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const [webglError, setWebglError] = useState(false);

  useEffect(() => {
    moodRef.current = mood;
  }, [mood]);

  useEffect(() => {
    if (resetSignal > 0 && cameraRef.current && controlsRef.current) {
      cameraRef.current.position.copy(DEFAULT_CAM_POS);
      controlsRef.current.target.copy(DEFAULT_TARGET);
      controlsRef.current.update();
    }
  }, [resetSignal]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: 'high-performance',
        alpha: false,
      });
    } catch {
      setWebglError(true);
      return;
    }

    const gl = renderer.getContext();
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    const rendererStr = debugInfo ? String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL)) : '';
    const isSoftwareGl = /swiftshader|llvmpipe|software|mesa/i.test(rendererStr);

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.04;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isSoftwareGl ? 1.5 : 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setClearColor('#FBE9DA', 1);

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;
    renderer.setSize(width, height);
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#FBE9DA');
    scene.fog = new THREE.Fog('#FBE9DA', 8, 22);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envTarget = pmrem.fromScene(roomEnv, 0.04);
    scene.environment = envTarget.texture;
    scene.environmentIntensity = 0.72;

    const camera = new THREE.PerspectiveCamera(34, width / height, 0.1, 40);
    camera.position.copy(DEFAULT_CAM_POS);
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.copy(DEFAULT_TARGET);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.enablePan = false;
    controls.minDistance = 2.8;
    controls.maxDistance = 8.5;
    controls.minPolarAngle = Math.PI * 0.22;
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.update();
    controlsRef.current = controls;

    // Studio lighting: warm key + soft cream/peach hemisphere + subtle rim for ear contour
    const hemiLight = new THREE.HemisphereLight('#FFF8F1', '#E7BC9B', 0.92);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight('#FFF3E3', 1.75);
    keyLight.position.set(-2.6, 4.8, 3.8);
    if (!isSoftwareGl) {
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.near = 1.0;
      keyLight.shadow.camera.far = 14.0;
      keyLight.shadow.camera.left = -2.4;
      keyLight.shadow.camera.right = 2.4;
      keyLight.shadow.camera.top = 3.2;
      keyLight.shadow.camera.bottom = -1.6;
      keyLight.shadow.bias = -0.0005;
      keyLight.shadow.normalBias = 0.03;
    }
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight('#FFE4CE', 0.75);
    rimLight.position.set(3.8, 2.8, -2.5);
    scene.add(rimLight);

    // Subtle soft studio catchlight fill strictly for glossy black eyes
    const fillLight = new THREE.DirectionalLight('#FFFFFF', 0.35);
    fillLight.position.set(2.2, 2.4, 4.5);
    scene.add(fillLight);

    // Ground plane (blends smoothly into pale peach fog)
    const floorGeom = new THREE.PlaneGeometry(32, 32);
    const floorMat = new THREE.MeshStandardMaterial({
      color: '#F9E3D0',
      roughness: 0.97,
      metalness: 0.0,
    });
    const floorMesh = new THREE.Mesh(floorGeom, floorMat);
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.position.y = 0;
    floorMesh.receiveShadow = !isSoftwareGl;
    scene.add(floorMesh);

    // Contact shadow plane directly under y = 0 (scales/fades smoothly during hops)
    const shadowTex = createSoftShadowTexture();
    const shadowGeom = new THREE.PlaneGeometry(2.65, 2.2);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.95,
    });
    const shadowMesh = new THREE.Mesh(shadowGeom, shadowMat);
    shadowMesh.rotation.x = -Math.PI / 2;
    shadowMesh.position.set(0.05, 0.004, 0.04);
    scene.add(shadowMesh);

    // Procedural matte orange clay material
    const noiseTex = createMatteNoiseTexture();
    const bodyMat = new THREE.MeshPhysicalMaterial({
      color: '#F38236',
      roughness: 0.9,
      roughnessMap: noiseTex,
      metalness: 0.0,
      sheen: 0.38,
      sheenRoughness: 0.78,
      sheenColor: new THREE.Color('#FFCA9F'),
    });

    // Glossy black oval eye material (strong contrast against matte body)
    const eyeMat = new THREE.MeshPhysicalMaterial({
      color: '#0B0C10',
      roughness: 0.07,
      metalness: 0.04,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
    });

    // Composite Algorythm bunny group
    const bunnyRoot = new THREE.Group();
    scene.add(bunnyRoot);

    const bodyTilt = new THREE.Group();
    bunnyRoot.add(bodyTilt);

    const bodyGeom = buildDomeBodyGeometry();
    const bodyMesh = new THREE.Mesh(bodyGeom, bodyMat);
    bodyMesh.scale.set(1.06, 1.0, 0.95);
    bodyMesh.castShadow = !isSoftwareGl;
    bodyMesh.receiveShadow = !isSoftwareGl;
    bodyTilt.add(bodyMesh);

    // Two thick ears leaning cheerfully right (+x)
    const earGeom = buildEarGeometry();

    const leftEarPivot = new THREE.Group();
    leftEarPivot.position.set(-0.08, 1.18, -0.04);
    leftEarPivot.rotation.set(-0.06, 0.0, -0.34); // leans right
    const leftEarMesh = new THREE.Mesh(earGeom, bodyMat);
    leftEarMesh.scale.set(1.02, 1.06, 0.88);
    leftEarMesh.castShadow = !isSoftwareGl;
    leftEarMesh.receiveShadow = !isSoftwareGl;
    leftEarPivot.add(leftEarMesh);
    bodyTilt.add(leftEarPivot);

    const rightEarPivot = new THREE.Group();
    rightEarPivot.position.set(0.32, 1.1, -0.06);
    rightEarPivot.rotation.set(-0.1, 0.08, -0.62); // leans further right
    const rightEarMesh = new THREE.Mesh(earGeom, bodyMat);
    rightEarMesh.scale.set(1.08, 0.98, 0.88);
    rightEarMesh.castShadow = !isSoftwareGl;
    rightEarMesh.receiveShadow = !isSoftwareGl;
    rightEarPivot.add(rightEarMesh);
    bodyTilt.add(rightEarPivot);

    // Two glossy black oval eyes set left of centre, NO mouth
    const eyeGeom = new THREE.SphereGeometry(1, 32, 24);

    const leftEye = new THREE.Mesh(eyeGeom, eyeMat);
    leftEye.scale.set(0.085, 0.132, 0.065);
    leftEye.position.set(-0.4, 0.72, 0.845);
    leftEye.rotation.set(-0.14, -0.34, 0.0);
    bodyTilt.add(leftEye);

    const rightEye = new THREE.Mesh(eyeGeom, eyeMat);
    rightEye.scale.set(0.088, 0.136, 0.065);
    rightEye.position.set(-0.08, 0.73, 0.905);
    rightEye.rotation.set(-0.14, -0.08, 0.0);
    bodyTilt.add(rightEye);

    // Motion & damping state (zero allocations inside RAF loop)
    const prefersReducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    let rafId = 0;
    let elapsed = 0;
    let lastTime = performance.now();
    let solvedPhase = 0;
    let nudgePhase = 0;
    let blinkTimer = 2.6;
    let blinkAmount = 0;
    let prevMood: AvatarMood = moodRef.current;

    let curY = 0;
    let curScaleX = 1;
    let curScaleY = 1;
    let curScaleZ = 1;
    let curRotX = 0;
    let curRotY = 0;
    let curRotZ = 0;
    let curLeftEarZ = -0.34;
    let curRightEarZ = -0.62;
    let curLeftEarX = -0.06;
    let curRightEarX = -0.1;

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      cancelAnimationFrame(rafId);
      setWebglError(true);
    };
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost, false);

    const onResize = () => {
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      camera.aspect = w / Math.max(1, h);
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', onResize);

    const animate = (now: number) => {
      rafId = requestAnimationFrame(animate);
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;
      elapsed += prefersReducedMotion ? dt * 0.25 : dt;

      const activeMood = moodRef.current;
      if (activeMood !== prevMood) {
        if (activeMood === 'solved') solvedPhase = 0;
        if (activeMood === 'nudge') nudgePhase = 0;
        prevMood = activeMood;
      }

      // Natural subtle blinking
      blinkTimer -= dt;
      if (blinkTimer <= 0) {
        blinkTimer = 3.2 + ((Math.sin(elapsed * 1.7) + 1) * 1.2);
        blinkAmount = 1;
      }
      if (blinkAmount > 0) {
        blinkAmount = Math.max(0, blinkAmount - dt * 7.5);
      }
      const eyeOpenScale = 1 - Math.sin(blinkAmount * Math.PI) * 0.88;

      let targetY = 0;
      let targetSX = 1;
      let targetSY = 1;
      let targetSZ = 1;
      let targetRX = 0;
      let targetRY = 0;
      let targetRZ = 0;
      let targetLEZ = -0.34;
      let targetREZ = -0.62;
      let targetLEX = -0.06;
      let targetREX = -0.1;

      if (activeMood === 'waiting') {
        const breath = Math.sin(elapsed * 2.1);
        targetSY = 1 + breath * 0.028;
        targetSX = 1 - breath * 0.018;
        targetSZ = 1 - breath * 0.016;
        targetRZ = Math.sin(elapsed * 0.95) * 0.025;
        targetLEZ = -0.34 + Math.sin(elapsed * 1.6) * 0.035;
        targetREZ = -0.62 + Math.sin(elapsed * 1.6 + 0.5) * 0.04;
      } else if (activeMood === 'thinking') {
        const drift = Math.sin(elapsed * 1.35);
        targetY = 0.06 + Math.sin(elapsed * 1.8) * 0.035;
        targetRZ = 0.13 + drift * 0.03;
        targetRY = -0.14 + Math.cos(elapsed * 0.9) * 0.06;
        targetRX = -0.05;
        targetSY = 1.02 + Math.sin(elapsed * 1.8) * 0.02;
        targetSX = 0.99;
        targetSZ = 0.99;
        targetLEZ = -0.22 + Math.sin(elapsed * 1.1) * 0.06;
        targetREZ = -0.45 + Math.cos(elapsed * 1.1) * 0.07;
      } else if (activeMood === 'solved') {
        solvedPhase += dt * 4.4;
        const hopCycle = Math.sin(solvedPhase);
        const hopHeight = Math.max(0, hopCycle);
        targetY = Math.pow(hopHeight, 0.85) * 0.42;
        const squash = hopHeight > 0.02 ? 1 + hopHeight * 0.075 : 1 - Math.abs(Math.min(0, hopCycle)) * 0.095;
        targetSY = squash;
        targetSX = 1 / Math.sqrt(squash);
        targetSZ = 1 / Math.sqrt(squash);
        targetRZ = Math.sin(solvedPhase * 0.5) * 0.08;
        targetRY = Math.sin(solvedPhase * 0.5) * 0.12;
        targetLEZ = -0.24 + Math.sin(solvedPhase * 2.0) * 0.16;
        targetREZ = -0.48 + Math.sin(solvedPhase * 2.0 + 0.4) * 0.2;
        targetLEX = -0.02 + hopHeight * 0.12;
        targetREX = -0.04 + hopHeight * 0.12;
      } else if (activeMood === 'nudge') {
        nudgePhase += dt * 3.1;
        const beat = nudgePhase % (Math.PI * 2);
        // Friendly double-tap lean forward, then calm pause
        const pulse =
          beat < 1.25
            ? Math.sin((beat / 1.25) * Math.PI)
            : beat > 1.55 && beat < 2.8
              ? Math.sin(((beat - 1.55) / 1.25) * Math.PI) * 0.85
              : 0;
        targetRX = pulse * 0.16;
        targetY = pulse * 0.06;
        targetSY = 1 + pulse * 0.04;
        targetSX = 1 - pulse * 0.02;
        targetSZ = 1 + pulse * 0.025;
        targetRZ = -pulse * 0.06;
        targetLEZ = -0.34 + pulse * 0.18;
        targetREZ = -0.62 + pulse * 0.22;
        targetLEX = -0.06 + pulse * 0.18;
        targetREX = -0.1 + pulse * 0.2;
      }

      const lambda = 9.0;
      curY = THREE.MathUtils.damp(curY, targetY, lambda, dt);
      curScaleX = THREE.MathUtils.damp(curScaleX, targetSX, lambda, dt);
      curScaleY = THREE.MathUtils.damp(curScaleY, targetSY, lambda, dt);
      curScaleZ = THREE.MathUtils.damp(curScaleZ, targetSZ, lambda, dt);
      curRotX = THREE.MathUtils.damp(curRotX, targetRX, lambda, dt);
      curRotY = THREE.MathUtils.damp(curRotY, targetRY, lambda, dt);
      curRotZ = THREE.MathUtils.damp(curRotZ, targetRZ, lambda, dt);
      curLeftEarZ = THREE.MathUtils.damp(curLeftEarZ, targetLEZ, lambda, dt);
      curRightEarZ = THREE.MathUtils.damp(curRightEarZ, targetREZ, lambda, dt);
      curLeftEarX = THREE.MathUtils.damp(curLeftEarX, targetLEX, lambda, dt);
      curRightEarX = THREE.MathUtils.damp(curRightEarX, targetREX, lambda, dt);

      bunnyRoot.position.y = curY;
      bodyTilt.scale.set(curScaleX, curScaleY, curScaleZ);
      bodyTilt.rotation.set(curRotX, curRotY, curRotZ);
      leftEarPivot.rotation.z = curLeftEarZ;
      leftEarPivot.rotation.x = curLeftEarX;
      rightEarPivot.rotation.z = curRightEarZ;
      rightEarPivot.rotation.x = curRightEarX;

      leftEye.scale.y = 0.132 * eyeOpenScale;
      rightEye.scale.y = 0.136 * eyeOpenScale;

      // Dynamic contact shadow stays pinned to the floor and shrinks gently as bunny hops
      const airRatio = THREE.MathUtils.clamp(curY / 0.65, 0, 1);
      shadowMesh.scale.setScalar(1 - airRatio * 0.36);
      shadowMat.opacity = 0.92 - airRatio * 0.45;
      shadowMesh.position.x = 0.05 + curRotZ * -0.18;
      shadowMesh.position.z = 0.04 + curRotX * 0.25;

      controls.update();
      renderer.render(scene, camera);
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      controls.dispose();
      envTarget.dispose();
      roomEnv.dispose();
      pmrem.dispose();
      noiseTex.dispose();
      shadowTex.dispose();
      bodyGeom.dispose();
      earGeom.dispose();
      eyeGeom.dispose();
      floorGeom.dispose();
      shadowGeom.dispose();
      bodyMat.dispose();
      eyeMat.dispose();
      floorMat.dispose();
      shadowMat.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  if (webglError) {
    return (
      <div
        className={`flex h-full w-full items-center justify-center bg-[#FBE9DA] p-6 text-center text-sm text-[#7A4424] ${className}`}
      >
        WebGL is unavailable in this browser context. Try reloading or enabling hardware acceleration.
      </div>
    );
  }

  return <div ref={containerRef} className={`h-full w-full overflow-hidden ${className}`} />;
}
