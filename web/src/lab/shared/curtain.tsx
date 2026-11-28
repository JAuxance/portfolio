'use client';

import { usePathname, useRouter } from 'next/navigation';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from 'react';

/**
 * Page transition: an ink wash sweeps across the screen, the route changes
 * underneath, then the wash recedes. Drawn by one small fragment shader on an
 * overlay canvas that only renders while a transition is running.
 */

type CurtainApi = {
  /** Navigate to `href` behind a wash of the given colour (hex, e.g. `#050507`). */
  go: (href: string, color: string) => void;
};

const CurtainContext = createContext<CurtainApi | null>(null);

export function useCurtain(): CurtainApi {
  const api = useContext(CurtainContext);
  if (!api) throw new Error('useCurtain must be used inside <CurtainProvider>');
  return api;
}

const VERTEX = `
attribute vec2 aPosition;
void main() { gl_Position = vec4(aPosition, 0.0, 1.0); }
`;

const FRAGMENT = `
precision highp float;
uniform vec2 uRes;
uniform float uCover;
uniform float uReveal;
uniform vec3 uColor;
uniform float uSeed;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) {
  float amplitude = 0.5, sum = 0.0;
  for (int i = 0; i < 5; i++) {
    sum += amplitude * noise(p);
    p = p * 2.03 + 17.1;
    amplitude *= 0.5;
  }
  return sum;
}

void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 p = vec2(uv.x * uRes.x / uRes.y, uv.y);
  float broad = fbm(p * 2.1 + uSeed);
  float fine = fbm(p * 11.0 - uSeed);
  // The wash travels from the top-left corner to the bottom-right one.
  float axis = (uv.x * 0.85 + (1.0 - uv.y) * 0.4) / 1.25;
  float field = axis + (broad - 0.5) * 0.6 + (fine - 0.5) * 0.07;

  float coverAt = mix(-0.4, 1.45, uCover);
  float revealAt = mix(-0.4, 1.45, uReveal);
  float covered = 1.0 - smoothstep(coverAt - 0.006, coverAt + 0.006, field);
  float cleared = 1.0 - smoothstep(revealAt - 0.006, revealAt + 0.006, field);
  float alpha = covered * (1.0 - cleared);

  // A slightly denser band right behind the front, like pigment gathering at a wet edge.
  float rim = smoothstep(0.09, 0.0, coverAt - field) * covered;
  vec3 color = uColor * (1.0 - 0.18 * rim);
  gl_FragColor = vec4(color * alpha, alpha);
}
`;

function hexToRgb(hex: string): [number, number, number] {
  const value = parseInt(hex.replace('#', ''), 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

type Painter = {
  draw: (cover: number, reveal: number) => void;
  setColor: (hex: string) => void;
  reseed: () => void;
  resize: () => void;
  dispose: () => void;
};

function createPainter(canvas: HTMLCanvasElement): Painter | null {
  const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false });
  if (!gl) return null;

  const compile = (type: number, source: string) => {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    return shader;
  };
  const program = gl.createProgram()!;
  gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);

  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const position = gl.getAttribLocation(program, 'aPosition');
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const uRes = uniform('uRes');
  const uCover = uniform('uCover');
  const uReveal = uniform('uReveal');
  const uColor = uniform('uColor');
  const uSeed = uniform('uSeed');

  gl.clearColor(0, 0, 0, 0);

  const painter: Painter = {
    resize() {
      const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
      const width = Math.round(window.innerWidth * ratio);
      const height = Math.round(window.innerHeight * ratio);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      gl.viewport(0, 0, width, height);
      gl.uniform2f(uRes, width, height);
    },
    setColor(hex) {
      const [r, g, b] = hexToRgb(hex);
      gl.uniform3f(uColor, r, g, b);
    },
    reseed() {
      gl.uniform1f(uSeed, Math.random() * 40);
    },
    draw(cover, reveal) {
      gl.uniform1f(uCover, cover);
      gl.uniform1f(uReveal, reveal);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      // The canvas outlives this painter (React re-runs effects in development),
      // so release the GPU objects but keep the context itself alive.
      gl.deleteProgram(program);
      gl.deleteBuffer(buffer);
    },
  };
  return painter;
}

const COVER_MS = 820;
const REVEAL_MS = 980;

export function CurtainProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const painterRef = useRef<Painter | null>(null);
  const state = useRef({ busy: false, covered: false, frame: 0, safety: 0 });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    painterRef.current = createPainter(canvas);
    return () => {
      cancelAnimationFrame(state.current.frame);
      window.clearTimeout(state.current.safety);
      painterRef.current?.dispose();
      painterRef.current = null;
    };
  }, []);

  /** Animates one uniform from 0 to 1 and resolves when it is done. */
  const run = useCallback((duration: number, paint: (t: number) => void) => {
    return new Promise<void>((resolve) => {
      const start = performance.now();
      const tick = (now: number) => {
        const t = Math.min(1, (now - start) / duration);
        paint(easeInOut(t));
        if (t < 1) state.current.frame = requestAnimationFrame(tick);
        else resolve();
      };
      state.current.frame = requestAnimationFrame(tick);
    });
  }, []);

  const reveal = useCallback(async () => {
    const painter = painterRef.current;
    const canvas = canvasRef.current;
    if (!painter || !canvas || !state.current.covered) return;
    state.current.covered = false;
    window.clearTimeout(state.current.safety);
    await run(REVEAL_MS, (t) => painter.draw(1, t));
    canvas.style.visibility = 'hidden';
    state.current.busy = false;
  }, [run]);

  const go = useCallback(
    (href: string, color: string) => {
      if (state.current.busy) return;
      const painter = painterRef.current;
      const canvas = canvasRef.current;
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (!painter || !canvas || reduced) {
        router.push(href);
        return;
      }
      state.current.busy = true;
      // Lets the current page react while the wash comes in (e.g. particles scatter).
      window.dispatchEvent(new CustomEvent('curtain:leave'));
      router.prefetch(href);
      painter.resize();
      painter.setColor(color);
      painter.reseed();
      canvas.style.visibility = 'visible';
      void run(COVER_MS, (t) => painter.draw(t, 0)).then(() => {
        state.current.covered = true;
        router.push(href);
        // Never leave the screen covered if the navigation stalls.
        state.current.safety = window.setTimeout(() => void reveal(), 5000);
      });
    },
    [router, run, reveal],
  );

  // The new route has rendered: let it settle for a few frames, then uncover it.
  useEffect(() => {
    if (!state.current.covered) return;
    window.scrollTo(0, 0);
    const timer = window.setTimeout(() => void reveal(), 260);
    return () => window.clearTimeout(timer);
  }, [pathname, reveal]);

  const api = useMemo(() => ({ go }), [go]);

  return (
    <CurtainContext.Provider value={api}>
      {children}
      <canvas
        ref={canvasRef}
        aria-hidden
        className="pointer-events-none fixed inset-0 z-[100] h-full w-full"
        style={{ visibility: 'hidden' }}
      />
    </CurtainContext.Provider>
  );
}
