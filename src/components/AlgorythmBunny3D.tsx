import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { AvatarMood } from '../../shared/types.ts';
import { computeBunnyFraming, type BunnyMode } from '../lib/bunny-layout.ts';

export interface AlgorythmBunny3DProps {
  mood: AvatarMood;
  resetSignal?: number;
  embedded?: boolean;
  /** 'preview' enables full orbit/zoom; 'large'/'header'/'compact' tune pacing & controls */
  mode?: BunnyMode | 'preview';
  /** Allow OrbitControls dragging (defaults to true only in 'preview' mode) */
  interactive?: boolean;
  className?: string;
}

function createMatteNoiseTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#E6E6E6';
    ctx.fillRect(0, 0, size, size);
    const img = ctx.getImageData(0, 0, size, size);
    let seed = 4219;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < img.data.length; i += 4) {
      const n = 222 + Math.floor((rand() - 0.5) * 28);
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
    grad.addColorStop(0.0, 'rgba(138, 66, 26, 0.32)');
    grad.addColorStop(0.45, 'rgba(155, 80, 38, 0.15)');
    grad.addColorStop(0.78, 'rgba(170, 96, 54, 0.04)');
    grad.addColorStop(1.0, 'rgba(170, 96, 54, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function buildDomeBodyGeometry(): THREE.LatheGeometry {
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
  const pts = curve.getPoints(36).map((p) => new THREE.Vector2(Math.max(0, p.x), Math.max(0, p.y)));
  const geom = new THREE.LatheGeometry(pts, 56);
  geom.computeVertexNormals();
  return geom;
}

function buildEarGeometry(): THREE.LatheGeometry {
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
  const pts = curve.getPoints(24).map((p) => new THREE.Vector2(Math.max(0, p.x), Math.max(0, p.y)));
  const geom = new THREE.LatheGeometry(pts, 36);
  geom.computeVertexNormals();
  return geom;
}

export default function AlgorythmBunny3D({
  mood,
  resetSignal = 0,
  embedded = false,
  mode,
  interactive,
  className = '',
}: AlgorythmBunny3DProps) {
  const effectiveMode: BunnyMode | 'preview' = mode ?? (embedded ? 'large' : 'preview');
  const allowOrbit = interactive ?? effectiveMode === 'preview';

  const containerRef = useRef<HTMLDivElement | null>(null);
  const moodRef = useRef<AvatarMood>(mood);
  const modeRef = useRef<BunnyMode | 'preview'>(effectiveMode);
  const allowOrbitRef = useRef<boolean>(allowOrbit);
  const controlsRef = useRef<OrbitControls | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const reframeFnRef = useRef<(() => void) | null>(null);
  const wakeLoopRef = useRef<(() => void) | null>(null);
  const [webglError, setWebglError] = useState(false);

  useEffect(() => {
    moodRef.current = mood;
    wakeLoopRef.current?.();
  }, [mood]);

  useEffect(() => {
    modeRef.current = effectiveMode;
    allowOrbitRef.current = allowOrbit;
    if (controlsRef.current) {
      controlsRef.current.enabled = allowOrbit;
      controlsRef.current.enableZoom = effectiveMode === 'preview';
    }
    reframeFnRef.current?.();
    wakeLoopRef.current?.();
  }, [effectiveMode, allowOrbit]);

  useEffect(() => {
    if (resetSignal > 0) {
      reframeFnRef.current?.();
      wakeLoopRef.current?.();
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
        alpha: true,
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
    // Calibrated tone mapping keeps matte orange rich and saturated even under software WebGL.
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = isSoftwareGl ? 0.92 : 0.98;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isSoftwareGl ? 1.5 : 2));
    // Transparent canvas eliminates any grey floor band or rectangle seam over cards/peach ground.
    renderer.setClearColor(0x000000, 0);
    renderer.shadowMap.enabled = false;

    const initialW = Math.max(1, container.clientWidth || 128);
    const initialH = Math.max(1, container.clientHeight || 128);
    const initialAspect = initialW / initialH;
    renderer.setSize(initialW, initialH, true);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    if (!allowOrbitRef.current) {
      renderer.domElement.style.pointerEvents = 'none';
    }
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();

    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envTarget = pmrem.fromScene(roomEnv, 0.04);
    scene.environment = envTarget.texture;
    scene.environmentIntensity = 0.36;

    const camera = new THREE.PerspectiveCamera(34, initialAspect, 0.1, 45);
    const initialFraming = computeBunnyFraming(initialAspect, modeRef.current);
    camera.position.set(initialFraming.targetX, initialFraming.cameraY, initialFraming.distance);
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(initialFraming.targetX, initialFraming.targetY, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.enablePan = false;
    controls.enableZoom = modeRef.current === 'preview';
    controls.enabled = allowOrbitRef.current;
    controls.minDistance = 3.2;
    controls.maxDistance = 12.5;
    controls.minPolarAngle = Math.PI * 0.24;
    controls.maxPolarAngle = Math.PI * 0.5;
    controls.update();
    controlsRef.current = controls;

    // Warm studio lighting preserving rich tangerine hue without washout.
    const hemiLight = new THREE.HemisphereLight('#FFF5EB', '#D69A72', isSoftwareGl ? 0.58 : 0.72);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight('#FFF1DE', isSoftwareGl ? 1.28 : 1.52);
    keyLight.position.set(-2.5, 4.9, 3.8);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight('#FFD9B8', 0.5);
    rimLight.position.set(3.8, 2.8, -2.5);
    scene.add(rimLight);

    const catchLight = new THREE.DirectionalLight('#FFFFFF', 0.32);
    catchLight.position.set(2.0, 2.6, 4.8);
    scene.add(catchLight);

    // Soft radial contact shadow directly beneath the bunny — NO opaque floor plane.
    const shadowTex = createSoftShadowTexture();
    const shadowGeom = new THREE.PlaneGeometry(2.55, 2.05);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.9,
    });
    const shadowMesh = new THREE.Mesh(shadowGeom, shadowMat);
    shadowMesh.rotation.x = -Math.PI / 2;
    shadowMesh.position.set(0.05, 0.004, 0.04);
    scene.add(shadowMesh);

    const noiseTex = createMatteNoiseTexture();
    const bodyMat = new THREE.MeshPhysicalMaterial({
      color: '#E8691E',
      roughness: 0.88,
      roughnessMap: noiseTex,
      metalness: 0.0,
      sheen: 0.14,
      sheenRoughness: 0.82,
      sheenColor: new THREE.Color('#FFB27A'),
      envMapIntensity: 0.32,
    });

    const eyeMat = new THREE.MeshPhysicalMaterial({
      color: '#0A0B0E',
      roughness: 0.06,
      metalness: 0.04,
      clearcoat: 1.0,
      clearcoatRoughness: 0.03,
      envMapIntensity: 1.15,
    });

    const bunnyRoot = new THREE.Group();
    scene.add(bunnyRoot);

    const bodyTilt = new THREE.Group();
    bunnyRoot.add(bodyTilt);

    const bodyGeom = buildDomeBodyGeometry();
    const bodyMesh = new THREE.Mesh(bodyGeom, bodyMat);
    bodyMesh.scale.set(1.06, 1.0, 0.95);
    bodyTilt.add(bodyMesh);

    const earGeom = buildEarGeometry();

    const leftEarPivot = new THREE.Group();
    leftEarPivot.position.set(-0.08, 1.18, -0.04);
    leftEarPivot.rotation.set(-0.06, 0.0, -0.34);
    const leftEarMesh = new THREE.Mesh(earGeom, bodyMat);
    leftEarMesh.scale.set(1.02, 1.06, 0.88);
    leftEarPivot.add(leftEarMesh);
    bodyTilt.add(leftEarPivot);

    const rightEarPivot = new THREE.Group();
    rightEarPivot.position.set(0.32, 1.1, -0.06);
    rightEarPivot.rotation.set(-0.1, 0.08, -0.62);
    const rightEarMesh = new THREE.Mesh(earGeom, bodyMat);
    rightEarMesh.scale.set(1.08, 0.98, 0.88);
    rightEarPivot.add(rightEarMesh);
    bodyTilt.add(rightEarPivot);

    const eyeGeom = new THREE.SphereGeometry(1, 28, 20);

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

    const reduceMotionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    let prefersReducedMotion = reduceMotionQuery?.matches ?? false;
    const onMotionPrefChange = (e: MediaQueryListEvent) => {
      prefersReducedMotion = e.matches;
      wakeLoop();
    };
    reduceMotionQuery?.addEventListener?.('change', onMotionPrefChange);

    // Pre-allocated state outside loop (no allocations per frame)
    let disposed = false;
    let rafId = 0;
    let paceTimerId = 0;
    let elapsed = 0;
    let lastTime = performance.now();
    let lastRenderTime = 0;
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

    const pixelSink = new Uint8Array(4);

    // Wait for GL draw fence before rescheduling under software WebGL (avoids UI stall)
    const afterDraw = (done: () => void) => {
      const gl2 = gl as WebGL2RenderingContext;
      if (typeof gl2.fenceSync === 'function') {
        const sync = gl2.fenceSync(gl2.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl2.flush();
        if (!sync) {
          done();
          return;
        }
        const poll = () => {
          if (disposed) {
            gl2.deleteSync(sync);
            return;
          }
          const state = gl2.getSyncParameter(sync, gl2.SYNC_STATUS);
          if (state === gl2.SIGNALED || state === null) {
            gl2.deleteSync(sync);
            done();
          } else {
            paceTimerId = window.setTimeout(poll, 8);
          }
        };
        paceTimerId = window.setTimeout(poll, 0);
      } else {
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixelSink);
        done();
      }
    };

    const updateFramePose = (dt: number) => {
      elapsed += prefersReducedMotion ? dt * 0.2 : dt;

      const activeMood = moodRef.current;
      if (activeMood !== prevMood) {
        if (activeMood === 'solved') solvedPhase = 0;
        if (activeMood === 'nudge') nudgePhase = 0;
        prevMood = activeMood;
      }

      blinkTimer -= dt;
      if (blinkTimer <= 0) {
        blinkTimer = 3.2 + (Math.sin(elapsed * 1.7) + 1) * 1.2;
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

      if (prefersReducedMotion) {
        // Calm minimal pose for reduced motion (still breathes/blinks softly via eyes).
        if (activeMood === 'thinking') {
          targetRZ = 0.08;
        } else if (activeMood === 'solved') {
          targetY = 0.04;
          targetSY = 1.02;
        } else if (activeMood === 'nudge') {
          targetRX = 0.08;
        }
      } else if (activeMood === 'waiting') {
        const breath = Math.sin(elapsed * 2.1);
        targetY = 0.025 + Math.sin(elapsed * 1.35) * 0.025;
        targetSY = 1 + breath * 0.028;
        targetSX = 1 - breath * 0.018;
        targetSZ = 1 - breath * 0.016;
        targetRZ = Math.sin(elapsed * 0.95) * 0.026;
        targetLEZ = -0.34 + Math.sin(elapsed * 1.6) * 0.036;
        targetREZ = -0.62 + Math.sin(elapsed * 1.6 + 0.5) * 0.042;
      } else if (activeMood === 'thinking') {
        const drift = Math.sin(elapsed * 1.35);
        targetY = 0.07 + Math.sin(elapsed * 1.8) * 0.032;
        targetRZ = 0.13 + drift * 0.03;
        targetRY = -0.14 + Math.cos(elapsed * 0.9) * 0.06;
        targetRX = -0.05;
        targetSY = 1.02 + Math.sin(elapsed * 1.8) * 0.02;
        targetSX = 0.99;
        targetSZ = 0.99;
        targetLEZ = -0.22 + Math.sin(elapsed * 1.1) * 0.06;
        targetREZ = -0.45 + Math.cos(elapsed * 1.1) * 0.07;
      } else if (activeMood === 'solved') {
        solvedPhase += dt * 4.5;
        const hopCycle = Math.sin(solvedPhase);
        const hopHeight = Math.max(0, hopCycle);
        // Peak height tuned to 0.28 so ear tips never clip the frame even while hopping.
        targetY = Math.pow(hopHeight, 0.85) * 0.28;
        const squash =
          hopHeight > 0.02
            ? 1 + hopHeight * 0.055
            : 1 - Math.abs(Math.min(0, hopCycle)) * 0.075;
        targetSY = squash;
        targetSX = 1 / Math.sqrt(squash);
        targetSZ = 1 / Math.sqrt(squash);
        targetRZ = Math.sin(solvedPhase * 0.5) * 0.08;
        targetRY = Math.sin(solvedPhase * 0.5) * 0.12;
        targetLEZ = -0.24 + Math.sin(solvedPhase * 2.0) * 0.16;
        targetREZ = -0.48 + Math.sin(solvedPhase * 2.0 + 0.4) * 0.2;
        targetLEX = -0.02 + hopHeight * 0.11;
        targetREX = -0.04 + hopHeight * 0.11;
      } else if (activeMood === 'nudge') {
        nudgePhase += dt * 3.1;
        const beat = nudgePhase % (Math.PI * 2);
        const pulse =
          beat < 1.25
            ? Math.sin((beat / 1.25) * Math.PI)
            : beat > 1.55 && beat < 2.8
              ? Math.sin(((beat - 1.55) / 1.25) * Math.PI) * 0.85
              : 0;
        targetRX = pulse * 0.15;
        targetY = 0.02 + pulse * 0.06;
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

      const airRatio = THREE.MathUtils.clamp(curY / 0.5, 0, 1);
      shadowMesh.scale.setScalar(1 - airRatio * 0.34);
      shadowMat.opacity = 0.88 - airRatio * 0.42;
      shadowMesh.position.x = 0.05 + curRotZ * -0.18;
      shadowMesh.position.z = 0.04 + curRotX * 0.25;
    };

    const getMinFrameIntervalMs = (): number => {
      const m = modeRef.current;
      const isSmall = m === 'compact' || m === 'header';
      if (prefersReducedMotion) return 220;
      if (isSmall) return isSoftwareGl ? 180 : 66; // ~15 FPS on GPU when small
      return isSoftwareGl ? 50 : 0; // full smooth rate on GPU when large/preview
    };

    const applyReframe = () => {
      const w = Math.max(1, container.clientWidth || 128);
      const h = Math.max(1, container.clientHeight || 128);
      const aspect = w / h;
      const framing = computeBunnyFraming(aspect, modeRef.current);
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      camera.position.set(framing.targetX, framing.cameraY, framing.distance);
      controls.target.set(framing.targetX, framing.targetY, 0);
      controls.update();
      renderer.setSize(w, h, true);
      renderer.domElement.style.pointerEvents = allowOrbitRef.current ? 'auto' : 'none';
      renderer.render(scene, camera);
    };
    reframeFnRef.current = applyReframe;

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      cancelAnimationFrame(rafId);
      window.clearTimeout(paceTimerId);
      setWebglError(true);
    };
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost, false);

    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(applyReframe) : null;
    resizeObserver?.observe(container);
    window.addEventListener('resize', applyReframe);

    const scheduleNext = () => {
      if (disposed || document.hidden) return;
      rafId = requestAnimationFrame(tick);
    };

    const tick = (now: number) => {
      rafId = 0;
      if (disposed || document.hidden) {
        lastTime = now;
        return;
      }

      const minInterval = getMinFrameIntervalMs();
      if (minInterval > 0 && lastRenderTime > 0 && now - lastRenderTime < minInterval) {
        scheduleNext();
        return;
      }

      const dt = Math.min(0.1, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;
      lastRenderTime = now;

      updateFramePose(dt);
      if (allowOrbitRef.current) {
        controls.update();
      }
      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(() => {
          const restMs = modeRef.current === 'compact' || modeRef.current === 'header' ? 140 : 16;
          paceTimerId = window.setTimeout(scheduleNext, restMs);
        });
      } else {
        scheduleNext();
      }
    };

    const wakeLoop = () => {
      if (disposed || document.hidden) return;
      if (!rafId) {
        lastTime = performance.now();
        lastRenderTime = 0;
        scheduleNext();
      }
    };
    wakeLoopRef.current = wakeLoop;

    const onVisibilityChange = () => {
      if (document.hidden) {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        window.clearTimeout(paceTimerId);
      } else {
        wakeLoop();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    // Draw first frame immediately so there's zero blank flash.
    updateFramePose(0.016);
    renderer.render(scene, camera);
    scheduleNext();

    return () => {
      disposed = true;
      reframeFnRef.current = null;
      wakeLoopRef.current = null;
      if (rafId) cancelAnimationFrame(rafId);
      window.clearTimeout(paceTimerId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      reduceMotionQuery?.removeEventListener?.('change', onMotionPrefChange);
      resizeObserver?.disconnect();
      window.removeEventListener('resize', applyReframe);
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
      shadowGeom.dispose();
      bodyMat.dispose();
      eyeMat.dispose();
      shadowMat.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  if (webglError) {
    return (
      <div className={`flex h-full w-full items-center justify-center p-1 ${className}`}>
        <img
          src="/icon.svg"
          alt="Algorythm bunny"
          className="h-full max-h-28 w-full max-w-28 object-contain"
        />
      </div>
    );
  }

  return <div ref={containerRef} className={`h-full w-full overflow-hidden ${className}`} />;
}
