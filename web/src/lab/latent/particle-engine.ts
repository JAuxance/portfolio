import * as THREE from 'three';
import { GPUComputationRenderer, type Variable } from 'three/addons/misc/GPUComputationRenderer.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import type { View } from './targets';

export type ParticleQuality = 'high' | 'medium';

const SETTINGS: Record<ParticleQuality, { side: number; maxPixelRatio: number; bloom: boolean; pointSize: number }> = {
  // side × side particles: 384² = 147 456, 224² = 50 176
  high: { side: 384, maxPixelRatio: 1.75, bloom: true, pointSize: 13 },
  medium: { side: 224, maxPixelRatio: 1.5, bloom: false, pointSize: 16 },
};

const VOID = 0x050507;
const STAR = new THREE.Vector3(0.93, 0.93, 0.93);
const PHOSPHOR = new THREE.Vector3(0.486, 1.0, 0.698);
const CAMERA_DISTANCE = 9;
const FOV = 40;

/**
 * Velocity update. Each particle is pulled toward its target by a damped
 * spring; a divergence-free flow field (an ABC flow) stirs it, strongly while
 * it travels between two shapes and barely at rest; the pointer pushes and
 * swirls whatever it passes through.
 */
const VELOCITY_SHADER = /* glsl */ `
uniform sampler2D uTargetA;
uniform sampler2D uTargetB;
uniform float uMix;
uniform float uTime;
uniform float uDelta;
uniform vec3 uPointer;
uniform float uPointerForce;
uniform float uScatter;
uniform float uReveal;

vec3 flowField(vec3 p, float t) {
  vec3 a = vec3(sin(p.z * 1.3 + t) + cos(p.y * 1.1 - t * 0.7),
                sin(p.x * 1.2 - t * 0.8) + cos(p.z * 0.9 + t),
                sin(p.y * 1.4 + t * 0.6) + cos(p.x * 1.0 - t));
  vec3 q = p * 2.7 + 11.0;
  vec3 b = vec3(sin(q.z + t * 1.7) + cos(q.y),
                sin(q.x - t * 1.3) + cos(q.z),
                sin(q.y + t * 1.1) + cos(q.x));
  return a + 0.45 * b;
}

void main() {
  vec2 uv = gl_FragCoord.xy / resolution.xy;
  vec3 pos = texture2D(texturePosition, uv).xyz;
  vec3 vel = texture2D(textureVelocity, uv).xyz;
  vec4 from = texture2D(uTargetA, uv);
  vec4 to = texture2D(uTargetB, uv);

  // Particles leave one after the other instead of all at once.
  float m = clamp(uMix * 1.5 - from.w * 0.5, 0.0, 1.0);
  m = m * m * (3.0 - 2.0 * m);
  // A field that takes its second shape only around the pointer: each point goes to its place
  // in that shape when the pointer is near that place, and back to the first shape when it leaves.
  if (uReveal > 0.0) m = 1.0 - smoothstep(uReveal * 0.5, uReveal, distance(to.xyz, uPointer));
  vec3 target = mix(from.xyz, to.xyz, m);
  float travelling = sin(m * 3.14159265);

  vec3 acc = (target - pos) * 26.0 * (1.0 - 0.6 * travelling) * (1.0 - uScatter);
  acc += flowField(pos * 0.8, uTime * 0.35) * (0.16 + 3.4 * travelling + 7.0 * uScatter);

  vec3 away = pos - uPointer;
  float push = uPointerForce * exp(-dot(away, away) * 2.6);
  acc += normalize(away + vec3(1e-4)) * push + cross(vec3(0.0, 0.0, 1.0), away) * push * 1.1;

  vel += acc * uDelta;
  vel *= exp(-5.0 * uDelta);
  gl_FragColor = vec4(vel, 1.0);
}
`;

const POSITION_SHADER = /* glsl */ `
uniform float uDelta;
void main() {
  vec2 uv = gl_FragCoord.xy / resolution.xy;
  vec4 pos = texture2D(texturePosition, uv);
  vec3 vel = texture2D(textureVelocity, uv).xyz;
  gl_FragColor = vec4(pos.xyz + vel * uDelta, pos.w);
}
`;

