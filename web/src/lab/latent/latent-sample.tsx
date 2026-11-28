'use client';

import { animate } from 'animejs';
import { motion } from 'motion/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { learning, manager, profile, vocabulary } from '../shared/content';
import { CurtainLink, UniverseSwitch } from '../shared/lab-nav';
import { useTier, useUniverse } from '../shared/quality';
import { scrollState, useSmoothScroll } from '../shared/scroll';
import { ParticleEngine } from './particle-engine';
import { buildShapes } from './targets';

const STAGES = ['Nom', 'Réseau', 'Embeddings', '学 — apprendre', 'Sphère'];
/** Viewport heights of scrolling spent on each shape. */
const STAGE_SCROLL = 1.2;
/** Decorative "attention" each stack word receives when the card is hovered. */
const ATTENTION = [0.91, 0.74, 0.58, 0.47];

const signed = (value: number) => `${value >= 0 ? '+' : '−'}${Math.abs(value).toFixed(2)}`;

function Reveal({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y: 34 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: false, amount: 0.35 }}
      transition={{ duration: 1, ease: [0.16, 1, 0.3, 1] }}
    >
      {children}
    </motion.div>
  );
}

function ProjectCard() {
  const redRef = useRef<SVGFEOffsetElement>(null);
  const blueRef = useRef<SVGFEOffsetElement>(null);
  const [hovered, setHovered] = useState(false);

  // Hover: the colour channels slip apart for an instant, like a signal glitch.
  const glitch = () => {
    setHovered(true);
    const state = { shift: 0 };
    animate(state, {
      shift: [0, 9, 0],
      duration: 620,
      ease: 'out(3)',
      onUpdate: () => {
        redRef.current?.setAttribute('dx', state.shift.toFixed(2));
        blueRef.current?.setAttribute('dx', (-state.shift).toFixed(2));
      },
    });
  };

  return (
    <article
      onPointerEnter={glitch}
      onPointerLeave={() => setHovered(false)}
      className="group relative w-full max-w-[34rem] border border-star/15 bg-void/75 p-4 md:p-5"
    >
      <svg aria-hidden width="0" height="0" className="absolute">
        <defs>
          <filter id="rgb-split" x="-5%" y="-5%" width="110%" height="110%" colorInterpolationFilters="sRGB">
            <feColorMatrix in="SourceGraphic" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="red" />
            <feOffset ref={redRef} in="red" dx="0" result="redShifted" />
            <feColorMatrix in="SourceGraphic" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="green" />
            <feColorMatrix in="SourceGraphic" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="blue" />
            <feOffset ref={blueRef} in="blue" dx="0" result="blueShifted" />
            <feBlend in="redShifted" in2="green" mode="screen" result="redGreen" />
            <feBlend in="redGreen" in2="blueShifted" mode="screen" />
          </filter>
        </defs>
      </svg>

      {(['left-0 top-0 border-l border-t', 'right-0 top-0 border-r border-t', 'left-0 bottom-0 border-l border-b', 'right-0 bottom-0 border-r border-b'] as const).map(
        (corner) => (
          <span key={corner} aria-hidden className={`absolute h-3 w-3 border-phosphor ${corner}`} />
        ),
      )}

      <div className="relative aspect-[16/10] overflow-hidden bg-star/5">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={manager.image}
          alt="Aperçu de Manager"
          loading="lazy"
          className="h-full w-full object-cover transition-transform duration-[1200ms] ease-[var(--ease-out-expo)] group-hover:scale-[1.04]"
          style={{ filter: 'url(#rgb-split)' }}
        />
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-40 mix-blend-overlay"
          style={{ backgroundImage: 'repeating-linear-gradient(0deg, rgb(255 255 255 / 0.08) 0 1px, transparent 1px 3px)' }}
        />
      </div>

      <div className="mt-5 flex items-baseline justify-between gap-4">
        <h3 className="text-[clamp(2rem,3.6vw,3rem)] font-semibold leading-none tracking-[-0.04em]">{manager.name}</h3>
        <p className="label-mono text-dim">
          <span className="text-phosphor">{manager.index}</span> — {manager.status}
        </p>
      </div>
      <p className="mt-3 text-[0.96rem] leading-[1.6] text-star/75">{manager.tagline}</p>

      <ul className="label-mono mt-5 space-y-2">
        {manager.stack.map((item, i) => (
          <li key={item} className="flex items-center gap-3">
            <span className="w-20 shrink-0">{item}</span>
            <span className="relative h-px flex-1 bg-star/12">
              <span
                className="absolute inset-y-0 left-0 bg-phosphor transition-[width] duration-700 ease-[var(--ease-out-expo)]"
                style={{ width: hovered ? `${ATTENTION[i] * 100}%` : '0%', transitionDelay: `${i * 70}ms` }}
              />
            </span>
            <span className={`w-9 text-right tabular-nums transition-colors duration-500 ${hovered ? 'text-phosphor' : 'text-dim'}`}>
              {ATTENTION[i].toFixed(2)}
            </span>
          </li>
        ))}
      </ul>

      <a
        href={manager.live}
        target="_blank"
        rel="noreferrer"
        className="label-mono mt-6 inline-flex items-center gap-3 border-b border-star/40 pb-1.5 hover:border-phosphor hover:text-phosphor"
      >
        Voir le projet
        <span aria-hidden className="transition-transform duration-500 ease-[var(--ease-out-expo)] group-hover:translate-x-2">
          →
        </span>
      </a>
    </article>
  );
}

