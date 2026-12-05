import { useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, LazyMotion, MotionConfig, domAnimation, m, useIsPresent, useReducedMotion } from 'framer-motion';

const ease = [0.25, 0.1, 0.25, 1];
const settled = { opacity: 1, y: 0 };

export function WorkspaceMotion({ children }) {
  return <LazyMotion features={domAnimation} strict>
    <MotionConfig reducedMotion="user" transition={{ duration: 0.42, ease }}>
      {children}
    </MotionConfig>
  </LazyMotion>;
}

// Declarative entrances only: no effect-triggered animation to replay in Strict Mode.
export function MotionSurface({ children, className, enter = true, distance = 12, exit, ...props }) {
  const reduced = useReducedMotion();
  const present = useIsPresent();
  return <m.div {...props} className={className}
    inert={!present}
    initial={enter && !reduced ? { opacity: 0, y: distance } : false}
    animate={settled}
    exit={reduced ? undefined : exit}
    transition={{ duration: reduced ? 0 : 0.42, ease }}>
    {children}
  </m.div>;
}

// Wait for the departing content to finish before mounting the incoming content.
// Routes pass a captured useOutlet() element, never a live <Outlet /> in both trees.
export function MotionRegion({ transitionKey, children, className }) {
  return <AnimatePresence mode="wait" initial={false}>
    <MotionSurface key={transitionKey} className={className}
      exit={{ opacity: 0, y: -6, transition: { duration: 0.18, ease } }}>
    {children}
    </MotionSurface>
  </AnimatePresence>;
}

// For content that changes in place (a new period, tab or filter): a slow cross-fade with no sliding.
// The area keeps its height while the old content leaves, so nothing below jumps up and back down.
export function CalmRegion({ transitionKey, children, className }) {
  const reduced = useReducedMotion();
  const holder = useRef(null);
  const first = useRef(true);
  useLayoutEffect(() => {
    if (first.current) { first.current = false; return; }
    if (holder.current && !reduced) holder.current.style.minHeight = holder.current.offsetHeight + 'px';
  }, [transitionKey, reduced]);
  const release = target => { if (holder.current && target?.opacity === 1) holder.current.style.minHeight = ''; };
  return <div ref={holder} className="calm-region">
    <AnimatePresence mode="wait" initial={false}>
      <m.div key={transitionKey} className={className}
        initial={reduced ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={reduced ? undefined : { opacity: 0, transition: { duration: 0.3, ease } }}
        transition={{ duration: reduced ? 0 : 0.65, ease }}
        onAnimationComplete={release}>
        {children}
      </m.div>
    </AnimatePresence>
  </div>;
}

export function MotionTab({ active, children, onClick }) {
  const reduced = useReducedMotion();
  return <m.button className={active ? 'active motion-tab' : 'motion-tab'}
    aria-pressed={active} onClick={onClick}
    whileTap={reduced ? undefined : { scale: 0.98 }}
    transition={{ duration: reduced ? 0 : 0.12 }}>
    {children}
    {active && <m.i className="motion-tab-indicator" aria-hidden="true"
      initial={reduced ? false : { opacity: 0, scaleX: 0.4 }}
      animate={{ opacity: 1, scaleX: 1 }}
      transition={{ duration: reduced ? 0 : 0.3, ease }} />}
  </m.button>;
}

// Cross-fades its content when the key changes while the box glides to the new height (no holding the old
// height and then snapping).
export function SmoothRegion({ transitionKey, children }) {
  const inner = useRef(null);
  const [height, setHeight] = useState(null);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setHeight(entry.contentRect.height));
    observer.observe(inner.current);
    return () => observer.disconnect();
  }, []);
  return <div className="smooth-region" style={{ height: height ?? 'auto' }}>
    <div ref={inner} className="smooth-region-inner">
      {/* The leaving content is lifted out of the flow while it fades, so the box never collapses in between
          (which made the page scrollbar flicker); the height glides straight from old to new. */}
      <AnimatePresence mode="popLayout" initial={false}>
        <m.div key={transitionKey} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18, ease: 'easeOut' }}>{children}</m.div>
      </AnimatePresence>
    </div>
  </div>;
}
