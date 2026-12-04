import { useCallback, useEffect, useRef, useState } from 'react';

/** Hides the notice, never the saved draft. A click lets the user finish reading. */
export function useDraftNotice(identity: string | null, enabled = true) {
  const [hiddenIdentity, setHiddenIdentity] = useState<string | null>(null);
  const [revealCount, setRevealCount] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const visible = Boolean(identity && enabled && hiddenIdentity !== identity);
  useEffect(() => {
    cancel();
    if (visible) timer.current = setTimeout(() => setHiddenIdentity(identity), 30_000);
    return cancel;
  }, [identity, visible, revealCount, cancel]);
  const reveal = useCallback(() => {
    setHiddenIdentity(null);
    setRevealCount(count => count + 1);
  }, []);
  return { visible, reveal, onInteract: cancel };
}