export function LatentSample() {
  useUniverse('latent');
  const tier = useTier();
  useSmoothScroll(tier === 'high' || tier === 'medium');

  const stageRef = useRef<HTMLDivElement>(null);
  const labelsRef = useRef<HTMLDivElement>(null);
  const coordsRef = useRef<HTMLSpanElement>(null);
  const progressRef = useRef<HTMLSpanElement>(null);
  const [stage, setStage] = useState(0);
  const [count, setCount] = useState<number | null>(null);
  const [staticField, setStaticField] = useState(false);

  useEffect(() => {
    if (!tier) return;
    if (tier === 'low' || !stageRef.current) {
      setStaticField(true);
      return;
    }
    let engine: ParticleEngine;
    try {
      engine = new ParticleEngine(stageRef.current, tier);
    } catch {
      setStaticField(true);
      return;
    }
    engine.onContextLost = () => setStaticField(true);
    setCount(engine.count);

    const fontFamily =
      getComputedStyle(document.documentElement).getPropertyValue('--font-geist').trim() || 'system-ui';
    let anchors: [number, number, number][] = [];
    let builtFor = { width: 0, aspect: 1 };
    const build = () => {
      const view = engine.view();
      const shapes = buildShapes(engine.count, view, fontFamily, vocabulary.length);
      engine.setShapes(shapes.targets, shapes.spins, shapes.exposures);
      anchors = shapes.anchors;
      builtFor = { width: window.innerWidth, aspect: view.width / view.height };
    };

    let cancelled = false;
    void document.fonts
      .load(`800 120px ${fontFamily}`)
      .catch(() => undefined)
      .then(() => {
        if (!cancelled) build();
      });

    let resizeTimer = 0;
    const onResize = () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        // Phone toolbars resize the viewport constantly: only rebuild for real changes.
        const view = engine.view();
        const aspect = view.width / view.height;
        if (window.innerWidth !== builtFor.width || Math.abs(aspect - builtFor.aspect) / builtFor.aspect > 0.12) build();
      }, 260);
    };
    const onLeave = () => engine.scatterAway();
    window.addEventListener('resize', onResize);
    window.addEventListener('curtain:leave', onLeave);

    const labels = labelsRef.current ? (Array.from(labelsRef.current.children) as HTMLElement[]) : [];
    let shownStage = -1;
    engine.onFrame = () => {
      const value = scrollState.y / (window.innerHeight * STAGE_SCROLL);
      engine.setStage(value);

      const nearest = Math.min(STAGES.length - 1, Math.max(0, Math.round(value)));
      if (nearest !== shownStage) {
        shownStage = nearest;
        setStage(nearest);
      }

      // Cluster labels follow the embedding cloud and only exist while it is formed.
      const visibility = Math.max(0, 1 - Math.abs(value - 2) * 2.4);
      labels.forEach((label, i) => {
        const anchor = anchors[i];
        if (!anchor || visibility < 0.02) {
          label.style.opacity = '0';
          return;
        }
        const point = engine.project(anchor[0], anchor[1], anchor[2]);
        label.style.opacity = visibility.toFixed(2);
        label.style.transform = `translate3d(${point.x.toFixed(1)}px, ${point.y.toFixed(1)}px, 0)`;
      });

      if (coordsRef.current) {
        coordsRef.current.textContent = `x ${signed(engine.pointer.x)}   y ${signed(engine.pointer.y)}   z ${signed(value)}`;
      }
      if (progressRef.current) {
        progressRef.current.style.transform = `scaleX(${Math.min(1, Math.max(0, value / (STAGES.length - 1))).toFixed(3)})`;
      }
    };

    return () => {
      cancelled = true;
      window.clearTimeout(resizeTimer);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('curtain:leave', onLeave);
      engine.dispose();
    };
  }, [tier]);

  return (
    <div className="relative text-star">
      <div ref={stageRef} aria-hidden className="pointer-events-none fixed inset-0 z-0" />
      {staticField && <div aria-hidden className="latent-static pointer-events-none fixed inset-0 z-0" />}

      {/* Labels pinned to the clusters of the embedding cloud */}
      <div ref={labelsRef} aria-hidden className="pointer-events-none fixed inset-0 z-10">
        {vocabulary.map((word) => (
          <span key={word} className="absolute left-0 top-0 will-change-transform" style={{ opacity: 0 }}>
            <span className="label-mono absolute left-3 top-[-1.6rem] flex items-center gap-2 whitespace-nowrap text-phosphor">
              <span className="block h-px w-4 bg-phosphor/70" />
              {word}
            </span>
            <span className="absolute left-[-3px] top-[-3px] block h-[6px] w-[6px] rounded-full border border-phosphor" />
          </span>
        ))}
      </div>

      {/* Head-up display */}
      <div className="pointer-events-none fixed inset-0 z-30">
        {(['left-3 top-3 border-l border-t', 'right-3 top-3 border-r border-t', 'left-3 bottom-3 border-l border-b', 'right-3 bottom-3 border-r border-b'] as const).map(
          (corner) => (
            <span key={corner} aria-hidden className={`absolute h-4 w-4 border-star/35 md:m-2 ${corner}`} />
          ),
        )}
        <div className="label-mono absolute inset-x-6 top-6 flex items-start justify-between md:inset-x-10 md:top-9">
          <div className="pointer-events-auto flex items-center gap-6">
            <CurtainLink href="/lab" className="hover:text-phosphor">
              ← Lab
            </CurtainLink>
            <span className="hidden text-dim md:inline">Auxance Jourdan — Portfolio 2026</span>
          </div>
          <div className="flex flex-col items-end gap-2.5">
            <UniverseSwitch active="latent" className="pointer-events-auto" />
            <span ref={coordsRef} className="hidden whitespace-pre text-dim tabular-nums md:block">
              x +0.00   y +0.00   z +0.00
            </span>
          </div>
        </div>
        <div className="label-mono absolute inset-x-6 bottom-6 flex items-end justify-between md:inset-x-10 md:bottom-9">
          <p>
            <span className="text-phosphor">0{stage + 1}</span> / 0{STAGES.length} — {STAGES[stage]}
          </p>
          <div className="flex items-center gap-4 text-dim">
            {count !== null && <span className="hidden md:inline">{count.toLocaleString('fr-FR')} points</span>}
            <span className="relative block h-px w-20 bg-star/20 md:w-28">
              <span ref={progressRef} className="absolute inset-0 origin-left bg-phosphor" style={{ transform: 'scaleX(0)' }} />
            </span>
          </div>
        </div>
      </div>

      <main className="relative z-20">
        {/* 01 — the name, written in particles */}
        <section className="h-[120vh]">
          <div className="flex h-[100svh] flex-col justify-end px-6 pb-20 md:px-10 md:pb-24">
            <h1
              className={
                staticField
                  ? 'mb-10 text-[clamp(3.6rem,17vw,15rem)] font-extrabold uppercase leading-[0.84] tracking-[-0.045em]'
                  : 'sr-only'
              }
            >
              {profile.firstName} {profile.lastName}
            </h1>
            <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
              <p className="max-w-2xl text-[clamp(1.3rem,2.3vw,2.1rem)] font-medium leading-[1.18] tracking-[-0.025em]">
                {profile.role}. <span className="text-dim">{profile.heading}</span>
              </p>
              <p className="label-mono shrink-0 text-dim">
                <span className="hidden md:inline">Traversez le nuage à la souris — </span>défilez ↓
              </p>
            </div>
          </div>
        </section>

        {/* 02 — neural network */}
        <section className="h-[120vh]">
          <div className="flex h-[100svh] items-end px-6 pb-24 md:items-center md:px-10 md:pb-0">
            <Reveal className="latent-scrim max-w-[30rem]">
              <p className="label-mono text-phosphor">02 — À propos</p>
              <h2 className="mt-4 text-[clamp(2.4rem,5vw,4.6rem)] font-semibold leading-[0.96] tracking-[-0.045em]">
                Du full-stack aux modèles.
              </h2>
              <p className="mt-6 text-[1.02rem] leading-[1.66] text-star/78">{profile.abstract}</p>
            </Reveal>
          </div>
        </section>

        {/* 03 — embedding cloud */}
        <section className="h-[120vh]">
          <div className="flex h-[100svh] items-end px-6 pb-24 md:items-center md:px-10 md:pb-0">
            <Reveal className="w-full md:w-auto">
              <p className="label-mono mb-5 text-phosphor">03 — Travaux</p>
              <ProjectCard />
            </Reveal>
          </div>
        </section>

        {/* 04 — 学, learning */}
        <section className="h-[120vh]">
          <div className="flex h-[100svh] items-end px-6 pb-24 md:items-center md:justify-end md:px-10 md:pb-0">
            <Reveal className="latent-scrim w-full max-w-[32rem]">
              <p className="label-mono text-phosphor">04 — En ce moment</p>
              <h2 className="mt-4 text-[clamp(2.4rem,5vw,4.6rem)] font-semibold leading-[0.96] tracking-[-0.045em]">
                J’apprends.
              </h2>
              <ul className="mt-7 divide-y divide-star/12 border-y border-star/12">
                {learning.map((item, i) => (
                  <li key={item.title} className="flex gap-5 py-4">
                    <span className="label-mono pt-1 text-phosphor">0{i + 1}</span>
                    <div>
                      <p className="text-[1.08rem] font-medium tracking-[-0.01em]">{item.title}</p>
                      <p className="mt-1 text-[0.94rem] leading-[1.55] text-dim">{item.note}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </Reveal>
          </div>
        </section>

        {/* 05 — sphere, contact */}
        <section className="h-[120vh]">
          <div className="flex h-[100svh] items-end px-6 pb-24 md:items-center md:px-10 md:pb-0">
            <Reveal className="latent-scrim max-w-[36rem]">
              <p className="label-mono text-phosphor">05 — Contact</p>
              <h2 className="mt-4 text-[clamp(2.8rem,7vw,6.6rem)] font-semibold leading-[0.92] tracking-[-0.05em]">
                Écrivons-nous.
              </h2>
              <a
                href={`mailto:${profile.email}`}
                className="mt-7 inline-block border-b border-star/40 pb-1 text-[clamp(1.2rem,2.2vw,1.8rem)] tracking-[-0.02em] hover:border-phosphor hover:text-phosphor"
              >
                {profile.email}
              </a>
              <div className="label-mono mt-7 flex flex-wrap gap-x-8 gap-y-3">
                <a href={profile.github} target="_blank" rel="noreferrer" className="hover:text-phosphor">
                  GitHub ↗
                </a>
                <a href={profile.x} target="_blank" rel="noreferrer" className="hover:text-phosphor">
                  X ↗
                </a>
                <CurtainLink href="/lab/encre" className="text-dim hover:text-phosphor">
                  Revenir au jour → Encre &amp; Cinabre
                </CurtainLink>
              </div>
            </Reveal>
          </div>
        </section>
      </main>
    </div>
  );
}
