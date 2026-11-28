/**
 * GLSL for the ink simulation: a "stable fluids" solver (advection, vorticity
 * confinement, pressure projection) carrying two pigments — black ink in the
 * red channel, cinnabar in the green one — and a display pass that renders
 * them as wet ink soaking into grained paper.
 */

export const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/** Adds a soft round splat (velocity impulse or pigment) around a point. */
export const SPLAT = /* glsl */ `
uniform sampler2D uTarget;
uniform float uAspect;
uniform vec2 uPoint;
uniform vec3 uValue;
uniform float uRadius;
varying vec2 vUv;
void main() {
  vec2 p = vUv - uPoint;
  p.x *= uAspect;
  vec3 base = texture2D(uTarget, vUv).xyz;
  gl_FragColor = vec4(base + exp(-dot(p, p) / uRadius) * uValue, 1.0);
}
`;

/**
 * Moves a field along the velocity field. \`uShift\` slides everything with the
 * page scroll so ink stays attached to the paper; what leaves the screen is lost.
 */
export const ADVECT = /* glsl */ `
uniform sampler2D uVelocity;
uniform sampler2D uSource;
uniform vec2 uTexel;
uniform vec2 uShift;
uniform float uDt;
uniform float uDissipation;
varying vec2 vUv;
void main() {
  vec2 coord = vUv - uDt * texture2D(uVelocity, vUv).xy * uTexel - uShift;
  vec4 result = texture2D(uSource, coord);
  float inside = step(0.0, coord.x) * step(coord.x, 1.0) * step(0.0, coord.y) * step(coord.y, 1.0);
  gl_FragColor = result * inside / (1.0 + uDissipation * uDt);
}
`;

export const CURL = /* glsl */ `
uniform sampler2D uVelocity;
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  float L = texture2D(uVelocity, vUv - vec2(uTexel.x, 0.0)).y;
  float R = texture2D(uVelocity, vUv + vec2(uTexel.x, 0.0)).y;
  float T = texture2D(uVelocity, vUv + vec2(0.0, uTexel.y)).x;
  float B = texture2D(uVelocity, vUv - vec2(0.0, uTexel.y)).x;
  gl_FragColor = vec4(0.5 * (R - L - T + B), 0.0, 0.0, 1.0);
}
`;

/** Vorticity confinement: puts back the small curls that advection smooths away. */
export const VORTICITY = /* glsl */ `
uniform sampler2D uVelocity;
uniform sampler2D uCurl;
uniform vec2 uTexel;
uniform float uStrength;
uniform float uDt;
varying vec2 vUv;
void main() {
  float L = texture2D(uCurl, vUv - vec2(uTexel.x, 0.0)).x;
  float R = texture2D(uCurl, vUv + vec2(uTexel.x, 0.0)).x;
  float T = texture2D(uCurl, vUv + vec2(0.0, uTexel.y)).x;
  float B = texture2D(uCurl, vUv - vec2(0.0, uTexel.y)).x;
  float C = texture2D(uCurl, vUv).x;
  vec2 force = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
  force /= length(force) + 0.0001;
  force *= uStrength * C;
  force.y *= -1.0;
  vec2 velocity = texture2D(uVelocity, vUv).xy + force * uDt;
  gl_FragColor = vec4(clamp(velocity, vec2(-1000.0), vec2(1000.0)), 0.0, 1.0);
}
`;

export const DIVERGENCE = /* glsl */ `
uniform sampler2D uVelocity;
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  vec2 vL = vUv - vec2(uTexel.x, 0.0);
  vec2 vR = vUv + vec2(uTexel.x, 0.0);
  vec2 vT = vUv + vec2(0.0, uTexel.y);
  vec2 vB = vUv - vec2(0.0, uTexel.y);
  float L = texture2D(uVelocity, vL).x;
  float R = texture2D(uVelocity, vR).x;
  float T = texture2D(uVelocity, vT).y;
  float B = texture2D(uVelocity, vB).y;
  vec2 C = texture2D(uVelocity, vUv).xy;
  // Closed box: the fluid bounces off the screen edges.
  if (vL.x < 0.0) L = -C.x;
  if (vR.x > 1.0) R = -C.x;
  if (vT.y > 1.0) T = -C.y;
  if (vB.y < 0.0) B = -C.y;
  gl_FragColor = vec4(0.5 * (R - L + T - B), 0.0, 0.0, 1.0);
}
`;

/** Scales a field (used to carry a fraction of the previous pressure solution). */
export const SCALE = /* glsl */ `
uniform sampler2D uSource;
uniform float uValue;
varying vec2 vUv;
void main() {
  gl_FragColor = uValue * texture2D(uSource, vUv);
}
`;

/** One Jacobi iteration of the pressure solve. */
export const PRESSURE = /* glsl */ `
uniform sampler2D uPressure;
uniform sampler2D uDivergence;
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  float L = texture2D(uPressure, vUv - vec2(uTexel.x, 0.0)).x;
  float R = texture2D(uPressure, vUv + vec2(uTexel.x, 0.0)).x;
  float T = texture2D(uPressure, vUv + vec2(0.0, uTexel.y)).x;
  float B = texture2D(uPressure, vUv - vec2(0.0, uTexel.y)).x;
  float divergence = texture2D(uDivergence, vUv).x;
  gl_FragColor = vec4((L + R + B + T - divergence) * 0.25, 0.0, 0.0, 1.0);
}
`;

