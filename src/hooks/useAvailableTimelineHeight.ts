import { useLayoutEffect, type RefObject } from 'react';

/** Fit the timeline below its real toolbar position, including expanded controls. */
export function useAvailableTimelineHeight(ref: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const viewport = window.visualViewport;
      const bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
      const footerEl = document.getElementById('app-footer');
      const footerHeight = window.innerWidth >= 1024 && footerEl
        ? footerEl.getBoundingClientRect().height
        : 0;
      const bottomInset = window.innerWidth < 1024 ? 76 : Math.max(8, footerHeight + 6);
      const legendHeight = element.nextElementSibling?.getBoundingClientRect().height ?? 0;
      const height = `${Math.max(220, Math.floor(bottom - element.getBoundingClientRect().top - bottomInset - legendHeight - 2))}px`;
      if (element.style.height !== height) element.style.height = height;
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    const root = element.parentElement?.parentElement;
    const footerEl = document.getElementById('app-footer');
    if (root) observer?.observe(root);
    if (footerEl) observer?.observe(footerEl);
    window.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
    };
  }, [ref]);
}
