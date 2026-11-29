'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import Lenis from 'lenis';
import type { ParticleEngine } from '@/lab/latent/particle-engine';
import { detectTier } from '@/lab/shared/quality';
import type { Lang } from './programs';

export type LiveProgram = {
  key: string;
  name: string;
  /** Full address of the running interface, language included. */
  src: string;
  /** Seconds it stays behind the owner's name before the next one takes its turn. */
  hold: number;
  /** Its mark, an image of its own copy: drawn in points behind the owner's name. */
  mark?: string;
  what: string;
  small: string;
  elsewhere?: { href: string; label: string };
};

const DESK = 1280; // the width a program is drawn at, at least
const PHONE = 390; // and on a narrow screen
const SETTLE = 450; // ms a program gets to draw its first screen before it is shown
const FULL = 3; // calm page: the first programs get a band each, the others share a row

const words = {
  fr: { programs: 'Programmes', open: 'Ouvrir', close: 'Fermer' },
  en: { programs: 'Programs', open: 'Open', close: 'Close' },
} as const;

/*
 * The page comes in two forms.
 *
 * « Windows » (high and medium tiers). The page is a plate laid over the
 * owner's programs, which run behind it. Whatever is written very large (his
 * name, each program's name) is cut out of the plate: the letters are windows
 * onto the program they name. A blob, cut out the same way, follows the
 * pointer; in a program's chapter it grows with the scroll until the plate is
 * gone and the program fills the window. Taken from the Awwwards portfolio
 * winners looked at on 2026-11-29: Podium's black dot and blob-shaped window,
 * the type-as-image of wodniack.dev, the work seen through a shaped opening
 * (jesperlandberg.com).
 *
 * « Calm » (low tier: reduced motion, software GPU, data saver; and before or
 * without the script). One band per program, the screen below its text.
 *
 * The markup is the same in both; `.site.windows` (set before first paint by
 * the script in page.tsx, confirmed here) switches the CSS in home.css.
 *
 * The cut-out is a blend mode: on a white plate, black ink blended with
 * `screen` shows what is behind it; on a black plate, white ink with
 * `multiply`. So the plate holds nothing but the page colour and that ink.
 */

let decided: boolean | null = null;

/** Whether the page is in its « windows » form. Decided once, at the first call. */
function windowed(): boolean {
  const site = document.querySelector('.site');
  // The script in page.tsx decided, before the first paint. The GPU is not asked here: taking the
  // class away after the page has shown would move everything on it (and the plate is plain CSS;
  // only the particle field needs the GPU, and it has its own fallback).
  if (decided === null) decided = !!site?.classList.contains('windows');
  // Every time: a `.site` element made later by React has not run the script that adds the class.
  site?.classList.toggle('windows', decided);
  return decided;
}

/*
 * The page shows and can be read at once; what is heavy (the particle field and its library, the
 * programs in their frames, the smooth scrolling) starts at the visitor's first move, or after
 * seven seconds without one. A program asked for by its address starts at once.
 */
let awake = false;
const sleepers = new Set<() => void>();
function wake() {
  if (awake) return;
  awake = true;
  for (const sleeper of sleepers) sleeper();
  sleepers.clear();
}
const WAKING = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'] as const;
function useAwake() {
  const [is, setIs] = useState(false);
  useEffect(() => {
    if (awake) {
      setIs(true);
      return;
    }
    const up = () => setIs(true);
    sleepers.add(up);
    const timer = window.setTimeout(wake, 7000);
    for (const type of WAKING) addEventListener(type, wake, { once: true, passive: true });
    return () => {
      sleepers.delete(up);
      window.clearTimeout(timer);
      for (const type of WAKING) removeEventListener(type, wake);
    };
  }, []);
  return is;
}

/*
 * « Quiet »: the form in which nothing moves by itself (no opening, drops, smooth scrolling,
 * leaning words, particle field or programs taking turns). It was given to visitors whose system
 * asks for less motion (`prefers-reduced-motion`), for one deployment. The owner then chose to
 * ignore that setting on this page (2026-11-29, option « 2 » of three put to him: many people
 * switch Windows' animations off for speed, not because motion troubles them, and they were
 * getting a lesser site without having asked). So everyone gets the full page, and this is off.
 * It is one switch, kept so that a « reduce the animations » control can turn it on one day:
 * every place that would hold back motion asks it.
 */
const quiet = () => false;

/** The pointer, for the blobs. One listener for the page. */
const pointer = { x: 0, y: 0, seen: false, bound: false, down: false, downAt: 0, held: 0 };
function watchPointer() {
  if (pointer.bound) return;
  pointer.bound = true;
  addEventListener(
    'pointermove',
    (event) => {
      if (event.pointerType === 'touch') return;
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      pointer.seen = true;
    },
    { passive: true },
  );
  // Holding the button down swells the blob; `held` lets a long press not count as a click.
  addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'touch' || event.button !== 0) return;
    pointer.down = true;
    pointer.downAt = performance.now();
  });
  const up = () => {
    if (pointer.down) pointer.held = performance.now() - pointer.downAt;
    pointer.down = false;
  };
  addEventListener('pointerup', up);
  addEventListener('pointercancel', up);
}

/** A press this long (ms) was to swell the blob, not to open the program under it. */
const LONG_PRESS = 280;

/**
 * The address a program is asked for. Behind the plate it takes the theme
 * opposite to the page's, so the letters cut out of a white page are dark and
 * those cut out of a black page are light; in a band it takes the page's.
 */
