import * as THREE from 'three';
import { scrollState } from '../shared/scroll';
import * as shaders from './ink-shaders';

export type InkQuality = 'high' | 'medium';

type Settings = {
  /** Velocity grid resolution along the short side of the screen. */
  simResolution: number;
  /** Pigment grid resolution along the long side of the screen. */
  dyeResolution: number;
  pressureIterations: number;
  maxPixelRatio: number;
};

const SETTINGS: Record<InkQuality, Settings> = {
  high: { simResolution: 176, dyeResolution: 1280, pressureIterations: 22, maxPixelRatio: 1.75 },
  medium: { simResolution: 112, dyeResolution: 640, pressureIterations: 14, maxPixelRatio: 1.25 },
};

// How quickly motion and pigment fade (per second). Ink is viscous: it stops
// fast, and it soaks into the paper over a few seconds.
const VELOCITY_DISSIPATION = 1.5;
const DYE_DISSIPATION = 0.42;
const VORTICITY = 10;
const SPLAT_FORCE = 5200;
const PAPER = '#f3efe6';
const INK = '#0e0e0c';
const CINNABAR = '#e0321c';

type Splat = {
  x: number;
  y: number;
  dx: number;
  dy: number;
  ink: number;
  red: number;
  radius: number;
};

function srgb(hex: string): THREE.Vector3 {
  const value = parseInt(hex.slice(1), 16);
  return new THREE.Vector3(((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255);
}

function createTarget(width: number, height: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
  });
}

/** A pair of render targets that swap roles after each pass. */
class DoubleTarget {
  read: THREE.WebGLRenderTarget;
  write: THREE.WebGLRenderTarget;
  readonly texel: THREE.Vector2;

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.read = createTarget(width, height);
    this.write = createTarget(width, height);
    this.texel = new THREE.Vector2(1 / width, 1 / height);
  }

  swap() {
    const previous = this.read;
    this.read = this.write;
    this.write = previous;
  }

  dispose() {
    this.read.dispose();
    this.write.dispose();
  }
}

/**
 * Real-time ink on paper. The engine owns its canvas (appended to `container`),
 * listens to the pointer itself and keeps the ink attached to the page while
 * it scrolls.
 */
export class InkEngine {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.Camera();
  private readonly quad: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly settings: Settings;
  private readonly materials: Record<
    'splat' | 'advect' | 'curl' | 'vorticity' | 'divergence' | 'scale' | 'pressure' | 'gradient' | 'stamp' | 'display',
    THREE.ShaderMaterial
  >;

  private velocity!: DoubleTarget;
  private dye!: DoubleTarget;
  private pressure!: DoubleTarget;
  private divergence!: THREE.WebGLRenderTarget;
  private curl!: THREE.WebGLRenderTarget;

  private width = 1;
  private height = 1;
  private builtWidth = 0;
  private builtHeight = 0;
  private frame = 0;
  private lastTime = 0;
  private lastScroll = 0;
  private running = false;
  private resizeTimer = 0;

  private readonly queue: Splat[] = [];
  private pointer = { x: 0.5, y: 0.5, seen: false, lastMove: -Infinity };
  private brush = { x: 0.5, y: 0.5, ready: false };
  private readonly coarse: boolean;

  private resistTexture: THREE.CanvasTexture | null = null;
  private pageHeight = 1;

  private stampTexture: THREE.CanvasTexture | null = null;
  private stampLeft = 0;
  private stampDuration = 1;
  private stampAmount = 0;

  /** Called when the GPU context is lost; the page should fall back to a static look. */
  onContextLost: (() => void) | null = null;

