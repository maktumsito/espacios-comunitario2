import * as React from 'react';
import { LazyMotion, MotionConfig, domAnimation, m, type HTMLMotionProps } from 'motion/react';

export const SOFT_EASE: [number, number, number, number] = [0.16, 1, 0.3, 1];

/**
 * Lightweight Motion provider using `domAnimation` (~15-18KB gzip vs full bundle)
 * and automatically respecting OS `prefers-reduced-motion` settings.
 */
export const AppMotionProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <LazyMotion features={domAnimation} strict>
    <MotionConfig reducedMotion="user">{children}</MotionConfig>
  </LazyMotion>
);

export interface MotionSurfaceProps extends HTMLMotionProps<'div'> {
  delay?: number;
  offsetY?: number;
}

/**
 * Compositor-only (opacity + transform) entrance wrapper for focal cards and panels.
 * Avoids layout animations and stays within the <= 200ms routine interaction budget.
 */
export const MotionSurface = React.forwardRef<HTMLDivElement, MotionSurfaceProps>(
  ({ delay = 0, offsetY = 8, children, ...props }, ref) => (
    <m.div
      ref={ref}
      initial={{ opacity: 0, y: offsetY }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, delay, ease: SOFT_EASE }}
      {...props}
    >
      {children}
    </m.div>
  )
);

MotionSurface.displayName = 'MotionSurface';