function themed(src: string, behindPlate: boolean) {
  // What the system says, unless the page was told (layout.tsx).
  const told = document.documentElement.dataset.theme;
  const light = told === 'light' || (told !== 'dark' && matchMedia('(prefers-color-scheme: light)').matches);
  const theme = light !== behindPlate ? 'light' : 'dark';
  const url = new URL(src, location.href);
  // Only a light or dark mode is replaced: a program given one of its own named themes keeps it.
  const given = url.searchParams.get('theme');
  // Nor is a mode the owner pinned for that program (`pin` in its address, see programs.ts).
  if (!url.searchParams.has('pin') && (given === null || given === 'dark' || given === 'light')) url.searchParams.set('theme', theme);
  return url.pathname + url.search;
}

/**
 * The page's theme, as a value that changes when it does: the system's scheme flips, or the
 * script in layout.tsx sets `data-theme` late (Dark Reader announcing itself after the frames
 * were made). The frames depend on it and are made again in the new theme.
 */
function useScheme() {
  const [scheme, setScheme] = useState('');
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: light)');
    const read = () => setScheme(`${document.documentElement.dataset.theme ?? ''}/${media.matches}`);
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    media.addEventListener('change', read);
    read();
    return () => {
      observer.disconnect();
      media.removeEventListener('change', read);
    };
  }, []);
  return scheme;
}

/** Draw the program at a desk's width and scale it to its box; at full size once opened. */
function fit(box: HTMLElement, open: boolean) {
  // Layout sizes: a band's screen is scaled while it scrolls in, and that must not change the fit.
  const w = box.clientWidth;
  const h = box.clientHeight;
  if (!w || !h) return;
  const width = open ? w : w < 560 ? PHONE : Math.max(DESK, w);
  const scale = w / width;
  box.style.setProperty('--k', String(scale));
  box.style.setProperty('--w', `${width}px`);
  box.style.setProperty('--h', `${Math.ceil(h / scale)}px`);
}