  constructor(
    private readonly container: HTMLElement,
    quality: InkQuality,
  ) {
    this.settings = SETTINGS[quality];
    this.coarse = window.matchMedia('(pointer: coarse)').matches;

    this.canvas = document.createElement('canvas');
    this.canvas.setAttribute('aria-hidden', 'true');
    this.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block';
    container.appendChild(this.canvas);

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
    });
    this.renderer.autoClear = false;

    // One oversized triangle covers the screen; every pass is a fragment shader.
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));

    const material = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>) =>
      new THREE.ShaderMaterial({
        vertexShader: shaders.VERTEX,
        fragmentShader,
        uniforms,
        depthTest: false,
        depthWrite: false,
      });
    const texel = () => ({ value: new THREE.Vector2() });
    const tex = () => ({ value: null as THREE.Texture | null });

    this.materials = {
      splat: material(shaders.SPLAT, {
        uTarget: tex(),
        uAspect: { value: 1 },
        uPoint: { value: new THREE.Vector2() },
        uValue: { value: new THREE.Vector3() },
        uRadius: { value: 0.001 },
      }),
      advect: material(shaders.ADVECT, {
        uVelocity: tex(),
        uSource: tex(),
        uTexel: texel(),
        uShift: { value: new THREE.Vector2() },
        uDt: { value: 0.016 },
        uDissipation: { value: 0 },
      }),
      curl: material(shaders.CURL, { uVelocity: tex(), uTexel: texel() }),
      vorticity: material(shaders.VORTICITY, {
        uVelocity: tex(),
        uCurl: tex(),
        uTexel: texel(),
        uStrength: { value: VORTICITY },
        uDt: { value: 0.016 },
      }),
      divergence: material(shaders.DIVERGENCE, { uVelocity: tex(), uTexel: texel() }),
      scale: material(shaders.SCALE, { uSource: tex(), uValue: { value: 0.8 } }),
      pressure: material(shaders.PRESSURE, { uPressure: tex(), uDivergence: tex(), uTexel: texel() }),
      gradient: material(shaders.GRADIENT_SUBTRACT, { uPressure: tex(), uVelocity: tex(), uTexel: texel() }),
      stamp: material(shaders.STAMP, { uTarget: tex(), uMask: tex(), uAmount: { value: 0 } }),
      display: material(shaders.DISPLAY, {
        uDye: tex(),
        uResist: tex(),
        uTexel: texel(),
        uScroll: { value: 0 },
        uPage: { value: new THREE.Vector3(0, 1, 0) },
        uPaper: { value: srgb(PAPER) },
        uInk: { value: srgb(INK) },
        uCinnabar: { value: srgb(CINNABAR) },
      }),
    };

    this.quad = new THREE.Mesh(geometry, this.materials.display);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);

    this.resize(true);
    this.lastScroll = scrollState.y;

    window.addEventListener('pointermove', this.onPointerMove, { passive: true });
    window.addEventListener('pointerdown', this.onPointerDown, { passive: true });
    window.addEventListener('resize', this.onResize);
    this.canvas.addEventListener('webglcontextlost', this.onLost);

    this.running = true;
    this.frame = requestAnimationFrame(this.tick);
  }

  // ───────────────────────────── public API ─────────────────────────────

  /** Queues a splat. Coordinates are 0–1 with the origin at the bottom-left. */
  splat(splat: Splat) {
    if (this.queue.length < 64) this.queue.push(splat);
  }

  /** A burst of cinnabar at a viewport position (in CSS pixels). */
  burst(clientX: number, clientY: number, strength = 1) {
    const x = clientX / this.width;
    const y = 1 - clientY / this.height;
    const spokes = 10;
    const turn = Math.random() * Math.PI;
    for (let i = 0; i < spokes; i++) {
      const angle = turn + (i / spokes) * Math.PI * 2;
      const reach = 0.012 + Math.random() * 0.01;
      this.splat({
        x: x + Math.cos(angle) * reach,
        y: y + Math.sin(angle) * reach * (this.width / this.height),
        dx: Math.cos(angle) * 260 * strength * (0.6 + Math.random() * 0.8),
        dy: Math.sin(angle) * 260 * strength * (0.6 + Math.random() * 0.8),
        ink: 0,
        red: 0.07 * strength,
        radius: 0.0005,
      });
    }
    this.splat({ x, y, dx: 0, dy: 0, ink: 0, red: 0.85 * strength, radius: 0.0011 });
  }

  /**
   * Lets a mask (white = pigment) soak into the paper over `duration` seconds.
   * The mask must cover the viewport, top-left origin.
   */
  stamp(mask: HTMLCanvasElement, duration = 0.9, amount = 1.2) {
    this.stampTexture?.dispose();
    this.stampTexture = new THREE.CanvasTexture(mask);
    this.stampTexture.minFilter = THREE.LinearFilter;
    this.stampTexture.magFilter = THREE.LinearFilter;
    this.stampTexture.generateMipmaps = false;
    this.stampDuration = duration;
    this.stampLeft = duration;
    this.stampAmount = amount;
  }

  /**
   * Areas the ink must leave clean (small text). `mask` covers the whole page
   * — white where ink is repelled — and `pageHeight` is that page's height in
   * CSS pixels. Pass `null` to remove it.
   */
  setResist(mask: HTMLCanvasElement | null, pageHeight = 1) {
    this.resistTexture?.dispose();
    this.resistTexture = null;
    if (!mask) return;
    this.resistTexture = new THREE.CanvasTexture(mask);
    this.resistTexture.minFilter = THREE.LinearFilter;
    this.resistTexture.magFilter = THREE.LinearFilter;
    this.resistTexture.generateMipmaps = false;
    this.pageHeight = Math.max(1, pageHeight);
  }

  dispose() {
    this.running = false;
    cancelAnimationFrame(this.frame);
    window.clearTimeout(this.resizeTimer);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('resize', this.onResize);
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.disposeTargets();
    this.stampTexture?.dispose();
    this.resistTexture?.dispose();
    Object.values(this.materials).forEach((material) => material.dispose());
    this.quad.geometry.dispose();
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
    this.resizeTimer = window.setTimeout(() => this.resize(false), 140);
  };

  private onPointerMove = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return; // touch scrolls the page; taps still splash
    const x = event.clientX / this.width;
    const y = 1 - event.clientY / this.height;
    const now = performance.now();
    if (!this.pointer.seen) {
      this.pointer = { x, y, seen: true, lastMove: now };
      return;
    }
    const dx = x - this.pointer.x;
    const dy = y - this.pointer.y;
    const aspect = this.width / this.height;
    const distance = Math.hypot(dx * aspect, dy);
    if (distance > 0.0006) {
      // Fast moves would leave a dotted trail: fill the gap with evenly spaced splats.
      const steps = Math.min(8, Math.max(1, Math.ceil(distance / 0.014)));
      const ink = Math.min(0.24, 0.022 + distance * 3.2) / steps ** 0.5;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        this.splat({
          x: this.pointer.x + dx * t,
          y: this.pointer.y + dy * t,
          dx: (dx * aspect * SPLAT_FORCE) / steps,
          dy: (dy * SPLAT_FORCE) / steps,
          ink,
          red: 0,
          radius: 0.00014 + Math.min(0.0004, distance * 0.008),
        });
      }
    }
    this.pointer = { x, y, seen: true, lastMove: now };
  };

  private onPointerDown = (event: PointerEvent) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest('a, button, input, textarea, video')) return;
    this.burst(event.clientX, event.clientY);
  };

  // ───────────────────────────── sizing ─────────────────────────────

  private disposeTargets() {
    this.velocity?.dispose();
    this.dye?.dispose();
    this.pressure?.dispose();
    this.divergence?.dispose();
    this.curl?.dispose();
  }

  private resize(force: boolean) {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.width = width;
    this.height = height;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.settings.maxPixelRatio));
    this.renderer.setSize(width, height, false);

    // Mobile browsers resize the viewport whenever their toolbar slides away.
    // Rebuilding the grids would wipe the ink, so only do it for real changes.
    const sameWidth = width === this.builtWidth;
    const heightDrift = Math.abs(height - this.builtHeight) / Math.max(1, this.builtHeight);
    if (!force && sameWidth && heightDrift < 0.2) return;
    this.builtWidth = width;
    this.builtHeight = height;

    const aspect = width / height;
    const { simResolution, dyeResolution } = this.settings;
    const simWidth = Math.round(aspect >= 1 ? simResolution * aspect : simResolution);
    const simHeight = Math.round(aspect >= 1 ? simResolution : simResolution / aspect);
    const dyeWidth = Math.round(aspect >= 1 ? dyeResolution : dyeResolution * aspect);
    const dyeHeight = Math.round(aspect >= 1 ? dyeResolution / aspect : dyeResolution);

    this.disposeTargets();
    this.velocity = new DoubleTarget(simWidth, simHeight);
    this.pressure = new DoubleTarget(simWidth, simHeight);
    this.divergence = createTarget(simWidth, simHeight);
    this.curl = createTarget(simWidth, simHeight);
    this.dye = new DoubleTarget(dyeWidth, dyeHeight);
  }

  // ───────────────────────────── simulation ─────────────────────────────

  private pass(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.scene, this.camera);
  }

  private applySplat(splat: Splat) {
    const { splat: material } = this.materials;
    const uniforms = material.uniforms;
    const aspect = this.width / this.height;
    uniforms.uAspect.value = aspect;
    uniforms.uPoint.value.set(splat.x, splat.y);
    uniforms.uRadius.value = splat.radius * (aspect > 1 ? aspect : 1);

    if (splat.dx !== 0 || splat.dy !== 0) {
      uniforms.uTarget.value = this.velocity.read.texture;
      uniforms.uValue.value.set(splat.dx, splat.dy, 0);
      this.pass(material, this.velocity.write);
      this.velocity.swap();
    }
    if (splat.ink !== 0 || splat.red !== 0) {
      uniforms.uTarget.value = this.dye.read.texture;
      uniforms.uValue.value.set(splat.ink, splat.red, 0);
      this.pass(material, this.dye.write);
      this.dye.swap();
    }
  }

  /** A slow, wandering brush keeps the page alive when nobody is drawing. */
  private autoBrush(time: number) {
    const idle = performance.now() - this.pointer.lastMove > 2400;
    if (!idle && !this.coarse) {
      this.brush.ready = false;
      return;
    }
    const t = time * 0.001;
    const x = 0.5 + 0.34 * Math.sin(t * 0.37 + 1.3) + 0.07 * Math.sin(t * 1.9);
    const y = 0.52 + 0.27 * Math.sin(t * 0.29 + 0.4) + 0.06 * Math.cos(t * 1.4);
    if (this.brush.ready) {
      const aspect = this.width / this.height;
      const dx = x - this.brush.x;
      const dy = y - this.brush.y;
      // The brush presses and lifts, like a hand writing.
      const pressure = 0.5 + 0.5 * Math.sin(t * 0.83);
      this.splat({
        x,
        y,
        dx: dx * aspect * SPLAT_FORCE * 1.6,
        dy: dy * SPLAT_FORCE * 1.6,
        ink: 0.012 + 0.036 * pressure * pressure,
        red: 0,
        radius: 0.00014 + 0.00034 * pressure,
      });
    }
    this.brush = { x, y, ready: true };
  }

  private step(dt: number, shift: number) {
    const m = this.materials;
    const vTexel = this.velocity.texel;

    while (this.queue.length) this.applySplat(this.queue.shift()!);

    m.curl.uniforms.uVelocity.value = this.velocity.read.texture;
    m.curl.uniforms.uTexel.value.copy(vTexel);
    this.pass(m.curl, this.curl);

    m.vorticity.uniforms.uVelocity.value = this.velocity.read.texture;
    m.vorticity.uniforms.uCurl.value = this.curl.texture;
    m.vorticity.uniforms.uTexel.value.copy(vTexel);
    m.vorticity.uniforms.uDt.value = dt;
    this.pass(m.vorticity, this.velocity.write);
    this.velocity.swap();

    m.divergence.uniforms.uVelocity.value = this.velocity.read.texture;
    m.divergence.uniforms.uTexel.value.copy(vTexel);
    this.pass(m.divergence, this.divergence);

    // Start the solve from a fraction of the previous pressure: it converges faster.
    m.scale.uniforms.uSource.value = this.pressure.read.texture;
    this.pass(m.scale, this.pressure.write);
    this.pressure.swap();

    m.pressure.uniforms.uDivergence.value = this.divergence.texture;
    m.pressure.uniforms.uTexel.value.copy(vTexel);
    for (let i = 0; i < this.settings.pressureIterations; i++) {
      m.pressure.uniforms.uPressure.value = this.pressure.read.texture;
      this.pass(m.pressure, this.pressure.write);
      this.pressure.swap();
    }

    m.gradient.uniforms.uPressure.value = this.pressure.read.texture;
    m.gradient.uniforms.uVelocity.value = this.velocity.read.texture;
    m.gradient.uniforms.uTexel.value.copy(vTexel);
    this.pass(m.gradient, this.velocity.write);
    this.velocity.swap();

    const advect = m.advect.uniforms;
    advect.uTexel.value.copy(vTexel);
    advect.uDt.value = dt;
    advect.uShift.value.set(0, shift);

    advect.uVelocity.value = this.velocity.read.texture;
    advect.uSource.value = this.velocity.read.texture;
    advect.uDissipation.value = VELOCITY_DISSIPATION;
    this.pass(m.advect, this.velocity.write);
    this.velocity.swap();

    advect.uVelocity.value = this.velocity.read.texture;
    advect.uSource.value = this.dye.read.texture;
    advect.uDissipation.value = DYE_DISSIPATION;
    this.pass(m.advect, this.dye.write);
    this.dye.swap();

    if (this.stampTexture && this.stampLeft > 0) {
      const slice = Math.min(dt, this.stampLeft);
      // Ease the flow in and out so the name blooms rather than pops.
      const phase = 1 - this.stampLeft / this.stampDuration;
      const envelope = Math.sin(Math.PI * Math.min(1, phase + 0.08));
      m.stamp.uniforms.uTarget.value = this.dye.read.texture;
      m.stamp.uniforms.uMask.value = this.stampTexture;
      m.stamp.uniforms.uAmount.value = (this.stampAmount * slice * envelope * 1.6) / this.stampDuration;
      this.pass(m.stamp, this.dye.write);
      this.dye.swap();
      this.stampLeft -= slice;
      if (this.stampLeft <= 0) {
        this.stampTexture.dispose();
        this.stampTexture = null;
      }
    }
  }

  private tick = (time: number) => {
    if (!this.running) return;
    this.frame = requestAnimationFrame(this.tick);

    const dt = Math.min(1 / 30, Math.max(1 / 240, (time - this.lastTime) / 1000 || 1 / 60));
    this.lastTime = time;

    const scroll = scrollState.y;
    const shift = (scroll - this.lastScroll) / this.height;
    this.lastScroll = scroll;

    this.autoBrush(time);
    this.step(dt, shift);

    const display = this.materials.display.uniforms;
    display.uDye.value = this.dye.read.texture;
    display.uTexel.value.copy(this.dye.texel);
    display.uScroll.value = scroll * this.renderer.getPixelRatio();
    display.uResist.value = this.resistTexture;
    display.uPage.value.set(scroll / this.pageHeight, this.height / this.pageHeight, this.resistTexture ? 1 : 0);
    this.pass(this.materials.display, null);
  };
}