const POINT_VERTEX = /* glsl */ `
uniform sampler2D uPositions;
uniform sampler2D uVelocities;
uniform float uSize;
uniform float uPixelRatio;
uniform float uFocus;
uniform float uAperture;
uniform vec3 uStar;
uniform vec3 uPhosphor;
uniform float uAccent;
attribute vec2 aRef;
varying float vAlpha;
varying vec3 vColor;

void main() {
  vec4 p = texture2D(uPositions, aRef);
  vec3 v = texture2D(uVelocities, aRef).xyz;
  vec4 mv = modelViewMatrix * vec4(p.xyz, 1.0);
  gl_Position = projectionMatrix * mv;

  float depth = -mv.z;
  float grain = p.w;
  // Depth of field: a point away from the focus plane becomes a wider, fainter
  // disc (sizes in pixels for a 900 px tall viewport).
  float sharp = uSize * (0.55 + 0.9 * grain * grain) / depth;
  float blur = abs(depth - uFocus) * uAperture;
  float size = sharp + blur;
  gl_PointSize = size * uPixelRatio;

  float speed = length(v);
  float accent = step(1.0 - uAccent, grain);
  vColor = mix(uStar, uPhosphor, clamp(accent + smoothstep(0.5, 2.6, speed) * 0.8, 0.0, 1.0));
  vAlpha = (0.42 + 0.58 * grain) * sharp / size;
}
`;

const POINT_FRAGMENT = /* glsl */ `
uniform float uOpacity;
varying float vAlpha;
varying vec3 vColor;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float r2 = dot(c, c) * 4.0;
  float disc = exp(-r2 * 3.4) * smoothstep(1.0, 0.7, r2);
  gl_FragColor = vec4(vColor * disc * vAlpha * uOpacity, 1.0);
}
`;

/**
 * Final grade: a soft shoulder so dense regions glow instead of clipping to
 * flat white, plus a light vignette. Works on values above 1 (the passes
 * before it render to float buffers).
 */