/** A frame for a program, loaded out of sight and shown once it has drawn. Made here, not by React. */
function makeFrame(box: HTMLElement, title: string, src: string, shown?: () => void) {
  const frame = document.createElement('iframe');
  frame.title = title;
  frame.inert = true;
  frame.tabIndex = -1;
  let timer = 0;
  frame.addEventListener('load', () => {
    timer = window.setTimeout(() => {
      frame.setAttribute('data-on', '');
      shown?.();
    }, SETTLE);
  });
  frame.src = src;
  box.append(frame);
  return {
    frame,
    remove: () => {
      window.clearTimeout(timer);
      frame.remove();
    },
  };
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/** The drops that trail the blob: [size against the blob, how fast each catches up]. */
const DROPS: [number, number][] = [
  [0.66, 0.2],
  [0.46, 0.075],
  [0.3, 0.045],
];

/**
 * The blob cut out of a plate. It is liquid: it trails the pointer with drops
 * that lag behind it, part from it when the pointer is fast and join it again,
 * and it swells while the button is held down. With `section`, it grows as
 * that section scrolls past until it has taken the whole plate, then draws
 * back to the pointer before the section leaves; the plate's word leans with
 * the speed of the scroll. With `intro` (the top of the page, once per load):
 * the page opens on a dot that beats until the program behind is there, bursts
 * open onto it, and closes back to leave the name. Runs only while its plate
 * is on screen.
 */
function useHole(
  active: boolean,
  pin: RefObject<HTMLElement | null>,
  hole: RefObject<HTMLElement | null>,
  rest: [number, number],
  section?: RefObject<HTMLElement | null>,
  intro?: boolean,
) {
  useEffect(() => {
    const box = pin.current;
    const blob = hole.current;
    if (!active || !box || !blob) return;
    watchPointer();
    const coarse = matchMedia('(pointer: coarse)').matches;
    const base = coarse ? 54 : 110;
    // Where the blob is, in the window's own coordinates, so scrolling a plate does not drag it.
    const at = { x: -1, y: -1 };
    const still = quiet();
    const drops = (still ? [] : DROPS).map(([size, speed]) => {
      const drop = document.createElement('div');
      drop.className = 'hole hole--drop';
      blob.after(drop);
      return { drop, size, speed, x: -1, y: -1 };
    });
    let shown = -1; // how far the plate is open, eased: a wheel moves the page in steps, the blob must not
    let born = 0; // when the blob first appeared: it grows out of nothing
    let press = 0;
    let lean = 0;
    let lastTop: number | null = null;
    let frame = 0;
    let visible = false;

    // The opening. Not when the page comes back already scrolled, or straight onto a program.
    let stage: 'dot' | 'burst' | 'over' = intro && !still && scrollY < 8 && !location.hash ? 'dot' : 'over';
    let began = 0; // when the visitor woke the page: the opening counts from there
    let burst = 0;
    const origin = { x: 0, y: 0 }; // where the opening bursts from, in the window's coordinates
    let readyAt = 0; // when what is behind the plate was first there
    let seed = 0; // the dot's radius as it bursts
    let sinceBurst = -1; // seconds
    let overAt = stage === 'over' ? -1e9 : 0; // when the opening ended: the drops come in after it
    if (intro) {
      if (stage === 'dot') box.setAttribute('data-intro', 'dot');
      else box.setAttribute('data-seen', '');
    }

    const place = (el: HTMLElement, x: number, y: number, radius: number) => {
      const r = Math.max(0, radius);
      el.style.width = el.style.height = `${(r * 2).toFixed(1)}px`;
      // `translate`, not `transform`: the stylesheet turns the blob with `rotate`, which is applied inside it.
      el.style.translate = `${(x - r).toFixed(1)}px ${(y - r).toFixed(1)}px`;
    };

    const tick = (now: number) => {
      frame = visible ? requestAnimationFrame(tick) : 0;
      if (!born) born = now;
      const view = box.getBoundingClientRect();
      const w = view.width;
      const h = view.height;
      let open = 0;
      if (section?.current) {
        const whole = section.current.getBoundingClientRect();
        const travel = whole.height - h;
        const passed = travel > 0 ? clamp((view.top - whole.top) / travel) : 0;
        // It takes the plate, holds while the program is there to be seen, then draws back to the
        // pointer before the section leaves: the next plate's blob is waiting at the same place.
        open = ease(clamp((passed - 0.05) / 0.4)) * (1 - ease(clamp((passed - 0.68) / 0.32)));
        // The word leans into the scroll, more the faster it goes, and stands back up.
        const speed = lastTop === null ? 0 : whole.top - lastTop;
        lastTop = whole.top;
        lean += ((still ? 0 : Math.max(-9, Math.min(9, speed * 0.16))) - lean) * 0.18;
        if (Math.abs(lean) < 0.01) lean = 0;
      }

      // The opening. Nothing before the visitor's first move; then a dot beats under the pointer
      // while what runs behind the plate is fetched, bursts from there over the whole plate, and
      // draws back to the pointer, leaving the name.
      let whole = 0; // how much of the whole plate the blob has taken (the opening only)
      if (stage === 'dot') {
        if (!began && awake) began = now;
        if (!readyAt && box.querySelector('[data-on]')) readyAt = now;
        // Not before what is behind has finished fading in (0.7 s): bursting onto a field that is
        // half there shows the bare ink behind it, a flash of one flat colour over the whole page.
        if (began && ((readyAt && now - readyAt > 800 && now - began > 500) || now - began > 6000)) {
          stage = 'burst';
          burst = now;
          seed = 13 + 4 * Math.sin((now - began) / 240);
          // Where it bursts from stays put, wherever the pointer goes meanwhile.
          origin.x = at.x < 0 ? view.left + w / 2 : at.x;
          origin.y = at.x < 0 ? view.top + h / 2 : at.y;
          box.setAttribute('data-intro', 'open');
        }
      }
      if (stage === 'burst') {
        const t = (now - burst) / 1000;
        sinceBurst = t;
        // Open in 0.9 s, what is behind alone for half a second, closed back in 1.1 s.
        // It starts slowly (an ease that began at full speed made the dot a large blob within one
        // frame: it read as a pop, not as growth).
        whole = t < 0.9 ? ease(t / 0.9) : t < 1.4 ? 1 : t < 2.5 ? 1 - ease((t - 1.4) / 1.1) : 0;
        if (t >= 0.9 && box.getAttribute('data-intro') === 'open') box.setAttribute('data-intro', 'back');
        if (t >= 2.5) {
          stage = 'over';
          overAt = now;
          born = now - 900; // the blob is already there: it does not grow out of nothing again
          box.removeAttribute('data-intro');
          box.setAttribute('data-seen', '');
        }
      }
      shown = shown < 0 || still ? open : shown + (open - shown) * 0.16;
      if (Math.abs(open - shown) < 0.0005) shown = open;

      // Every blob follows the pointer, on its plate or not (a plate cuts off what leaves it): as
      // one plate scrolls away under the pointer, the next one's blob is already there.
      const tx = pointer.seen ? pointer.x : view.left + w * rest[0];
      const ty = pointer.seen ? pointer.y : view.top + h * rest[1];
      if (at.x < 0) {
        at.x = tx;
        at.y = ty;
      }
      const lag = Math.hypot(tx - at.x, ty - at.y);
      // Quiet: the blob is where the pointer is, it does not glide after it.
      at.x += (tx - at.x) * (still ? 1 : 0.14);
      at.y += (ty - at.y) * (still ? 1 : 0.14);

      const pressed = pointer.down && pointer.seen ? Math.min(1, (now - pointer.downAt) / 1100) : 0;
      press += (pressed - press) * (pressed > press ? 0.1 : 0.06);
      const entered = still || (intro && stage !== 'over') ? 1 : 1 - Math.pow(1 - clamp((now - born) / 900), 4);
      // It swells while it is catching up and while it is pressed, and takes the plate as it opens.
      let small = (base + Math.min(70, lag * 0.22)) * (1 + press * 2.3) * entered;
      // Before the first move, nothing; then the beating dot, which grows in quickly.
      if (stage === 'dot') small = began ? (13 + 4 * Math.sin((now - began) / 240)) * Math.min(1, (now - began) / 300) : 0;
      // Wide open it is a porthole, not the whole window: the plate stays in the corners, so the
      // visitor is still on the page, looking into the program, and not shut inside it.
      // Sized so that it never shows the whole program at once, on any window: about two thirds
      // of the width and not quite the height. The rest is for the mouse to go and find.
      const porthole = small + (h * 0.4 + w * 0.1 - small) * shown;
      const px = at.x - view.left;
      const py = at.y - view.top;
      // Open, the porthole stays under the pointer: the visitor moves it over the program to look
      // around, the mouse is what discovers. Without a pointer (a finger) it settles in the middle.
      const pull = (pointer.seen ? 0.15 : 1) * shown;
      let x = px + (w / 2 - px) * pull;
      let y = py + (h / 2 - py) * pull;
      let radius = porthole;
      // For the whole of the burst, its very first frame included: there `whole` is still 0, and
      // without this the dot showed for one frame as the full-size blob (a flash).
      if (stage === 'burst' || whole > 0) {
        // The opening: around where it burst from, far enough to reach the farthest corner; as it
        // draws back, its centre returns to wherever the pointer is by then. No jump at either end.
        const ox = origin.x - view.left;
        const oy = origin.y - view.top;
        const reach = Math.hypot(Math.max(ox, w - ox), Math.max(oy, h - oy)) * 1.12;
        // It grows from the dot it was, and draws back to the blob it will be: equal when wide open.
        const from = sinceBurst < 0.9 ? seed : porthole;
        radius = from + (reach - from) * whole;
        x += (ox - x) * whole;
        y += (oy - y) * whole;
      }
      place(blob, x, y, radius);

      // The drops: each catches up at its own pace. Gone while the plate is open or opening.
      for (const item of drops) {
        if (item.x < 0) {
          item.x = tx;
          item.y = ty;
        }
        item.x += (tx - item.x) * item.speed;
        item.y += (ty - item.y) * item.speed;
        // None during the opening; after it they grow in, they do not pop.
        const settle = stage === 'over' ? 1 - Math.pow(1 - clamp((now - overAt) / 700), 3) : 0;
        const size = small * item.size * (1 - shown) * settle;
        place(item.drop, item.x - view.left, item.y - view.top, size);
      }
      box.style.setProperty('--open', shown.toFixed(3));
      box.toggleAttribute('data-peek', shown > 0.6); // the program can now be clicked (see Band)
      box.style.setProperty('--lean', lean.toFixed(2));
    };

    const observer = new IntersectionObserver((entries) => {
      visible = entries.some((entry) => entry.isIntersecting);
      if (visible && !frame) frame = requestAnimationFrame(tick);
    });
    observer.observe(box);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      visible = false;
      for (const item of drops) item.drop.remove();
      if (intro) {
        box.removeAttribute('data-intro');
        box.setAttribute('data-seen', '');
      }
    };
  }, [active, pin, hole, section, rest, intro]);
}

