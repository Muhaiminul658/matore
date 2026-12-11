import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

const LETTERS = ['M', 'a', 't', 'o', 'r', 'e'] as const;

const ANIMATION_DURATION_MS = 4000;
const IDLE_INTERVAL_MS = 6000; // 5-7 seconds between animations
const INITIAL_DELAY_MS = 1100;

const PHASE1_END = 450;
const PHASE2_END = 3350;
const LETTER_STEP_MS = (PHASE2_END - PHASE1_END) / LETTERS.length; // ~483.3ms each

// Four corner directions for mini-square blocks converging into each letter
const HERO_MERGE_CORNERS: ReadonlyArray<readonly [number, number]> = [
  [-15, -18],
  [15, -16],
  [-14, 14],
  [14, 13],
];

const COMPACT_MERGE_CORNERS: ReadonlyArray<readonly [number, number]> = [
  [-7, -9],
  [7, -8],
  [-7, 7],
  [7, 6],
];

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function easeOutCubic(t: number): number {
  const c = clamp01(t);
  return 1 - Math.pow(1 - c, 3);
}

function easeInOutQuad(t: number): number {
  const c = clamp01(t);
  return c < 0.5 ? 2 * c * c : 1 - Math.pow(-2 * c + 2, 2) / 2;
}

interface SlotMetrics {
  letterCenters: number[];
  squareCenter: number;
  baselineY: number;
}

interface AnimatedMatoreLogoProps {
  variant?: 'hero' | 'compact';
}

