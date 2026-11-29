import { HANZI } from '../shared/hanzi-data';

/**
 * Target shapes for the particle field. Every generator returns one RGBA float
 * per particle: xyz = where the particle should sit, w = a stable random value
 * (used to stagger the morph between two shapes).
 */

export type View = {
  /** Visible width and height at the focus plane, in world units. */
  width: number;
  height: number;
  portrait: boolean;
};

export type Shapes = {
  targets: Float32Array[];
  /** How much each shape lets the whole field turn (0 = stays flat and readable). */
  spins: number[];
  /** Brightness of each shape: the more it concentrates particles, the lower. */
  exposures: number[];
  /** World positions of the labelled clusters in the embedding cloud. */
  anchors: [number, number, number][];
};

function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(random: () => number) {
  // Box–Muller
  const u = Math.max(1e-6, random());
  const v = random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Coordinates of the filled pixels of a canvas (every `step` pixels). */
function filledPixels(canvas: HTMLCanvasElement, step: number): { xs: number[]; ys: number[] } {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const xs: number[] = [];
  const ys: number[] = [];
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      if (data[(y * width + x) * 4 + 3] > 140) {
        xs.push(x);
        ys.push(y);
      }
    }
  }
  return { xs, ys };
}

/** Scatters particles over the filled pixels of `canvas`, fitted into a world-space box. */
export function fromCanvas(
  canvas: HTMLCanvasElement,
  count: number,
  box: { width: number; height: number; x: number; y: number },
  seed: number,
  depth = 0.05,
): Float32Array {
  const random = mulberry32(seed);
  const out = new Float32Array(count * 4);
  const { xs, ys } = filledPixels(canvas, 2);
  if (xs.length === 0) return out;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < xs.length; i++) {
    if (xs[i] < minX) minX = xs[i];
    if (xs[i] > maxX) maxX = xs[i];
    if (ys[i] < minY) minY = ys[i];
    if (ys[i] > maxY) maxY = ys[i];
  }
  const sourceWidth = Math.max(1, maxX - minX);
  const sourceHeight = Math.max(1, maxY - minY);
  const scale = Math.min(box.width / sourceWidth, box.height / sourceHeight);

  for (let i = 0; i < count; i++) {
    const pick = Math.floor(random() * xs.length);
    const px = xs[pick] + (random() - 0.5) * 2;
    const py = ys[pick] + (random() - 0.5) * 2;
    out[i * 4] = (px - minX - sourceWidth / 2) * scale + box.x;
    out[i * 4 + 1] = -(py - minY - sourceHeight / 2) * scale + box.y;
    out[i * 4 + 2] = gaussian(random) * depth;
    out[i * 4 + 3] = random();
  }
  return out;
}