const HERO_REST: [number, number] = [0.78, 0.74];
const CHAPTER_REST: [number, number] = [0.5, 0.84];

/**
 * The top of the page: the owner's name. In « windows », the name is cut out
 * of the plate and his programs take turns behind it.
 */
export function Hero({ name, programs, still, children }: { name: string; programs: LiveProgram[]; still: boolean; children: ReactNode }) {
  const wrap = useRef<HTMLElement>(null);
  const pin = useRef<HTMLDivElement>(null);
  const screen = useRef<HTMLDivElement>(null);
  const hole = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState(false);
  /** The particle engine and what makes its shapes, once loaded; 'none' if they could not be. */
  const [field, setField] = useState<null | 'none' | { Engine: typeof ParticleEngine; fromCanvas: typeof import('@/lab/latent/targets').fromCanvas }>(null);
  const isAwake = useAwake();

  const scheme = useScheme();

  useEffect(() => {
    if (!live || !isAwake || field) return;
    // Quiet: no particle field (it never stops moving); one program stands behind the name.
    if (quiet()) {
      setField('none');
      return;
    }
    let gone = false;
    Promise.all([import('@/lab/latent/particle-engine'), import('@/lab/latent/targets')]).then(
      ([engine, targets]) => !gone && setField({ Engine: engine.ParticleEngine, fromCanvas: targets.fromCanvas }),
      () => !gone && setField('none'),
    );
    return () => {
      gone = true;
    };
  }, [live, isAwake, field]);

  useEffect(() => {
    const sparing = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
    if (!still && !sparing && programs.length && windowed()) setLive(true);
    // No opening will run: the name and the text are simply there.
    else pin.current?.setAttribute('data-seen', '');
  }, [still, programs]);

  // No section: the top of the page does not open with the scroll (the owner had that taken out,
  // it swallowed the marks the pointer finds there). Its plate scrolls away like any page.
  useHole(live, pin, hole, HERO_REST, undefined, true);

  // Behind the name: the particle field the owner asked back ("les points verts"), white points
  // that turn green while they move and that the pointer pushes around. His choice on 2026-11-29,
  // in place of the programs taking turns there (each has its chapter just below). If the GPU
  // refuses the simulation, the programs take turns as before.
  useEffect(() => {
    const box = screen.current;
    const head = pin.current;
    if (!live || !box || !head || !field) return;

    let engine: ParticleEngine | null = null;
    const fromCanvas = field === 'none' ? null : field.fromCanvas;
    try {
      // The full field on a desk, the lighter one on a phone or a weak GPU. `detectTier` says « low »
      // for a system that asks for less motion, which this page no longer follows: a desk is a desk.
      const tier = detectTier();
      const desk = !matchMedia('(max-width: 820px), (pointer: coarse)').matches;
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (field !== 'none') engine = new field.Engine(box, tier === 'high' || (tier === 'low' && reduced && desk) ? 'high' : 'medium', {
        parallax: 0.2,
        bloom: 0.22,
        accent: 0.3,
        reveal: 3.3, // half the window's height: a mark starts to gather well before the pointer is on it
        push: 0.3, // the pointer gathers here: it must not blow away what it is drawing
        // The colours of his two programs below: Manager's deep indigo for the ground, and points
        // that go from a pale lilac to Inigmah's pink while they move. In place of the void and the
        // green, which he asked to change ("pour les couleurs des points ou le fond il faudrait
        // trouver autre chose", 2026-11-29). On a black page the whole is turned over by CSS.
        colors: { ground: '#17142b', point: '#efe9ff', moving: '#ff5fae' },
      });
    } catch {
      engine = null;
    }
    if (engine && fromCanvas) {
      const field = engine;
      let timer = 0;
      let disposed = false;
      /** The programs whose mark is drawn, by their place: only those can be clicked. */
      const drawnAt = new Set<number>();
      // What the field does behind the plate. At rest it is a cloud spread over the whole window.
      // Where the pointer comes near one of the programs' places, the points rush there and draw
      // that program's mark and its name; they scatter again when the pointer leaves. A click on a
      // mark goes to the program's chapter: the top of the page is a map found with the mouse.
      // (The owner found the plain field empty, then names written in points "trop basic".)
      const font = getComputedStyle(head).fontFamily;
      const marked = programs.filter((program) => program.mark);
      const images = new Map<string, HTMLImageElement>();
      for (const program of marked) {
        const image = new Image();
        image.src = program.mark!;
        images.set(program.key, image);
      }
      // Each sheet of pixels is read for what is drawn on it: a mark on a filled tile (Balise's)
      // is the part that differs from the tile, a mark on nothing is whatever is opaque.
      const glyph = (image: HTMLImageElement, size: number) => {
        const tile = document.createElement('canvas');
        tile.width = tile.height = size;
        const ink = tile.getContext('2d', { willReadFrequently: true })!;
        // An SVG with a viewBox and no size has none of its own in Firefox: it takes the tile's.
        const own = image.naturalWidth > 0 && image.naturalHeight > 0;
        const scale = own ? Math.min(size / image.naturalWidth, size / image.naturalHeight) : 1;
        const w = own ? image.naturalWidth * scale : size;
        const h = own ? image.naturalHeight * scale : size;
        ink.drawImage(image, (size - w) / 2, (size - h) / 2, w, h);
        const pixels = ink.getImageData(0, 0, size, size);
        const data = pixels.data;
        // Light against dark, among what is opaque. If the two ends are far apart there is a tile
        // and a mark on it, and the mark is whichever of the two covers less. (Comparing with one
        // pixel of the tile fails on a tile with a gradient: Inigmah's goes from grey to black.)
        const light: number[] = [];
        for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 140) light.push(data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11);
        const sorted = Float32Array.from(light).sort();
        const low = sorted[Math.floor(sorted.length * 0.1)] ?? 0;
        const high = sorted[Math.floor(sorted.length * 0.9)] ?? 0;
        if (high - low > 80) {
          const cut = (low + high) / 2;
          const bright = light.filter((value) => value > cut).length;
          const markIsBright = bright < light.length - bright;
          for (let i = 0; i < data.length; i += 4) {
            const value = data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11;
            data[i + 3] = data[i + 3] > 140 && value > cut === markIsBright ? 255 : 0;
          }
          ink.putImageData(pixels, 0, 0);
        }
        return tile;
      };
      /** Where each program's mark stands, as shares of the window: [x, y]. */
      const PLACES: [number, number][] = [
        [0.15, 0.2],
        [0.85, 0.2],
        [0.83, 0.79],
        [0.5, 0.12],
        [0.56, 0.87],
      ];
      const fill = () => {
        if (disposed) return;
        drawnAt.clear();
        const view = field.view();
        const box = { width: view.width * 1.04, height: view.height * 1.04, x: 0, y: 0 };
        const sheet = document.createElement('canvas');
        sheet.width = 1600;
        sheet.height = Math.round((1600 * view.height) / view.width);
        const ctx = sheet.getContext('2d')!;
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, sheet.width, sheet.height);
        const spread = fromCanvas(sheet, field.count, box, 7, 1.2);
        ctx.clearRect(0, 0, sheet.width, sheet.height);
        // A mark in two opposite corners: everything keeps its place in the window.
        ctx.fillRect(0, 0, 2, 2);
        ctx.fillRect(sheet.width - 2, sheet.height - 2, 2, 2);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        const side = Math.round(sheet.height * 0.2);
        let drawn = 0;
        marked.slice(0, PLACES.length).forEach((program, index) => {
          const image = images.get(program.key)!;
          if (!image.complete) return;
          drawnAt.add(index);
          const [x, y] = PLACES[index];
          ctx.drawImage(glyph(image, side), x * sheet.width - side / 2, y * sheet.height - side * 0.62);
          ctx.font = `700 ${Math.round(sheet.height * 0.044)}px ${font}`;
          ctx.fillText(program.name, x * sheet.width, y * sheet.height + side * 0.46);
          drawn += 1;
        });
        const marks = drawn ? fromCanvas(sheet, field.count, box, 11) : spread;
        field.setShapes([spread, marks], [0, 0], [1, 1]);
      };

      // A mark under the pointer can be clicked.
      const over = (event: { clientX: number; clientY: number }) => {
        const rect = head.getBoundingClientRect();
        return marked.slice(0, PLACES.length).find((_, index) => {
          if (!drawnAt.has(index)) return false;
          const [x, y] = PLACES[index];
          return Math.hypot(event.clientX - rect.left - x * rect.width, event.clientY - rect.top - y * rect.height) < rect.height * 0.17;
        });
      };
      const onMove = (event: PointerEvent) => head.toggleAttribute('data-mark', !!over(event));
      const onClick = (event: MouseEvent) => {
        const program = over(event);
        if (program && pointer.held < LONG_PRESS) document.dispatchEvent(new CustomEvent('site:go', { detail: program.key }));
      };
      head.addEventListener('pointermove', onMove);
      head.addEventListener('click', onClick);
      // Working the shapes out is heavy (hundreds of thousands of points, twice). It is done once,
      // when every mark has loaded, and before the field shows: done again for each mark as it
      // arrived, it stalled the page several times over, right in the middle of the opening.
      let first = true;
      const resize = new ResizeObserver(() => {
        if (first) {
          first = false; // the observer's own first call, not a change of size
          return;
        }
        window.clearTimeout(timer);
        timer = window.setTimeout(fill, 180);
      });
      resize.observe(box);
      let shown = 0;
      Promise.all([...images.values()].map((image) => image.decode().catch(() => undefined))).then(() => {
        if (disposed) return;
        fill();
        // The opening waits for something marked `data-on` behind the plate.
        shown = window.setTimeout(() => field.canvas.setAttribute('data-on', ''), 100);
      });
      // Drawn only while its plate is in the window and the tab is the one being looked at.
      let inView = true;
      const follow = () => (inView && !document.hidden ? field.resume() : field.pause());
      const watch = new IntersectionObserver((entries) => {
        inView = entries.some((entry) => entry.isIntersecting);
        follow();
      });
      watch.observe(head);
      document.addEventListener('visibilitychange', follow);
      field.onContextLost = () => field.canvas.remove();
      return () => {
        disposed = true;
        document.removeEventListener('visibilitychange', follow);
        window.clearTimeout(timer);
        window.clearTimeout(shown);
        resize.disconnect();
        watch.disconnect();
        head.removeEventListener('pointermove', onMove);
        head.removeEventListener('click', onClick);
        head.removeAttribute('data-mark');
        field.dispose();
      };
    }
    // Manager first: there is more to see in it than in a browser. Quiet, where this one stays for
    // good: the last program, Inigmah, whose pink makes the name's letters the most alive.
    let at = quiet() ? programs.length - 1 : Math.min(1, programs.length - 1);
    let timer = 0;
    let visible = true;
    let shown: ReturnType<typeof makeFrame> | null = null;
    let waiting: ReturnType<typeof makeFrame> | null = null;
    const put = () => {
      const program = programs[at % programs.length];
      waiting?.remove();
      const made = makeFrame(box, program.name, themed(program.src, true), () => {
        const before = shown;
        shown = made;
        waiting = null;
        window.setTimeout(() => before?.remove(), 700); // once the new one has faded in over it
      });
      waiting = made;
      timer = window.setTimeout(next, program.hold * 1000);
    };
    const next = () => {
      if (quiet()) return; // quiet: the program behind the name stays the same one
      if (!visible || document.hidden || programs.length < 2) {
        timer = window.setTimeout(next, 2000);
        return;
      }
      at += 1;
      put();
    };
    const resize = new ResizeObserver(() => fit(box, false));
    resize.observe(box);
    const watch = new IntersectionObserver((entries) => {
      visible = entries.some((entry) => entry.isIntersecting);
    });
    watch.observe(head);
    put();
    return () => {
      window.clearTimeout(timer);
      resize.disconnect();
      watch.disconnect();
      shown?.remove();
      waiting?.remove();
    };
  }, [live, programs, scheme, field]);

  return (
    <header className="hero-wrap" ref={wrap}>
      <div className="hero" ref={pin}>
        <div className="slot" aria-hidden="true">
          <div className="screen" ref={screen} />
        </div>
        <div className="plate">
          <h1>{name}</h1>
          <div className="hole" ref={hole} />
        </div>
        <div className="caption">{children}</div>
      </div>
    </header>
  );
}

