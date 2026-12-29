/** Keep a document URL alive until its viewer closes, including slow PDF viewers. */
export function showPrintBlob(viewer: Window, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  try {
    viewer.location.href = url;
    viewer.focus();
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
  const timer = window.setInterval(() => {
    if (viewer.closed) {
      URL.revokeObjectURL(url);
      window.clearInterval(timer);
    }
  }, 1000);
}

/**
 * Prints a PDF or HTML blob inside a hidden same-origin iframe so printing works
 * seamlessly inside sandboxed iframes and browsers that block window.open popups.
 */
export function printBlobInHiddenIframe(blob: Blob, fallbackFilename?: string): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return false;
  const url = URL.createObjectURL(blob);
  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.opacity = '0';

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try {
      iframe.remove();
    } catch {
      // ignore detached iframe
    }
    URL.revokeObjectURL(url);
  };

  iframe.onload = () => {
    try {
      const targetWindow = iframe.contentWindow;
      if (targetWindow && typeof targetWindow.print === 'function') {
        targetWindow.focus();
        targetWindow.print();
        window.setTimeout(cleanup, 60_000);
        return;
      }
    } catch {
      // Cross-viewer PDF print fallback below
    }
    if (fallbackFilename) {
      const link = document.createElement('a');
      link.href = url;
      link.download = fallbackFilename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(cleanup, 5_000);
      return;
    }
    cleanup();
  };

  iframe.onerror = () => cleanup();
  iframe.src = url;
  document.body.appendChild(iframe);
  return true;
}

const DISALLOWED_PRINT_TAGS = new Set(['SCRIPT', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'BASE', 'FORM']);

/**
 * Clones an HTMLElement and strips dangerous tags, inline event handlers, and
 * javascript:/vbscript: URLs before serializing for standalone print documents.
 */
export function sanitizePrintElementHtml(element: HTMLElement): string {
  const clone = element.cloneNode(true) as HTMLElement;
  const walker = document.createTreeWalker(clone, NodeFilter.SHOW_ELEMENT);
  const toRemove: Element[] = [];
  let node = walker.nextNode() as Element | null;
  while (node) {
    if (DISALLOWED_PRINT_TAGS.has(node.tagName.toUpperCase())) {
      toRemove.push(node);
    } else {
      for (const attr of Array.from(node.attributes)) {
        const name = attr.name.toLowerCase();
        const value = attr.value.trim().toLowerCase();
        if (
          name.startsWith('on') ||
          ((name === 'href' || name === 'src' || name === 'xlink:href') &&
            (value.startsWith('javascript:') || value.startsWith('vbscript:') || value.startsWith('data:text/html')))
        ) {
          node.removeAttribute(attr.name);
        }
      }
    }
    node = walker.nextNode() as Element | null;
  }
  for (const el of toRemove) {
    el.remove();
  }
  return clone.innerHTML;
}
