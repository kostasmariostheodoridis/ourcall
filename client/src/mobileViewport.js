// Visual viewport tracks browser chrome and the on-screen keyboard without locking scroll.
export function installMobileViewport(win = window, doc = document) {
  const viewport = win.visualViewport;
  let frame = null;
  const update = () => {
    frame = null;
    if (viewport && viewport.scale !== 1) return; // Keep pinch-to-zoom accessible.
    const height = viewport?.height || win.innerHeight;
    if (!Number.isFinite(height) || height <= 0) return;
    doc.documentElement.style.setProperty('--ourcall-visible-height', `${Math.round(height)}px`);
  };
  const schedule = () => {
    if (frame === null) frame = win.requestAnimationFrame(update);
  };
  update();
  win.addEventListener('resize', schedule);
  viewport?.addEventListener('resize', schedule);
  return () => {
    win.removeEventListener('resize', schedule);
    viewport?.removeEventListener('resize', schedule);
    if (frame !== null) win.cancelAnimationFrame(frame);
    doc.documentElement.style.removeProperty('--ourcall-visible-height');
  };
}