/**
 * The owner's programs. A program is loaded when it comes near the window and
 * then stays: what the visitor did in it is not lost by scrolling on. On the
 * page it is a picture of the program at work, the frame is inert. Opening it
 * (the button or the program itself; `/#<name>` as an address) puts it over
 * the whole window, where it can be used; Close, Escape or Back bring the
 * page back.
 *
 * Nothing runs without the script, for a visitor who saves data, or when the
 * page is itself shown on a screen (`still`): the programs then stand as text.
 */
export function Programs({ programs, lang, still }: { programs: LiveProgram[]; lang: Lang; still: boolean }) {
  const t = words[lang];
  const [running, setRunning] = useState(false);
  const [plate, setPlate] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const current = useRef<string | null>(null);
  const from = useRef<DOMRect | null>(null);
  /** Whether opening added an entry to the history, which closing then takes back. */
  const pushed = useRef(false);
  /** A program is closing: a second Close, Escape or Back must not start another. */
  const closing = useRef(false);
  const scheme = useScheme();
  const isAwake = useAwake();
  useEffect(() => {
    current.current = open;
  }, [open]);

  useEffect(() => {
    const sparing = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
    const windows = windowed();
    if (still || sparing || !programs.length) {
      document.documentElement.classList.add('no-live');
      return;
    }
    setPlate(windows);
    const wanted = programs.find((item) => `#${item.key}` === location.hash);
    if (wanted) {
      wake(); // asked for by its address: no waiting for a first move
      document.getElementById(`slot-${wanted.key}`)?.scrollIntoView({ block: 'center', behavior: 'instant' });
      setOpen(wanted.key);
    }
    setRunning(true);
    document.documentElement.classList.add('live');
  }, [still, programs]);

  // « Windows », with a mouse or a trackpad: the page glides, so the blobs grow evenly.
  // A finger already scrolls smoothly. Stopped while a program is open: the wheel is the program's.
  const lenis = useRef<Lenis | null>(null);
  useEffect(() => {
    if (!plate || !isAwake || quiet() || matchMedia('(pointer: coarse)').matches) return;
    const made = new Lenis({ autoRaf: true, lerp: 0.1 });
    lenis.current = made;
    return () => {
      made.destroy();
      lenis.current = null;
    };
  }, [plate, isAwake]);

  // The top bar's links glide to their section and leave no address behind: an address in
  // the history would be where Back, which closes a program, takes the page.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const link = (event.target as Element).closest?.('.nav a[href^="#"]');
      const target = link && document.querySelector(link.getAttribute('href')!);
      if (!target) return;
      event.preventDefault();
      const calm = quiet();
      if (lenis.current) lenis.current.scrollTo(target as HTMLElement); // it reads `scroll-padding-top` itself
      else target.scrollIntoView({ behavior: calm ? 'instant' : 'smooth' });
    };
    // A mark clicked behind the owner's name (see Hero): to that program's chapter, far enough in
    // for its plate to be open.
    const onGo = (event: Event) => {
      const chapter = document.getElementById(`slot-${(event as CustomEvent<string>).detail}`)?.closest<HTMLElement>('.program');
      if (!chapter) return;
      const into = (chapter.offsetHeight - innerHeight) * 0.45;
      if (lenis.current) lenis.current.scrollTo(chapter, { offset: into });
      else scrollTo({ top: chapter.getBoundingClientRect().top + scrollY - 48 + into, behavior: quiet() ? 'instant' : 'smooth' });
    };
    document.addEventListener('click', onClick);
    document.addEventListener('site:go', onGo);
    return () => {
      document.removeEventListener('click', onClick);
      document.removeEventListener('site:go', onGo);
    };
  }, []);
  useEffect(() => {
    if (open) lenis.current?.stop();
    else lenis.current?.start();
  }, [open]);

  /** Where the visitor asked for the program: the opening spreads from there, and closes back to it. */
  const point = useRef<{ x: number; y: number } | null>(null);

  const openIt = useCallback(
    (key: string, at?: { x: number; y: number }) => {
      if (!running) return false;
      from.current = document.getElementById(`slot-${key}`)?.getBoundingClientRect() ?? null;
      point.current = at ?? null;
      setOpen(key);
      if (location.hash !== `#${key}`) {
        history.pushState(null, '', `#${key}`);
        pushed.current = true;
      }
      return true;
    },
    [running],
  );

  const plateRef = useRef(false);
  const programsRef = useRef(programs);
  useEffect(() => {
    plateRef.current = plate;
    programsRef.current = programs;
  }, [plate, programs]);

  const shut = useCallback(() => {
    if (closing.current) return;
    const key = current.current;
    const box = key && document.getElementById(`screen-${key}`);
    const target = key && document.getElementById(`slot-${key}`)?.getBoundingClientRect();
    const calm = quiet();
    if (!box || !target || calm) {
      setOpen(null);
      return;
    }
    const chapter = box.closest('.program');
    closing.current = true;
    const done = () => {
      closing.current = false;
      chapter?.removeAttribute('data-moving');
      // The address may have changed while it closed (Forward): it decides what is open.
      setOpen(programsRef.current.find((item) => `#${item.key}` === location.hash)?.key ?? null);
    };
    const rect = box.getBoundingClientRect();
    if (plateRef.current) {
      // The program closes as it opened, as a blob, and the plate is back under it meanwhile.
      chapter?.setAttribute('data-moving', '');
      box
        .animate(circle(rect, point.current, true), { duration: 520, easing: 'cubic-bezier(0.7, 0, 0.84, 0)' })
        .finished.then(done, done);
      return;
    }
    box
      .animate([{ clipPath: 'inset(0 round 0)' }, { clipPath: inset(rect, target) }], {
        duration: 420,
        easing: 'cubic-bezier(0.7, 0, 0.84, 0)',
      })
      .finished.then(done, done);
  }, []);

  const leave = useCallback(() => {
    if (closing.current) return;
    if (pushed.current) {
      pushed.current = false;
      history.back(); // the popstate below closes
    } else {
      // Arrived with the program's address: closing must not leave the site.
      history.replaceState(null, '', location.pathname + location.search);
      shut();
    }
  }, [shut]);

  // Back, or Escape, closes.
  useEffect(() => {
    if (!running) return;
    const onPop = () => {
      if (closing.current) return; // `done` in `shut` reads the address when the closing ends
      const wanted = programs.find((item) => `#${item.key}` === location.hash);
      if (wanted) {
        // Reached through the history, not by opening: there is no entry of ours to take back.
        pushed.current = false;
        setOpen(wanted.key);
      } else if (current.current) {
        pushed.current = false;
        shut();
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && current.current) leave();
    };
    addEventListener('popstate', onPop);
    addEventListener('keydown', onKey);
    return () => {
      removeEventListener('popstate', onPop);
      removeEventListener('keydown', onKey);
    };
  }, [running, programs, shut, leave]);

  // While a program is open, nothing behind it can take the focus: Tab goes from the program to
  // the bar above it and back. When it closes, the focus returns to the button that opens it.
  useEffect(() => {
    if (!open) return;
    const behind = [
      ...document.querySelectorAll<HTMLElement>(
        '.site > nav, .site main > :not(#programs), .site > footer, #programs .program:not([data-open]), #programs .program[data-open] .caption',
      ),
    ];
    for (const part of behind) part.inert = true;
    return () => {
      for (const part of behind) part.inert = false;
      document
        .getElementById(`slot-${open}`)
        ?.closest('.program')
        ?.querySelector<HTMLElement>('.actions a')
        ?.focus({ preventScroll: true });
    };
  }, [open]);

  // The screen grows from where it sat on the page to the whole window.
  useLayoutEffect(() => {
    const start = from.current;
    from.current = null;
    document.documentElement.toggleAttribute('data-stage', open !== null);
    const box = open && document.getElementById(`screen-${open}`);
    if (!box || !start) return;
    if (quiet()) return;
    if (plateRef.current) {
      // The plate stays under the program while it spreads over it.
      const chapter = box.closest('.program');
      const settled = () => chapter?.removeAttribute('data-moving');
      chapter?.setAttribute('data-moving', '');
      box
        .animate(circle(box.getBoundingClientRect(), point.current, false), {
          duration: 760,
          easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
        })
        .finished.then(settled, settled);
      return;
    }
    box.animate([{ clipPath: inset(box.getBoundingClientRect(), start) }, { clipPath: 'inset(0 round 0)' }], {
      duration: 640,
      easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
    });
  }, [open]);

  const band = (program: LiveProgram, index: number) => (
    <Band
      key={program.key}
      program={program}
      tint={index < FULL ? index % 2 === 0 : true}
      running={running}
      awake={isAwake}
      plate={plate}
      scheme={scheme}
      still={still}
      open={open === program.key}
      onOpen={openIt}
      onLeave={leave}
      openWord={t.open}
    />
  );
  const opened = programs.find((item) => item.key === open);

  return (
    <div id="programs" aria-label={t.programs}>
      {programs.slice(0, FULL).map(band)}
      {programs.length > FULL && <div className="tiles">{programs.slice(FULL).map((item, i) => band(item, FULL + i))}</div>}

      {opened && (
        <div className="stage-bar">
          <span className="stage-bar__name">{opened.name}</span>
          {opened.elsewhere && (
            <a className="text-link" href={opened.elsewhere.href} target="_blank" rel="noopener">
              {opened.elsewhere.label}
            </a>
          )}
          <button type="button" className="btn btn--ghost" onClick={leave}>
            {t.close}
          </button>
        </div>
      )}
    </div>
  );
}