function nameShape(count: number, view: View, lines: string[], fontFamily: string): Float32Array {
  const canvas = document.createElement('canvas');
  canvas.width = 1800;
  canvas.height = 900;
  const ctx = canvas.getContext('2d')!;
  const fontSize = 360;
  ctx.font = `800 ${fontSize}px ${fontFamily}, system-ui, sans-serif`;
  if ('letterSpacing' in ctx) (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = '-8px';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fff';
  lines.forEach((line, index) => {
    ctx.fillText(line, canvas.width / 2, canvas.height / 2 + (index - (lines.length - 1) / 2) * fontSize * 0.86);
  });
  return fromCanvas(
    canvas,
    count,
    {
      width: view.width * (view.portrait ? 0.9 : 0.74),
      height: view.height * (view.portrait ? 0.3 : 0.52),
      x: 0,
      y: view.height * (view.portrait ? 0.17 : 0.07),
    },
    11,
  );
}

function hanziShape(count: number, view: View, char: string): Float32Array {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d')!;
  // Stroke data uses a y-up coordinate system.
  ctx.setTransform(1, 0, 0, -1, 0, 900);
  ctx.fillStyle = '#fff';
  for (const stroke of HANZI[char]?.strokes ?? []) ctx.fill(new Path2D(stroke));
  const size = Math.min(view.width * (view.portrait ? 0.74 : 0.36), view.height * (view.portrait ? 0.4 : 0.66));
  return fromCanvas(
    canvas,
    count,
    {
      width: size,
      height: size,
      x: view.portrait ? 0 : -view.width * 0.22,
      y: view.portrait ? view.height * 0.2 : 0,
    },
    23,
    0.08,
  );
}

/** A small feed-forward network: bright nodes, edges weighted like trained connections. */
function networkShape(count: number, view: View): Float32Array {
  const random = mulberry32(37);
  const out = new Float32Array(count * 4);
  const layers = [5, 8, 10, 8, 4];
  const width = view.portrait ? view.width * 0.86 : Math.min(view.width * 0.5, 6.2);
  const height = view.portrait ? view.height * 0.36 : view.height * 0.62;
  const centerX = view.portrait ? 0 : view.width * 0.2;
  const centerY = view.portrait ? view.height * 0.2 : 0;

  const nodes: [number, number, number][][] = layers.map((size, layer) =>
    Array.from({ length: size }, (_, i) => [
      centerX + (layer / (layers.length - 1) - 0.5) * width,
      centerY + (size === 1 ? 0 : (i / (size - 1) - 0.5) * height * (0.55 + 0.45 * (size / 10))),
      (random() - 0.5) * 0.9,
    ]),
  );

  // A few strong connections, many faint ones.
  const edges: { from: [number, number, number]; to: [number, number, number]; weight: number }[] = [];
  let total = 0;
  for (let layer = 0; layer < nodes.length - 1; layer++) {
    for (const from of nodes[layer]) {
      for (const to of nodes[layer + 1]) {
        const weight = Math.pow(random(), 3.2) + 0.015;
        edges.push({ from, to, weight });
        total += weight;
      }
    }
  }
  const cumulative: number[] = [];
  let sum = 0;
  for (const edge of edges) {
    sum += edge.weight / total;
    cumulative.push(sum);
  }
  const allNodes = nodes.flat();

  for (let i = 0; i < count; i++) {
    let x: number;
    let y: number;
    let z: number;
    if (random() < 0.26) {
      const node = allNodes[Math.floor(random() * allNodes.length)];
      const radius = 0.075;
      x = node[0] + gaussian(random) * radius;
      y = node[1] + gaussian(random) * radius;
      z = node[2] + gaussian(random) * radius;
    } else {
      const pick = random();
      let low = 0;
      let high = cumulative.length - 1;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (cumulative[mid] < pick) low = mid + 1;
        else high = mid;
      }
      const edge = edges[low];
      const t = random();
      x = edge.from[0] + (edge.to[0] - edge.from[0]) * t + gaussian(random) * 0.012;
      y = edge.from[1] + (edge.to[1] - edge.from[1]) * t + gaussian(random) * 0.012;
      z = edge.from[2] + (edge.to[2] - edge.from[2]) * t + gaussian(random) * 0.012;
    }
    out[i * 4] = x;
    out[i * 4 + 1] = y;
    out[i * 4 + 2] = z;
    out[i * 4 + 3] = random();
  }
  return out;
}