export const AnimatedMatoreLogo: React.FC<AnimatedMatoreLogoProps> = ({
  variant = 'hero',
}) => {
  const isCompact = variant === 'compact';
  const mergeCorners = isCompact ? COMPACT_MERGE_CORNERS : HERO_MERGE_CORNERS;

  const containerRef = useRef<HTMLSpanElement | null>(null);
  const letterRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const restingSquareRef = useRef<HTMLSpanElement | null>(null);

  const [metrics, setMetrics] = useState<SlotMetrics | null>(null);
  const [animating, setAnimating] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);

  const measureSlots = () => {
    const container = containerRef.current;
    const sqEl = restingSquareRef.current;
    if (!container || !sqEl) return;

    const centers: number[] = [];
    for (let i = 0; i < LETTERS.length; i++) {
      const el = letterRefs.current[i];
      if (!el) return;
      centers.push(el.offsetLeft + el.offsetWidth / 2);
    }

    setMetrics({
      letterCenters: centers,
      squareCenter: sqEl.offsetLeft + sqEl.offsetWidth / 2,
      baselineY: sqEl.offsetTop + sqEl.offsetHeight / 2,
    });
  };

  useLayoutEffect(() => {
    measureSlots();
    const onResize = () => measureSlots();
    window.addEventListener('resize', onResize);
    if (document.fonts && typeof document.fonts.ready?.then === 'function') {
      void document.fonts.ready.then(() => measureSlots());
    }
    return () => window.removeEventListener('resize', onResize);
  }, [variant]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }

    let rafId = 0;
    let waitTimer = 0;
    let cancelled = false;

    const startCycle = () => {
      if (cancelled) return;
      measureSlots();
      setAnimating(true);
      setElapsedMs(0);
      const startedAt = performance.now();

      const tick = (now: number) => {
        if (cancelled) return;
        const elapsed = now - startedAt;
        if (elapsed < ANIMATION_DURATION_MS) {
          setElapsedMs(elapsed);
          rafId = window.requestAnimationFrame(tick);
        } else {
          setElapsedMs(0);
          setAnimating(false);
          waitTimer = window.setTimeout(startCycle, IDLE_INTERVAL_MS);
        }
      };

      rafId = window.requestAnimationFrame(tick);
    };

    waitTimer = window.setTimeout(startCycle, INITIAL_DELAY_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(waitTimer);
      window.cancelAnimationFrame(rafId);
    };
  }, []);

  // Compute hero four-cornered square transform during the 4s animation
  let heroSquareStyle: React.CSSProperties | null = null;
  if (animating && metrics) {
    const { letterCenters, squareCenter, baselineY } = metrics;
    const centerYOffset = isCompact
      ? -Math.max(5, baselineY * 0.22)
      : -Math.max(12, baselineY * 0.25);

    let x = squareCenter;
    let y = baselineY;
    let scaleX = 1;
    let scaleY = 1;
    let rotateDeg = 0;

    if (elapsedMs < PHASE1_END) {
      // Leap from resting spot beside 'e' over to 'M'
      const p = clamp01(elapsedMs / PHASE1_END);
      const easeX = easeInOutQuad(p);
      x = squareCenter + (letterCenters[0] - squareCenter) * easeX;
      const arc = Math.sin(p * Math.PI);
      y = baselineY + centerYOffset * p - (isCompact ? 16 : 52) * arc;
      rotateDeg = -180 * easeX;
      const stretch = 1 + 0.14 * arc;
      scaleX = stretch;
      scaleY = stretch;
    } else if (elapsedMs < PHASE2_END) {
      // Bounce across each letter M -> a -> t -> o -> r -> e
      const phaseTime = elapsedMs - PHASE1_END;
      const idx = Math.min(
        LETTERS.length - 1,
        Math.floor(phaseTime / LETTER_STEP_MS)
      );
      const localP = clamp01((phaseTime - idx * LETTER_STEP_MS) / LETTER_STEP_MS);

      const fromX = idx === 0 ? letterCenters[0] : letterCenters[idx - 1];
      const toX = letterCenters[idx];

      // First 58% hops to target center, remaining 42% settles with small bounce
      if (localP < 0.58) {
        const hopP = localP / 0.58;
        x = fromX + (toX - fromX) * easeInOutQuad(hopP);
        const hopArc = Math.sin(hopP * Math.PI);
        const hopAmp = isCompact
          ? idx === 0
            ? 8
            : 12
          : idx === 0
            ? 22
            : 34;
        y = baselineY + centerYOffset - hopAmp * hopArc;
        rotateDeg = (idx % 2 === 0 ? 1 : -1) * 90 * hopP;
      } else {
        const settleP = (localP - 0.58) / 0.42;
        x = toX;
        const impactBounce = Math.sin(settleP * Math.PI) * (isCompact ? 3.5 : 7);
        y = baselineY + centerYOffset - impactBounce;
        // Squash right at impact then spring back
        if (settleP < 0.35) {
          const sq = Math.sin((settleP / 0.35) * Math.PI);
          scaleX = 1 + 0.24 * sq;
          scaleY = 1 - 0.2 * sq;
        }
      }
    } else {
      // Final hop from 'e' back to its resting 4-cornered spot beside 'e'
      const p = clamp01(
        (elapsedMs - PHASE2_END) / (ANIMATION_DURATION_MS - PHASE2_END)
      );
      if (p < 0.72) {
        const hp = p / 0.72;
        const fromX = letterCenters[LETTERS.length - 1];
        x = fromX + (squareCenter - fromX) * easeInOutQuad(hp);
        y =
          baselineY +
          centerYOffset * (1 - hp) -
          (isCompact ? 12 : 30) * Math.sin(hp * Math.PI);
        rotateDeg = 90 * hp;
      } else {
        const landP = (p - 0.72) / 0.28;
        x = squareCenter;
        y = baselineY;
        const sq = Math.sin(landP * Math.PI);
        scaleX = 1 + 0.2 * sq;
        scaleY = 1 - 0.18 * sq;
      }
    }

    heroSquareStyle = {
      left: `${x}px`,
      top: `${y}px`,
      transform: `translate(-50%, -50%) rotate(${rotateDeg.toFixed(1)}deg) scale(${scaleX.toFixed(3)}, ${scaleY.toFixed(3)})`,
    };
  }

  const content = (
    <span
      ref={containerRef}
      className="relative inline-flex items-baseline"
    >
        {LETTERS.map((char, idx) => {
          let letterOpacity = 1;
          let letterScale = 1;
          let letterY = 0;

          if (animating) {
            if (elapsedMs < PHASE1_END) {
              const dp = clamp01(elapsedMs / 240);
              letterOpacity = 1 - dp;
              letterScale = 1 - 0.45 * dp;
            } else {
              const stepStart = PHASE1_END + idx * LETTER_STEP_MS;
              const localP = (elapsedMs - stepStart) / LETTER_STEP_MS;

              if (localP < 0.42) {
                letterOpacity = 0;
                letterScale = 0.5;
              } else if (localP < 1) {
                const appearP = clamp01((localP - 0.42) / 0.45);
                const eased = easeOutCubic(appearP);
                letterOpacity = eased;
                // Spring pop upon block merge
                letterScale =
                  appearP < 0.65
                    ? 0.55 + 0.53 * (appearP / 0.65)
                    : 1.08 - 0.08 * ((appearP - 0.65) / 0.35);
                letterY = (1 - eased) * (isCompact ? 2.5 : 5);
              }
            }
          }

          // Mini four-cornered objects merging together into this letter slot
          let mergeProgress: number | null = null;
          let waitingScatter = false;
          if (animating) {
            const stepStart = PHASE1_END + idx * LETTER_STEP_MS;
            const localP = (elapsedMs - stepStart) / LETTER_STEP_MS;
            if (elapsedMs >= 120 && localP < 0.08) {
              waitingScatter = true;
            } else if (localP >= 0.08 && localP < 0.68) {
              mergeProgress = clamp01((localP - 0.08) / 0.52);
            }
          }

          const miniSquareClass = isCompact
            ? 'w-1 h-1 rounded-[1px]'
            : 'w-2 h-2 rounded-[1.5px]';

          return (
            <span
              key={char}
              ref={(el) => {
                letterRefs.current[idx] = el;
              }}
              className="relative inline-block"
            >
              <span
                className="inline-block will-change-transform"
                style={{
                  opacity: letterOpacity,
                  transform: `translateY(${letterY.toFixed(2)}px) scale(${letterScale.toFixed(3)})`,
                }}
              >
                {char}
              </span>

              {waitingScatter && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 flex items-center justify-center"
                >
                  {mergeCorners.map(([dx, dy], cIdx) => (
                    <span
                      key={cIdx}
                      className={`absolute ${miniSquareClass} bg-blue-500/75 dark:bg-blue-400/75`}
                      style={{
                        transform: `translate(${dx}px, ${dy}px) scale(${
                          elapsedMs < PHASE1_END
                            ? clamp01((elapsedMs - 100) / 220).toFixed(2)
                            : '1'
                        })`,
                      }}
                    />
                  ))}
                </span>
              )}

              {mergeProgress !== null && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 flex items-center justify-center"
                >
                  {mergeCorners.map(([dx, dy], cIdx) => {
                    const eased = easeInOutQuad(mergeProgress!);
                    const curX = dx * (1 - eased);
                    const curY = dy * (1 - eased);
                    const curScale = 1 - 0.35 * eased;
                    const curOpacity =
                      mergeProgress! > 0.78
                        ? 1 - (mergeProgress! - 0.78) / 0.22
                        : 1;
                    return (
                      <span
                        key={cIdx}
                        className={`absolute ${miniSquareClass} bg-blue-600 dark:bg-blue-400 shadow-xs`}
                        style={{
                          opacity: clamp01(curOpacity),
                          transform: `translate(${curX.toFixed(1)}px, ${curY.toFixed(
                            1
                          )}px) scale(${curScale.toFixed(2)})`,
                        }}
                      />
                    );
                  })}
                </span>
              )}
            </span>
          );
        })}

        {/* Resting four-cornered blue square object right next to 'e' */}
        <span
          ref={restingSquareRef}
          aria-hidden="true"
          className={
            isCompact
              ? 'inline-block w-2 h-2 ml-0.5 rounded-[1.5px] bg-blue-600 dark:bg-blue-400 align-baseline'
              : 'inline-block w-3 h-3 sm:w-3.5 sm:h-3.5 ml-1 rounded-[2px] bg-blue-600 dark:bg-blue-400 align-baseline'
          }
          style={{
            opacity: animating && metrics ? 0 : 1,
          }}
        />

        {/* Animated bouncing four-cornered square object */}
        {animating && heroSquareStyle && (
          <span
            aria-hidden="true"
            className={
              isCompact
                ? 'pointer-events-none absolute w-2 h-2 rounded-[1.5px] bg-blue-600 dark:bg-blue-400 shadow-sm will-change-transform'
                : 'pointer-events-none absolute w-3 h-3 sm:w-3.5 sm:h-3.5 rounded-[2px] bg-blue-600 dark:bg-blue-400 shadow-sm will-change-transform'
            }
            style={heroSquareStyle}
          />
        )}
      </span>
  );

  if (isCompact) {
    return (
      <span
        aria-label="Matore"
        className="font-display text-2xl font-bold tracking-[-0.04em] text-zinc-900 dark:text-zinc-50 select-none inline-flex items-baseline"
      >
        {content}
      </span>
    );
  }

  return (
    <h1
      aria-label="Matore"
      className="font-display text-5xl sm:text-6xl font-bold tracking-[-0.04em] text-zinc-900 dark:text-zinc-50 select-none mb-8"
    >
      {content}
    </h1>
  );
};
