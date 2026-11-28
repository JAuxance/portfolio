'use client';

import { animate, createTimeline, splitText, stagger } from 'animejs';
import { motion, useMotionTemplate, useScroll, useSpring, useTransform } from 'motion/react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { profile, stela, trajectory } from '../shared/content';
import { Hanzi } from '../shared/hanzi';
import { CurtainLink, UniverseSwitch } from '../shared/lab-nav';
import { useTier, useUniverse } from '../shared/quality';
import { useSmoothScroll } from '../shared/scroll';
import { InkEngine } from './ink-engine';

/* ─────────────────────────── helpers ─────────────────────────── */

/** Draws one line of display type on a 2D canvas exactly where the DOM lays it out. */
function drawLine(ctx: CanvasRenderingContext2D, line: HTMLElement, scale: number, offsetY: number) {
  const rect = line.getBoundingClientRect();
  const style = getComputedStyle(line);
  const fontSize = parseFloat(style.fontSize) * scale;
  ctx.font = `${style.fontStyle} ${style.fontWeight} ${fontSize}px ${style.fontFamily}`;
  if ('letterSpacing' in ctx) {
    (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing =
      `${(parseFloat(style.letterSpacing) || 0) * scale}px`;
  }
  ctx.textBaseline = 'alphabetic';
  const text = line.dataset.text ?? line.textContent ?? '';
  const metrics = ctx.measureText(text);
  const fontBox = metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent;
  const baseline = (rect.top + offsetY) * scale + (rect.height * scale - fontBox) / 2 + metrics.fontBoundingBoxAscent;
  ctx.fillText(text, (rect.left + parseFloat(style.paddingLeft || '0')) * scale, baseline);
}

/** White-on-black mask of the name, laid out exactly where the DOM draws it. */
function buildNameMask(lines: HTMLElement[]): HTMLCanvasElement {
  const scale = Math.min(1, 1100 / window.innerWidth);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(window.innerWidth * scale);
  canvas.height = Math.round(window.innerHeight * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // Soft and wide: the ink should read as a halo bleeding out of the letters,
  // not as a second, blurry copy of them.
  ctx.fillStyle = '#fff';
  ctx.shadowColor = '#fff';
  ctx.shadowBlur = 26 * scale;
  lines.forEach((line) => drawLine(ctx, line, scale, 0));
  return canvas;
}

/**
 * Page-sized mask telling the ink engine where pigment must not settle.
 *  - red channel: small text blocks (`data-resist`) — bare paper, always.
 *  - green channel: display type (`data-ink-line`) — no cinnabar under it.
 */
function buildResistMask(): { canvas: HTMLCanvasElement; pageHeight: number } {
  const pageHeight = document.documentElement.scrollHeight;
  const scale = 1 / 6;
  const pad = 18;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(window.innerWidth * scale));
  canvas.height = Math.max(1, Math.round(pageHeight * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.globalCompositeOperation = 'lighter';

  ctx.fillStyle = '#f00';
  ctx.shadowColor = '#f00';
  ctx.shadowBlur = 5;
  document.querySelectorAll<HTMLElement>('[data-resist]').forEach((element) => {
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    ctx.beginPath();
    ctx.roundRect(
      (rect.left - pad) * scale,
      (rect.top + window.scrollY - pad) * scale,
      (rect.width + pad * 2) * scale,
      (rect.height + pad * 2) * scale,
      4,
    );
    ctx.fill();
  });

  // Glyph-shaped, widened by the shadow so the halo clears the letter edges.
  ctx.fillStyle = '#0f0';
  ctx.shadowColor = '#0f0';
  ctx.shadowBlur = 10;
  document.querySelectorAll<HTMLElement>('[data-ink-line]').forEach((line) => {
    for (let pass = 0; pass < 3; pass++) drawLine(ctx, line, scale, window.scrollY);
  });
  return { canvas, pageHeight };
}

/** A few strokes sweeping along the name, as if a brush had just written it. */
function writeGesture(engine: InkEngine, lines: HTMLElement[]): number[] {
  const timers: number[] = [];
  lines.forEach((line, index) => {
    const rect = line.getBoundingClientRect();
    const steps = 16;
    for (let i = 0; i <= steps; i++) {
      timers.push(
        window.setTimeout(
          () => {
            const t = i / steps;
            const x = (rect.left + rect.width * t) / window.innerWidth;
            const wobble = Math.sin(t * Math.PI * 3 + index) * rect.height * 0.16;
            const y = 1 - (rect.top + rect.height * 0.55 + wobble) / window.innerHeight;
            engine.splat({ x, y, dx: 70, dy: Math.cos(t * Math.PI * 3 + index) * 34, ink: 0.012, red: 0, radius: 0.0005 });
          },
          120 + index * 260 + i * 38,
        ),
      );
    }
  });
  return timers;
}

function Word({ text, start, className }: { text: string; start: number; className?: string }) {
  return (
    <span className={`block whitespace-nowrap ${className ?? ''}`} data-ink-line data-text={text} aria-hidden>
      {[...text].map((char, i) => (
        <span className="char-mask" key={i}>
          <span className="char-rise" style={{ '--i': i, '--rise-start': `${start}ms` } as CSSProperties}>
            {char}
          </span>
        </span>
      ))}
    </span>
  );
}

/** A hand-drawn vertical line: straight enough to read as a rule, wobbly enough to read as ink. */
const ROUTE_PATH = (() => {
  let d = 'M 12 0';
  for (let y = 40; y <= 1000; y += 40) {
    const x = 12 + Math.sin(y * 0.021) * 3.2 + Math.sin(y * 0.057 + 1.3) * 1.6;
    d += ` L ${x.toFixed(2)} ${y}`;
  }
  return d;
})();

const STATION_MARK: Record<string, string> = {
  past: 'bg-ink',
  current: 'bg-cinnabar ring-4 ring-cinnabar/25',
  planned: 'border border-ink bg-paper',
  goal: 'border border-cinnabar bg-paper rotate-45',
};

/* ─────────────────────────── page ─────────────────────────── */

export function EncreSample() {
  useUniverse('encre');
  const tier = useTier();
  useSmoothScroll(tier === 'high' || tier === 'medium');

  const stageRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<InkEngine | null>(null);
  const nameRef = useRef<HTMLHeadingElement>(null);
  const abstractRef = useRef<HTMLParagraphElement>(null);
  const sealRef = useRef<HTMLDivElement>(null);
  const [sealInked, setSealInked] = useState(false);
  const [staticPaper, setStaticPaper] = useState(false);

  /* Ink simulation */
  useEffect(() => {
    if (!tier) return;
    if (tier === 'low' || !stageRef.current) {
      setStaticPaper(true);
      return;
    }
    let engine: InkEngine;
    try {
      engine = new InkEngine(stageRef.current, tier);
    } catch {
      setStaticPaper(true);
      return;
    }
    engine.onContextLost = () => setStaticPaper(true);
    engineRef.current = engine;

    let cancelled = false;
    let timers: number[] = [];
    let resistTimer = 0;
    const refreshResist = () => {
      const { canvas, pageHeight } = buildResistMask();
      engine.setResist(canvas, pageHeight);
    };
    // Layout shifts (fonts, split lines, viewport) move the text: redraw the mask.
    const observer = new ResizeObserver(() => {
      window.clearTimeout(resistTimer);
      resistTimer = window.setTimeout(refreshResist, 180);
    });
    observer.observe(document.body);

    void document.fonts.ready.then(() => {
      if (cancelled) return;
      refreshResist();
      if (!nameRef.current || window.scrollY > window.innerHeight * 0.5) return;
      const lines = Array.from(nameRef.current.querySelectorAll<HTMLElement>('[data-ink-line]'));
      engine.stamp(buildNameMask(lines), 1.2, 0.2);
      timers = writeGesture(engine, lines);
    });

    return () => {
      cancelled = true;
      observer.disconnect();
      window.clearTimeout(resistTimer);
      timers.forEach((timer) => window.clearTimeout(timer));
      engine.dispose();
      engineRef.current = null;
    };
  }, [tier]);

  /* Intro choreography */
  useEffect(() => {
    if (!tier) return;
    const meta = document.querySelectorAll<HTMLElement>('.intro-meta');
    const seal = sealRef.current;
    if (tier === 'low') {
      meta.forEach((element) => (element.style.opacity = '1'));
      if (seal) {
        seal.style.opacity = '1';
        seal.style.transform = 'rotate(-7deg)';
      }
      setSealInked(true);
      return;
    }
    const lines = abstractRef.current ? splitText(abstractRef.current, { lines: { wrap: 'clip' } }) : null;
    const timeline = createTimeline({ defaults: { ease: 'outExpo' } });
    timeline.add(meta, { opacity: [0, 1], y: [16, 0], duration: 900, delay: stagger(80) }, 650);
    if (lines) timeline.add(lines.lines, { y: ['115%', '0%'], duration: 1100, delay: stagger(90) }, 800);
    if (seal) {
      timeline.add(seal, { opacity: [0, 1], scale: [1.8, 1], rotate: [-20, -7], duration: 420, ease: 'outBack(2.2)' }, 1500);
      timeline.call(() => {
        setSealInked(true);
        const rect = seal.getBoundingClientRect();
        engineRef.current?.burst(rect.left + rect.width / 2, rect.top + rect.height / 2, 0.55);
      }, 1680);
    }
    return () => {
      timeline.revert();
      lines?.revert();
    };
  }, [tier]);

  /* Section title: the variable font gains weight as it scrolls into place */
  const worksTitle = useRef<HTMLHeadingElement>(null);
  const { scrollYProgress: titleProgress } = useScroll({ target: worksTitle, offset: ['start 96%', 'start 30%'] });
  const weight = useTransform(titleProgress, [0, 1], [140, 640]);
  const softness = useTransform(titleProgress, [0, 1], [100, 0]);
  const titleAxes = useMotionTemplate`"wght" ${weight}, "SOFT" ${softness}`;

  /* Project media: revealed by spreading ink blots, rippling under the cursor */
  const mediaRef = useRef<HTMLDivElement>(null);
  const blotsRef = useRef<HTMLDivElement>(null);
  const warpRef = useRef<SVGFEDisplacementMapElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const cardTextRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const media = mediaRef.current;
    const blots = blotsRef.current;
    const warp = warpRef.current;
    if (!tier || !media || !blots || !warp) return;

    const setBlots = (a: number, b: number, c: number, d: number) => {
      blots.style.setProperty('--b1', String(a));
      blots.style.setProperty('--b2', String(b));
      blots.style.setProperty('--b3', String(c));
      blots.style.setProperty('--b4', String(d));
    };
    if (tier === 'low') {
      setBlots(100, 100, 100, 100);
      if (cardTextRef.current) cardTextRef.current.style.opacity = '1';
      return;
    }

    const state = { a: 0, b: 0, c: 0, d: 0, warp: 110 };
    const apply = () => {
      setBlots(state.a, state.b, state.c, state.d);
      warp.setAttribute('scale', state.warp.toFixed(1));
    };
    apply();

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        media.style.filter = 'url(#ink-warp)';
        void videoRef.current?.play().catch(() => undefined);
        animate(state, { a: 100, duration: 2100, ease: 'out(3)', onUpdate: apply });
        animate(state, { b: 100, duration: 2000, delay: 180, ease: 'out(3)' });
        animate(state, { c: 100, duration: 1900, delay: 360, ease: 'out(3)' });
        animate(state, { d: 100, duration: 1800, delay: 520, ease: 'out(3)' });
        animate(state, {
          warp: 0,
          duration: 2300,
          ease: 'inOut(2)',
          onUpdate: apply,
          onComplete: () => {
            media.style.filter = 'none';
          },
        });
        if (cardTextRef.current) {
          animate(cardTextRef.current, { opacity: [0, 1], y: [28, 0], duration: 1100, delay: 500, ease: 'outExpo' });
        }
      },
      { threshold: 0.3 },
    );
    observer.observe(media);

    const ripple = () => {
      if (state.warp > 1 || state.a < 100) return;
      media.style.filter = 'url(#ink-warp)';
      animate(state, {
        warp: [0, 26, 0],
        duration: 1300,
        ease: 'inOut(2)',
        onUpdate: apply,
        onComplete: () => {
          media.style.filter = 'none';
        },
      });
    };
    media.addEventListener('pointerenter', ripple);
    return () => {
      observer.disconnect();
      media.removeEventListener('pointerenter', ripple);
    };
  }, [tier]);

  /* Trajectory: the line draws itself as the list scrolls by */
  const routeRef = useRef<HTMLOListElement>(null);
  const { scrollYProgress: routeProgress } = useScroll({ target: routeRef, offset: ['start 80%', 'end 55%'] });
  const routeLength = useSpring(routeProgress, { stiffness: 90, damping: 24 });

  return (
    <div className="relative">
      {/* The engine mounts its canvas here. Negative z-index, no stacking context
          between it and the text: the "difference" blending needs to see the ink. */}
      <div ref={stageRef} aria-hidden className="pointer-events-none fixed inset-0 -z-10" />
      {staticPaper && <div aria-hidden className="encre-static pointer-events-none fixed inset-0 -z-10" />}

      <svg aria-hidden width="0" height="0" className="absolute">
        <defs>
          <filter id="ink-warp" x="-12%" y="-12%" width="124%" height="124%">
            <feTurbulence type="fractalNoise" baseFrequency="0.009 0.014" numOctaves="2" seed="11" result="noise" />
            <feDisplacementMap ref={warpRef} in="SourceGraphic" in2="noise" scale="0" xChannelSelector="R" yChannelSelector="G" />
          </filter>
          <filter id="seal-rough" x="-10%" y="-10%" width="120%" height="120%">
            <feTurbulence type="fractalNoise" baseFrequency="0.55" numOctaves="2" seed="3" result="grain" />
            <feDisplacementMap in="SourceGraphic" in2="grain" scale="3.4" xChannelSelector="R" yChannelSelector="G" />
          </filter>
        </defs>
      </svg>

      {/* Above the hero section, which starts at the very top and would swallow its clicks. */}
      <header className="absolute inset-x-0 top-0 z-10 flex items-start justify-between px-5 pt-5 md:px-10 md:pt-8">
        <div data-resist className="intro-meta opacity-0">
          <CurtainLink href="/lab" className="label-mono">
            ← Lab
          </CurtainLink>
        </div>
        <nav aria-label="Sections" data-resist className="label-mono intro-meta hidden gap-8 opacity-0 md:flex">
          <a href="#travaux" className="hover:underline hover:underline-offset-4">Travaux</a>
          <a href="#parcours" className="hover:underline hover:underline-offset-4">Parcours</a>
          <a href="#contact" className="hover:underline hover:underline-offset-4">Contact</a>
        </nav>
        <div data-resist className="intro-meta opacity-0">
          <UniverseSwitch active="encre" />
        </div>
      </header>

      <main>
        {/* 一 — hero */}
        <section className="relative flex min-h-[100svh] flex-col justify-end px-5 pb-7 md:px-10 md:pb-10">
          <div data-resist className="intro-meta absolute left-5 top-20 flex items-center gap-3 opacity-0 md:left-10 md:top-28">
            <Hanzi char="一" className="h-7 w-7" play={sealInked} label="Un" />
            <span className="label-mono">Accueil</span>
          </div>

          <ul data-resist className="label-mono intro-meta absolute right-5 top-20 space-y-1.5 text-right opacity-0 md:right-10 md:top-28">
            <li>N° 01 — Portfolio 2026</li>
            <li className="hidden md:list-item">{profile.role}</li>
            <li className="hidden md:list-item">FR / EN</li>
          </ul>

          <div className="relative w-fit">
            <h1
              ref={nameRef}
              aria-label={`${profile.firstName} ${profile.lastName}`}
              className="ink-text font-serif text-[clamp(4.4rem,20.5vw,20rem)] leading-[0.8] tracking-[-0.035em]"
            >
              <Word text={profile.firstName} start={320} />
              <Word text={profile.lastName} start={520} className="italic md:pl-[11vw]" />
            </h1>
            <div
              ref={sealRef}
              className="absolute right-0 top-[-42%] opacity-0 md:right-[-3%] md:top-[4%]"
            >
              <div
                className="relative grid aspect-square w-[clamp(3.5rem,7.2vw,7rem)] place-items-center bg-cinnabar text-paper"
                style={{ filter: 'url(#seal-rough)' }}
              >
                <span aria-hidden className="absolute inset-[7%] border border-paper/70" />
                <Hanzi char="学" className="w-[74%]" play={sealInked} strokeGap={150} strokeDuration={360} label="学 — apprendre" />
              </div>
            </div>
          </div>

          <div className="mt-7 flex flex-col gap-6 md:mt-9 md:flex-row md:items-end md:justify-between">
            <p ref={abstractRef} data-resist className="max-w-[34rem] text-[0.98rem] leading-[1.6] md:text-[1.05rem]">
              {profile.abstract}
            </p>
            <p data-resist className="label-mono intro-meta shrink-0 opacity-0">
              <span className="hidden md:inline">Bougez la souris — cliquez pour le cinabre — </span>défilez ↓
            </p>
          </div>
        </section>

        {/* 二 — work */}
        <section id="travaux" className="relative px-5 py-28 md:px-10 md:py-44">
          <div className="flex items-end gap-4 md:gap-8">
            <Hanzi char="二" className="ink-text h-[clamp(2.6rem,6vw,5.5rem)] w-[clamp(2.6rem,6vw,5.5rem)] shrink-0" label="Deux" />
            <motion.h2
              ref={worksTitle}
              style={{ fontVariationSettings: titleAxes }}
              data-ink-line
              className="ink-text font-display text-[clamp(3.4rem,12vw,11rem)] leading-[0.86] tracking-[-0.035em]"
            >
              Travaux
            </motion.h2>
            <p data-resist className="label-mono mb-3 ml-auto hidden md:block">04 projets — sélection</p>
          </div>

          <article className="mt-14 grid gap-8 md:mt-24 md:grid-cols-12 md:gap-10">
            <div ref={mediaRef} className="relative md:col-span-8">
              <div ref={blotsRef} className="ink-blots aspect-[16/10] overflow-hidden bg-ink">
                <video
                  ref={videoRef}
                  src={stela.video}
                  muted
                  loop
                  playsInline
                  preload="metadata"
                  aria-label="Aperçu de Stela"
                  className="h-full w-full object-cover"
                />
              </div>
            </div>
            <div ref={cardTextRef} data-resist className="flex flex-col justify-end opacity-0 md:col-span-4">
              <p className="label-mono">
                {stela.index} — {stela.status}
              </p>
              <h3 className="mt-4 font-serif text-[clamp(3.2rem,6.4vw,6rem)] leading-[0.9] tracking-[-0.02em]">
                {stela.name}
              </h3>
              <p className="mt-5 max-w-md text-[0.98rem] leading-[1.6]">{stela.tagline}</p>
              <ul className="label-mono mt-6 flex flex-wrap gap-2">
                {stela.stack.map((item) => (
                  <li key={item} className="border border-current px-2.5 py-1.5">
                    {item}
                  </li>
                ))}
              </ul>
              <a
                href={stela.repo}
                target="_blank"
                rel="noreferrer"
                className="label-mono group mt-8 inline-flex w-fit items-center gap-3 border-b border-current pb-1.5"
              >
                Voir le code
                <span aria-hidden className="transition-transform duration-500 ease-[var(--ease-out-expo)] group-hover:translate-x-2">
                  →
                </span>
              </a>
            </div>
          </article>
        </section>

        {/* 三 — trajectory */}
        <section id="parcours" className="relative px-5 py-24 md:px-10 md:py-40">
          <div className="flex items-end gap-4 md:gap-8">
            <Hanzi char="三" className="ink-text h-[clamp(2.6rem,6vw,5.5rem)] w-[clamp(2.6rem,6vw,5.5rem)] shrink-0" label="Trois" />
            <h2 data-ink-line className="ink-text font-display text-[clamp(3.4rem,12vw,11rem)] font-[560] leading-[0.86] tracking-[-0.035em]">
              Parcours
            </h2>
          </div>

          <ol ref={routeRef} className="relative mt-14 max-w-4xl md:ml-[14vw] md:mt-24">
            <svg
              aria-hidden
              viewBox="0 0 24 1000"
              preserveAspectRatio="none"
              className="ink-text absolute left-0 top-0 h-full w-6 overflow-visible"
            >
              <motion.path
                d={ROUTE_PATH}
                fill="none"
                stroke="currentColor"
                strokeWidth={2.2}
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
                style={{ pathLength: routeLength }}
              />
            </svg>
            {trajectory.map((station) => (
              <motion.li
                key={station.title}
                data-resist
                className="relative py-6 pl-12 md:py-8 md:pl-16"
                initial={{ opacity: 0, x: 26 }}
                whileInView={{ opacity: 1, x: 0 }}
                viewport={{ once: true, amount: 0.6 }}
                transition={{ duration: 0.9, ease: [0.16, 1, 0.3, 1] }}
              >
                <span aria-hidden className={`absolute left-[6px] top-[2.35rem] h-3 w-3 md:top-[3rem] ${STATION_MARK[station.state]}`} />
                <p className="label-mono">
                  {station.year}
                  {station.state === 'current' && ' — en cours'}
                </p>
                <h3 className="mt-2 font-serif text-[clamp(1.9rem,4.4vw,3.6rem)] leading-[1.02] tracking-[-0.015em]">
                  {station.title}
                </h3>
                {station.note && <p className="mt-2 max-w-md text-[0.98rem] leading-[1.6]">{station.note}</p>}
              </motion.li>
            ))}
          </ol>
        </section>

        {/* 四 — contact */}
        <footer id="contact" className="relative px-5 pb-8 pt-24 md:px-10 md:pb-10 md:pt-40">
          <div className="flex items-end gap-4 md:gap-8">
            <Hanzi char="四" className="ink-text h-[clamp(2.6rem,6vw,5.5rem)] w-[clamp(2.6rem,6vw,5.5rem)] shrink-0" label="Quatre" />
            <p data-resist className="label-mono mb-3">Contact</p>
          </div>
          <p data-ink-line className="ink-text mt-8 font-serif text-[clamp(3.6rem,15vw,15rem)] italic leading-[0.84] tracking-[-0.035em]">
            Écrivons-nous.
          </p>
          <div data-resist className="mt-10 flex w-fit flex-col gap-4 md:flex-row md:items-center md:gap-10">
            <a href={`mailto:${profile.email}`} className="font-serif text-[clamp(1.6rem,3.4vw,2.8rem)] underline decoration-1 underline-offset-[0.2em]">
              {profile.email}
            </a>
            <a href={profile.github} target="_blank" rel="noreferrer" className="label-mono hover:underline hover:underline-offset-4">
              GitHub ↗
            </a>
            <a href={profile.x} target="_blank" rel="noreferrer" className="label-mono hover:underline hover:underline-offset-4">
              X ↗
            </a>
          </div>
          <div data-resist className="label-mono mt-20 flex flex-wrap items-center justify-between gap-4 border-t border-current pt-5">
            <span>Échantillon A — Encre &amp; Cinabre</span>
            <CurtainLink href="/lab/latent" className="hover:underline hover:underline-offset-4">
              Passer à la nuit → Espace latent
            </CurtainLink>
          </div>
        </footer>
      </main>

      <noscript>
        <style>{'.intro-meta{opacity:1!important}'}</style>
      </noscript>
    </div>
  );
}