const GRADE_SHADER = {
  uniforms: { tDiffuse: { value: null } },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    varying vec2 vUv;
    void main() {
      vec3 color = texture2D(tDiffuse, vUv).rgb;
      color = 1.0 - exp(-color * 1.25);
      vec2 q = vUv - 0.5;
      color *= 1.0 - dot(q, q) * 0.55;
      gl_FragColor = vec4(color, 1.0);
    }
  `,
};

/**
 * A field of GPU particles that re-forms into a sequence of shapes. Positions
 * and velocities live in float textures and are advanced entirely on the GPU.
 */
export class ParticleEngine {
  readonly canvas: HTMLCanvasElement;
  readonly count: number;
  /** Pointer position on the focus plane, in world units (for the HUD). */
  readonly pointer = new THREE.Vector3();
  /** Called once per frame after rendering. */
  onFrame: (() => void) | null = null;
  onContextLost: (() => void) | null = null;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100);
  private readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly gpu: GPUComputationRenderer;
  private readonly positionVariable: Variable;
  private readonly velocityVariable: Variable;
  private readonly composer: EffectComposer | null = null;
  private readonly side: number;
  private readonly maxPixelRatio: number;

  private targets: THREE.DataTexture[] = [];
  private spins: number[] = [];
  private exposures: number[] = [];
  private readonly exposureScale: number;
  private stage = 0;
  private segment = -1;
  private width = 1;
  private height = 1;
  private frame = 0;
  private running = false;
  private lastTime = 0;
  private startTime = 0;
  private scatter = 0;
  private scattering = false;
  private pointerForce = 0;
  private pointerTarget = new THREE.Vector3(0, 0, 50);
  private lastPointer = { x: 0, y: 0, time: 0, seen: false };
  private parallax = new THREE.Vector2();
  private parallaxTarget = new THREE.Vector2();
  private resizeTimer = 0;
  private resizeObserver: ResizeObserver;
  private readonly scratch = new THREE.Vector3();

  constructor(
    private readonly container: HTMLElement,
    quality: ParticleQuality,
    /**
     * For a field that does not fill the viewport (a band in a page): how much
     * the pointer tilts it, and the strength of the glow, which otherwise
     * spreads to the band's edges. `accent`: the share of points that stay
     * phosphor green at rest (the others turn green only while they move).
     */

    private readonly options: {
      parallax?: number;
      bloom?: number;
      accent?: number;
      /** World radius around the pointer inside which the second shape forms (see the velocity shader). */
      reveal?: number;
      /** How hard the pointer pushes the points away, against 1 by default. */
      push?: number;
      /** CSS colours, in place of the void, the white points and the phosphor green they take while moving. */
      colors?: { ground: string; point: string; moving: string };
    } = {},
  ) {
    const settings = SETTINGS[quality];
    this.side = settings.side;
    this.count = settings.side * settings.side;
    this.maxPixelRatio = settings.maxPixelRatio;
    // Fewer, larger points on the medium tier: each one can afford to be brighter.
    this.exposureScale = quality === 'high' ? 1 : 1.25;

    this.canvas = document.createElement('canvas');
    this.canvas.setAttribute('aria-hidden', 'true');
    this.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block';
    container.appendChild(this.canvas);

    try {
      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        antialias: false,
        alpha: false,
        depth: false,
        stencil: false,
        powerPreference: 'high-performance',
      });
    } catch (error) {
      // No WebGL: nothing of the engine stays in the page.
      this.canvas.remove();
      throw error;
    }
    // sRGB written as is, like the constants above: read without conversion.
    const rgb = (css: string) => {
      const color = new THREE.Color();
      color.setStyle(css, THREE.LinearSRGBColorSpace);
      return color;
    };
    const colors = this.options.colors;
    // With colours given as CSS, nothing may be converted on the way out, on any tier: without a
    // composer (medium tier) three would otherwise convert the clear colour and draw it too light.
    if (colors) this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.setClearColor(colors ? rgb(colors.ground) : VOID, 1);
    const star = colors ? new THREE.Vector3(...rgb(colors.point).toArray()) : STAR;
    const phosphor = colors ? new THREE.Vector3(...rgb(colors.moving).toArray()) : PHOSPHOR;
    this.camera.position.set(0, 0, CAMERA_DISTANCE);

    // ── simulation ──
    this.gpu = new GPUComputationRenderer(this.side, this.side, this.renderer);
    // Full floats where the GPU can render to them, half floats everywhere else.
    if (quality !== 'high' || !this.renderer.extensions.has('EXT_color_buffer_float')) {
      this.gpu.setDataType(THREE.HalfFloatType);
    }
    const initialPosition = this.gpu.createTexture();
    const initialVelocity = this.gpu.createTexture();
    const position = initialPosition.image.data as Float32Array;
    // Start as a wide, dim cloud: the first shape condenses out of it.
    for (let i = 0; i < this.count; i++) {
      const u = Math.random() * 2 - 1;
      const theta = Math.random() * Math.PI * 2;
      const radius = 5 + Math.random() * 6;
      const ring = Math.sqrt(1 - u * u);
      position[i * 4] = Math.cos(theta) * ring * radius;
      position[i * 4 + 1] = u * radius * 0.7;
      position[i * 4 + 2] = Math.sin(theta) * ring * radius * 0.5;
      position[i * 4 + 3] = Math.random();
    }

    this.velocityVariable = this.gpu.addVariable('textureVelocity', VELOCITY_SHADER, initialVelocity);
    this.positionVariable = this.gpu.addVariable('texturePosition', POSITION_SHADER, initialPosition);
    this.gpu.setVariableDependencies(this.velocityVariable, [this.positionVariable, this.velocityVariable]);
    this.gpu.setVariableDependencies(this.positionVariable, [this.positionVariable, this.velocityVariable]);
    Object.assign(this.velocityVariable.material.uniforms, {
      uTargetA: { value: null },
      uTargetB: { value: null },
      uMix: { value: 0 },
      uTime: { value: 0 },
      uDelta: { value: 0.016 },
      uPointer: { value: new THREE.Vector3(0, 0, 50) },
      uPointerForce: { value: 0 },
      uScatter: { value: 0 },
      uReveal: { value: this.options.reveal ?? 0 },
    });
    this.positionVariable.material.uniforms.uDelta = { value: 0.016 };
    const error = this.gpu.init();
    if (error) {
      this.renderer.dispose();
      this.canvas.remove();
      throw new Error(error);
    }

    // ── rendering ──
    const geometry = new THREE.BufferGeometry();
    const refs = new Float32Array(this.count * 2);
    for (let i = 0; i < this.count; i++) {
      refs[i * 2] = ((i % this.side) + 0.5) / this.side;
      refs[i * 2 + 1] = (Math.floor(i / this.side) + 0.5) / this.side;
    }
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.count * 3), 3));
    geometry.setAttribute('aRef', new THREE.BufferAttribute(refs, 2));

    const material = new THREE.ShaderMaterial({
      vertexShader: POINT_VERTEX,
      fragmentShader: POINT_FRAGMENT,
      uniforms: {
        uPositions: { value: null },
        uVelocities: { value: null },
        uSize: { value: settings.pointSize },
        uPixelRatio: { value: 1 },
        uFocus: { value: CAMERA_DISTANCE },
        uAperture: { value: 2.4 },
        uOpacity: { value: 0 },
        uStar: { value: star },
        uPhosphor: { value: phosphor },
        uAccent: { value: this.options.accent ?? 0.2 },
      },
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
      transparent: true,
    });
    this.points = new THREE.Points(geometry, material);
    this.points.frustumCulled = false;
    this.scene.add(this.points);

    if (settings.bloom) {
      // No colour-space pass at the end: the last pass writes straight to the
      // screen, so colours stay in the same space as the CSS around the canvas.
      this.composer = new EffectComposer(this.renderer);
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      this.composer.addPass(new UnrealBloomPass(new THREE.Vector2(1, 1), this.options.bloom ?? 0.5, 0.8, 0.0));
      this.composer.addPass(new ShaderPass(GRADE_SHADER));
    }

    this.resize();
    window.addEventListener('pointermove', this.onPointerMove, { passive: true });
    // The container may change size without the window doing so (a band in a page).
    this.resizeObserver = new ResizeObserver(this.onResize);
    this.resizeObserver.observe(container);
    this.canvas.addEventListener('webglcontextlost', this.onLost);

    this.running = true;
    this.startTime = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  }

  // ───────────────────────────── public API ─────────────────────────────

  /** Size of the visible area on the focus plane, in world units. */
  view(): View {
    const height = 2 * CAMERA_DISTANCE * Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    const width = height * (this.width / this.height);
    return { width, height, portrait: this.width < this.height * 0.9 };
  }

  /**
   * `spins`: how much each shape lets the field turn. `exposures`: brightness
   * per shape — compact shapes pile particles up and need less light each.
   */
  setShapes(targets: Float32Array[], spins: number[], exposures: number[]) {
    this.targets.forEach((texture) => texture.dispose());
    this.targets = targets.map((data) => {
      const texture = new THREE.DataTexture(data, this.side, this.side, THREE.RGBAFormat, THREE.FloatType);
      texture.minFilter = THREE.NearestFilter;
      texture.magFilter = THREE.NearestFilter;
      texture.needsUpdate = true;
      return texture;
    });
    this.spins = spins;
    this.exposures = exposures;
    this.segment = -1; // force the uniforms to pick up the new textures
  }

  /** Continuous shape index: 0 = first shape, 1.5 = halfway between the 2nd and 3rd… */
  setStage(value: number) {
    this.stage = value;
  }

  /** Stops drawing (the page is not shown); `resume()` picks up where it was. */
  pause() {
    if (!this.running) return;
    this.running = false;
    cancelAnimationFrame(this.frame);
  }

  resume() {
    if (this.running) return;
    this.running = true;
    this.lastTime = 0;
    this.frame = requestAnimationFrame(this.tick);
  }

  /** Loosens the whole field for a moment; the shape gathers again on its own. */
  stir(strength = 1) {
    if (!this.scattering) this.scatter = Math.max(this.scatter, Math.min(1, strength) * 0.55);
  }

  /** Lets go of the shapes and blows the field apart (used when leaving the page). */
  scatterAway() {
    this.scattering = true;
  }

  /** Projects a world position (in the field's own space) to viewport pixels. */
  project(x: number, y: number, z: number): { x: number; y: number; depth: number } {
    this.scratch.set(x, y, z).applyMatrix4(this.points.matrixWorld);
    const depth = CAMERA_DISTANCE - this.scratch.z;
    this.scratch.project(this.camera);
    return {
      x: (this.scratch.x * 0.5 + 0.5) * this.width,
      y: (-this.scratch.y * 0.5 + 0.5) * this.height,
      depth,
    };
  }

  dispose() {
    this.running = false;
    cancelAnimationFrame(this.frame);
    window.clearTimeout(this.resizeTimer);
    window.removeEventListener('pointermove', this.onPointerMove);
    this.resizeObserver.disconnect();
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.targets.forEach((texture) => texture.dispose());
    this.gpu.dispose();
    this.composer?.dispose();
    this.points.geometry.dispose();
    this.points.material.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.canvas.remove();
  }

  // ───────────────────────────── events ─────────────────────────────

  private onLost = (event: Event) => {
    event.preventDefault();
    this.running = false;
    cancelAnimationFrame(this.frame);
    this.onContextLost?.();
  };

  private onResize = () => {
    window.clearTimeout(this.resizeTimer);
    this.resizeTimer = window.setTimeout(() => this.resize(), 140);
  };

  private onPointerMove = (event: PointerEvent) => {
    // Relative to the container, which need not fill the viewport.
    const box = this.container.getBoundingClientRect();
    const nx = ((event.clientX - box.left) / this.width) * 2 - 1;
    const ny = -(((event.clientY - box.top) / this.height) * 2 - 1);
    const view = this.view();
    this.pointerTarget.set((nx * view.width) / 2, (ny * view.height) / 2, 0);
    this.parallaxTarget.set(nx, ny);

    const now = performance.now();
    if (this.lastPointer.seen) {
      const elapsed = Math.max(8, now - this.lastPointer.time);
      const speed = Math.hypot(event.clientX - this.lastPointer.x, event.clientY - this.lastPointer.y) / elapsed;
      // Moving through the field disturbs it; a resting pointer lets it settle.
      this.pointerForce = Math.min(46, this.pointerForce + speed * 16);
    }
    this.lastPointer = { x: event.clientX, y: event.clientY, time: now, seen: true };
  };

  private resize() {
    this.width = Math.max(1, this.container.clientWidth);
    this.height = Math.max(1, this.container.clientHeight);
    const ratio = Math.min(window.devicePixelRatio || 1, this.maxPixelRatio);
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(this.width, this.height, false);
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    // Point sizes are expressed for a 900 px tall viewport.
    this.points.material.uniforms.uPixelRatio.value = ratio * (this.height / 900);
    this.composer?.setPixelRatio(ratio);
    this.composer?.setSize(this.width, this.height);
  }

  // ───────────────────────────── frame ─────────────────────────────

  private tick = (time: number) => {
    if (!this.running) return;
    this.frame = requestAnimationFrame(this.tick);
    if (this.targets.length < 2) return;

    const delta = Math.min(1 / 30, Math.max(1 / 240, (time - this.lastTime) / 1000 || 1 / 60));
    this.lastTime = time;
    const elapsed = (time - this.startTime) / 1000;

    // Which pair of shapes we are between, and how far along.
    const last = this.targets.length - 1;
    const stage = Math.min(last, Math.max(0, this.stage));
    const segment = Math.min(last - 1, Math.floor(stage));
    const local = stage - segment;
    const mix = THREE.MathUtils.smoothstep(local, 0.26, 0.84);

    const velocity = this.velocityVariable.material.uniforms;
    if (segment !== this.segment) {
      this.segment = segment;
      velocity.uTargetA.value = this.targets[segment];
      velocity.uTargetB.value = this.targets[segment + 1];
    }
    if (this.scattering) this.scatter = Math.min(1, this.scatter + delta * 2.4);
    else this.scatter *= Math.exp(-delta * 2.2);
    this.pointer.lerp(this.pointerTarget, 0.35);
    this.pointerForce *= Math.exp(-delta * 3.2);

    velocity.uMix.value = mix;
    velocity.uTime.value = elapsed;
    velocity.uDelta.value = delta;
    velocity.uPointer.value.copy(this.pointer);
    velocity.uPointerForce.value = this.pointerForce * (this.options.push ?? 1);
    velocity.uScatter.value = this.scatter;
    this.positionVariable.material.uniforms.uDelta.value = delta;
    this.gpu.compute();

    // The whole field turns slowly on shapes that have depth, and stays flat on text.
    const spin = THREE.MathUtils.lerp(this.spins[segment] ?? 0, this.spins[segment + 1] ?? 0, mix);
    this.parallax.lerp(this.parallaxTarget, 0.05);
    const tilt = this.options.parallax ?? 1;
    this.points.rotation.y = spin * 0.42 * Math.sin(elapsed * 0.23) + this.parallax.x * 0.09 * tilt;
    this.points.rotation.x = spin * 0.16 * Math.sin(elapsed * 0.17 + 1.1) - this.parallax.y * 0.06 * tilt;
    this.points.updateMatrixWorld();

    const uniforms = this.points.material.uniforms;
    uniforms.uPositions.value = this.gpu.getCurrentRenderTarget(this.positionVariable).texture;
    uniforms.uVelocities.value = this.gpu.getCurrentRenderTarget(this.velocityVariable).texture;
    const exposure = THREE.MathUtils.lerp(this.exposures[segment] ?? 1, this.exposures[segment + 1] ?? 1, mix);
    uniforms.uOpacity.value =
      Math.min(1, elapsed / 1.4) * (1 - this.scatter * 0.85) * exposure * this.exposureScale;

    if (this.composer) this.composer.render(delta);
    else {
      this.renderer.setRenderTarget(null);
      this.renderer.render(this.scene, this.camera);
    }
    this.onFrame?.();
  };
}