/** Clusters of points, like word vectors projected into three dimensions. */
function cloudShape(count: number, view: View, clusterCount: number): { data: Float32Array; anchors: [number, number, number][] } {
  const random = mulberry32(53);
  const out = new Float32Array(count * 4);
  const spreadX = view.portrait ? view.width * 0.8 : view.width * 0.42;
  const spreadY = view.portrait ? view.height * 0.32 : view.height * 0.6;
  const centerX = view.portrait ? 0 : view.width * 0.17;
  const centerY = view.portrait ? view.height * 0.2 : 0;

  // Spread the clusters on a jittered ring so their labels never pile up.
  const anchors: [number, number, number][] = [];
  const sizes: number[] = [];
  for (let c = 0; c < clusterCount; c++) {
    const angle = (c / clusterCount) * Math.PI * 2 + (random() - 0.5) * 0.5;
    const reach = 0.42 + random() * 0.58;
    anchors.push([
      centerX + Math.cos(angle) * spreadX * 0.5 * reach,
      centerY + Math.sin(angle) * spreadY * 0.5 * reach,
      (random() - 0.5) * 2.2,
    ]);
    sizes.push(0.24 + random() * 0.26);
  }

  for (let i = 0; i < count; i++) {
    if (random() < 0.84) {
      const c = Math.floor(random() * clusterCount);
      if (random() < 0.5) {
        // A soft core…
        out[i * 4] = anchors[c][0] + gaussian(random) * sizes[c] * 0.7;
        out[i * 4 + 1] = anchors[c][1] + gaussian(random) * sizes[c] * 0.7;
        out[i * 4 + 2] = anchors[c][2] + gaussian(random) * sizes[c] * 0.7;
      } else {
        // …inside an evenly filled ball, so the cluster reads as a volume, not a dot.
        const u = random() * 2 - 1;
        const theta = random() * Math.PI * 2;
        const ring = Math.sqrt(1 - u * u);
        const radius = sizes[c] * 1.9 * Math.cbrt(random());
        out[i * 4] = anchors[c][0] + Math.cos(theta) * ring * radius;
        out[i * 4 + 1] = anchors[c][1] + u * radius;
        out[i * 4 + 2] = anchors[c][2] + Math.sin(theta) * ring * radius;
      }
    } else {
      out[i * 4] = centerX + (random() - 0.5) * spreadX * 1.15;
      out[i * 4 + 1] = centerY + (random() - 0.5) * spreadY * 1.15;
      out[i * 4 + 2] = (random() - 0.5) * 3;
    }
    out[i * 4 + 3] = random();
  }
  return { data: out, anchors };
}

function sphereShape(count: number, view: View): Float32Array {
  const random = mulberry32(71);
  const out = new Float32Array(count * 4);
  const radius = Math.min(view.width, view.height) * (view.portrait ? 0.3 : 0.26);
  const centerX = view.portrait ? 0 : view.width * 0.22;
  const centerY = view.portrait ? view.height * 0.2 : 0;
  const golden = Math.PI * (3 - Math.sqrt(5));
  const tilt = 0.42;

  for (let i = 0; i < count; i++) {
    let x: number;
    let y: number;
    let z: number;
    if (random() < 0.68) {
      const k = Math.floor(random() * count);
      const yy = 1 - (k / (count - 1)) * 2;
      const ring = Math.sqrt(Math.max(0, 1 - yy * yy));
      const theta = golden * k;
      const shell = radius * (1 + gaussian(random) * 0.012);
      x = Math.cos(theta) * ring * shell;
      y = yy * shell;
      z = Math.sin(theta) * ring * shell;
    } else {
      const angle = random() * Math.PI * 2;
      const distance = radius * (1.45 + Math.pow(random(), 1.6) * 0.75);
      const flat = gaussian(random) * radius * 0.012;
      x = Math.cos(angle) * distance;
      y = flat * Math.cos(tilt) + Math.sin(angle) * distance * Math.sin(tilt);
      z = Math.sin(angle) * distance * Math.cos(tilt) - flat * Math.sin(tilt);
    }
    out[i * 4] = x + centerX;
    out[i * 4 + 1] = y + centerY;
    out[i * 4 + 2] = z;
    out[i * 4 + 3] = random();
  }
  return out;
}

export function buildShapes(count: number, view: View, fontFamily: string, clusterCount: number): Shapes {
  const cloud = cloudShape(count, view, clusterCount);
  return {
    targets: [
      nameShape(count, view, ['AUXANCE', 'JOURDAN'], fontFamily),
      networkShape(count, view),
      cloud.data,
      hanziShape(count, view, '学'),
      sphereShape(count, view),
    ],
    spins: [0, 0.55, 1, 0, 1],
    exposures: [1.05, 0.3, 0.3, 0.24, 0.36],
    anchors: cloud.anchors,
  };
}