export const GRADIENT_SUBTRACT = /* glsl */ `
uniform sampler2D uPressure;
uniform sampler2D uVelocity;
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  float L = texture2D(uPressure, vUv - vec2(uTexel.x, 0.0)).x;
  float R = texture2D(uPressure, vUv + vec2(uTexel.x, 0.0)).x;
  float T = texture2D(uPressure, vUv + vec2(0.0, uTexel.y)).x;
  float B = texture2D(uPressure, vUv - vec2(0.0, uTexel.y)).x;
  vec2 velocity = texture2D(uVelocity, vUv).xy - vec2(R - L, T - B);
  gl_FragColor = vec4(velocity, 0.0, 1.0);
}
`;

/** Soaks pigment into the dye field from a mask (the name written in ink). */
export const STAMP = /* glsl */ `
uniform sampler2D uTarget;
uniform sampler2D uMask;
uniform float uAmount;
varying vec2 vUv;
void main() {
  vec4 base = texture2D(uTarget, vUv);
  float mask = texture2D(uMask, vUv).r;
  gl_FragColor = vec4(base.r + mask * uAmount, base.gba);
}
`;

/**
 * Paper + ink. Colours are handled in sRGB on purpose so the canvas matches the
 * CSS tokens exactly.
 */
export const DISPLAY = /* glsl */ `
uniform sampler2D uDye;
uniform sampler2D uResist;
uniform vec2 uTexel;
uniform float uScroll;
// Page-space mapping for the resist mask: x = scroll / page height,
// y = viewport height / page height, z = 1 when a mask is bound.
uniform vec3 uPage;
uniform vec3 uPaper;
uniform vec3 uInk;
uniform vec3 uCinnabar;
varying vec2 vUv;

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
  for (int i = 0; i < 4; i++) {
    sum += amplitude * noise(p);
    p = p * 2.02 + 13.7;
    amplitude *= 0.5;
  }
  return sum;
}

void main() {
  // Paper coordinates: the grain scrolls with the page, not with the screen.
  vec2 pp = vec2(gl_FragCoord.x, gl_FragCoord.y - uScroll);
  float tooth = noise(pp * 0.9);
  float fibre = fbm(vec2(pp.x * 0.019, pp.y * 0.11) + 3.0 * noise(pp * 0.004));
  float cloud = fbm(pp * 0.0032);
  vec3 paper = uPaper * (1.0 + 0.030 * (tooth - 0.5) + 0.012 * (fibre - 0.5) + 0.034 * (cloud - 0.5));
  vec2 q = vUv * 2.0 - 1.0;
  paper *= 1.0 - 0.028 * dot(q, q);

  vec2 dye = max(texture2D(uDye, vUv).rg, 0.0);
  vec2 dL = texture2D(uDye, vUv - vec2(uTexel.x, 0.0)).rg;
  vec2 dR = texture2D(uDye, vUv + vec2(uTexel.x, 0.0)).rg;
  vec2 dT = texture2D(uDye, vUv + vec2(0.0, uTexel.y)).rg;
  vec2 dB = texture2D(uDye, vUv - vec2(0.0, uTexel.y)).rg;
  float rimInk = length(vec2(dR.r - dL.r, dT.r - dB.r));
  float rimRed = length(vec2(dR.g - dL.g, dT.g - dB.g));

  // Resist: like masking fluid under a watercolour, small text keeps the paper
  // around it clean and the ink flows around it. The mask lives in page space.
  // Red channel: small text, repels everything. Green channel: display type,
  // repels only the cinnabar (inverted type over red would turn teal).
  float pageV = uPage.x + (1.0 - vUv.y) * uPage.y;
  vec2 mask = texture2D(uResist, vec2(vUv.x, 1.0 - pageV)).rg * uPage.z;
  float resist = smoothstep(0.2, 0.8, mask.r + (cloud - 0.5) * 0.35);
  float resistRed = smoothstep(0.15, 0.6, mask.g + (cloud - 0.5) * 0.25);
  float keep = 1.0 - 0.95 * resist;

  // Pigment settles into the paper tooth and gathers along wet edges.
  float settle = 0.72 + 0.56 * tooth;
  float ink = 1.0 - exp(-(dye.r * settle + rimInk * 1.9) * 2.6);
  // A gentle S-curve: washes stay pale, pools go properly black.
  ink = mix(ink, ink * ink * (3.0 - 2.0 * ink), 0.65);
  ink *= (0.93 + 0.07 * fibre) * keep;
  vec3 color = mix(paper, uInk, clamp(ink, 0.0, 1.0));

  float red = (1.0 - exp(-(dye.g * settle + rimRed * 1.5) * 2.9)) * keep * (1.0 - resistRed);
  vec3 cinnabar = mix(uCinnabar, uCinnabar * 0.78, smoothstep(0.55, 1.0, red));
  cinnabar *= 0.95 + 0.10 * (tooth - 0.5);
  color = mix(color, cinnabar, clamp(red, 0.0, 1.0) * (1.0 - 0.8 * ink));

  gl_FragColor = vec4(color, 1.0);
}
`;