function Band({
  program,
  tint,
  running,
  awake: isAwake,
  plate,
  scheme,
  still,
  open,
  onOpen,
  onLeave,
  openWord,
}: {
  program: LiveProgram;
  tint: boolean;
  running: boolean;
  /** The visitor has made a first move: the program may load (see `useAwake`). */
  awake: boolean;
  /** « Windows »: the program runs behind the plate its name is cut out of. */
  plate: boolean;
  /** Changes when the page's theme does: the frame is made again. */
  scheme: string;
  still: boolean;
  open: boolean;
  onOpen: (key: string, at?: { x: number; y: number }) => boolean;
  onLeave: () => void;
  openWord: string;
}) {
  const section = useRef<HTMLElement>(null);
  const pin = useRef<HTMLDivElement>(null);
  const screen = useRef<HTMLDivElement>(null);
  const hole = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const [near, setNear] = useState(false);
  const exists = running && (open || (isAwake && near));

  useHole(running && plate && !open, pin, hole, CHAPTER_REST, section);

  useEffect(() => {
    const box = section.current;
    if (!running || !box) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: '75% 0px' },
    );
    observer.observe(box);
    return () => observer.disconnect();
  }, [running]);

  useEffect(() => {
    const box = screen.current;
    if (!exists || !box) return;
    const made = makeFrame(box, program.name, themed(program.src, plate));
    frame.current = made.frame;
    return () => {
      made.remove();
      frame.current = null;
    };
  }, [exists, program, plate, scheme]);

  // Usable once opened, a picture otherwise.
  useEffect(() => {
    const made = frame.current;
    if (!made) return;
    made.inert = !open;
    made.tabIndex = open ? 0 : -1;
    if (!open) return;
    made.focus();
    // Keys now go to the program. Escape still closes, unless the program used it itself.
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) onLeave();
    };
    // Each document the frame loads has a window of its own: listen again on every load
    // (arriving at `/#name` opens the frame before its first document is there).
    let inside: Window | null = null;
    const listen = () => {
      inside?.removeEventListener('keydown', onKey);
      inside = made.contentWindow;
      inside?.addEventListener('keydown', onKey);
    };
    made.addEventListener('load', listen);
    listen();
    return () => {
      made.removeEventListener('load', listen);
      inside?.removeEventListener('keydown', onKey);
    };
  }, [open, exists, onLeave, scheme]);

  useEffect(() => {
    const box = screen.current;
    if (!exists || !box) return;
    const observer = new ResizeObserver(() => fit(box, open));
    observer.observe(box);
    fit(box, open);
    return () => observer.disconnect();
  }, [exists, open]);

  return (
    <section className={tint ? 'program program--tint' : 'program'} ref={section} data-open={open ? '' : undefined}>
      <div className="program__pin" ref={pin}>
        {!still && (
          <div className="slot" id={`slot-${program.key}`} data-open={open ? '' : undefined}>
            <div
              className="screen"
              id={`screen-${program.key}`}
              ref={screen}
              data-open={open ? '' : undefined}
              aria-hidden={open ? undefined : 'true'}
              onClick={(event) => {
                // The program itself opens it only once it is there to be seen: a click on the plate,
                // which lies over it, must not throw the visitor into a program. A long press was to
                // swell the blob. The calm form has no plate: there the screen always opens.
                const shown = plate ? parseFloat(pin.current?.style.getPropertyValue('--open') || '0') : 1;
                if (!open && shown > 0.6 && pointer.held < LONG_PRESS) onOpen(program.key, { x: event.clientX, y: event.clientY });
              }}
            />
          </div>
        )}
        <div className="plate">
          <h2>{program.name}</h2>
          <div className="hole" ref={hole} />
        </div>
        <div className="caption">
          <p className="program__what">{program.what}</p>
          <p className="program__small">{program.small}</p>
          <div className="actions">
            <a
              className="btn"
              href={program.src}
              aria-label={`${openWord} ${program.name}`}
              onClick={(event) => {
                // From the keyboard there is no point: the opening spreads from the button itself.
                const button = event.currentTarget.getBoundingClientRect();
                const at = event.detail ? { x: event.clientX, y: event.clientY } : { x: button.left + button.width / 2, y: button.top + button.height / 2 };
                if (onOpen(program.key, at)) event.preventDefault();
              }}
            >
              {openWord}
            </a>
            {program.elsewhere && (
              <a className="btn btn--ghost" href={program.elsewhere.href} target="_blank" rel="noopener">
                {program.elsewhere.label}
              </a>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

/** Keyframes that open `box` as a circle spreading from `at` (viewport coordinates), or close it back. */
function circle(box: DOMRect, at: { x: number; y: number } | null, closing: boolean) {
  const x = (at?.x ?? box.left + box.width / 2) - box.left;
  const y = (at?.y ?? box.top + box.height / 2) - box.top;
  const reach = Math.hypot(Math.max(x, box.width - x), Math.max(y, box.height - y)) + 2;
  const frames = [{ clipPath: `circle(0px at ${x}px ${y}px)` }, { clipPath: `circle(${reach}px at ${x}px ${y}px)` }];
  return closing ? frames.reverse() : frames;
}

/** A clip-path that cuts `box` down to `to` (both in viewport coordinates). */
function inset(box: DOMRect, to: DOMRect) {
  const top = Math.max(0, to.top - box.top);
  const left = Math.max(0, to.left - box.left);
  const right = Math.max(0, box.right - to.right);
  const bottom = Math.max(0, box.bottom - to.bottom);
  return `inset(${top}px ${right}px ${bottom}px ${left}px round 22px)`;
}
