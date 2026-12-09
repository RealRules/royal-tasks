/**
 * The part of the screen one can see, in client coordinates, whatever a
 * phone's keyboard is doing. Everything that measures against the screen
 * (revealing a new card or item, scrolling a list or a checklist while
 * something is dragged near its edge) asks here, so they all agree.
 *
 * How the keyboard is handled, in general:
 * - Android (Chrome, Firefox) honours `interactive-widget=resizes-content`
 *   in the viewport meta: the keyboard shrinks the layout itself, the app
 *   (h-dvh) is laid out in the part above it, and the visual viewport is the
 *   layout viewport. Nothing is under the keyboard, nothing jumps.
 * - iOS ignores that and keeps the layout full height, panning the page so
 *   the field shows; the visual viewport is then the visible part. Its
 *   offsetTop and height say where that is.
 * - The page itself never scrolls (the app is one screen, h-dvh): any scroll
 *   left on the document after the keyboard has gone is the browser's pan,
 *   which on iOS leaves fixed elements (the card dialog, its menus) drawn
 *   in one place and hit in another. It is put back (`settle`).
 * - Nothing changes the keyboard during a drag: closing it mid-drag resized
 *   everything under the finger, which was the jump on Android.
 */
class Viewport {
  /** {top, bottom, left, right, height} of the visible area, client coordinates. */
  static box() {
    const vv = window.visualViewport;
    const top = vv ? vv.offsetTop : 0;
    const left = vv ? vv.offsetLeft : 0;
    const height = vv ? vv.height : window.innerHeight;
    const width = vv ? vv.width : window.innerWidth;
    return { top, bottom: top + height, left, right: left + width, height };
  }

  /** True while an on-screen keyboard (or anything like it) covers part of the layout. */
  static keyboardUp() {
    const vv = window.visualViewport;
    return !!vv && window.innerHeight - vv.height > 120;
  }

  static isField(el) {
    return !!el && el !== document.body && (el.matches?.("input, textarea, select") || el.isContentEditable);
  }

  /**
   * Put back a scroll the browser left on the page after the keyboard went
   * (iOS). Only when no field has the focus and the keyboard is down, so a
   * field being typed in keeps the pan that shows it.
   */
  static settle() {
    if (Viewport.isField(document.activeElement) || Viewport.keyboardUp()) return;
    // Only the app is one screen; the sign-in page may be taller than a phone.
    if (document.getElementById("app")?.classList.contains("hidden")) return;
    const se = document.scrollingElement || document.documentElement;
    if (se.scrollTop || se.scrollLeft) window.scrollTo(0, 0);
  }

  /**
   * The visible area as CSS variables, --vv-top and --vv-height, which the
   * dialogs are placed and sized by. On iOS the keyboard covers the bottom
   * of a full-height dialog, and its end could not be scrolled up into view
   * (the end of a checklist under the keyboard) until iOS panned the page.
   */
  static publish() {
    const b = Viewport.box();
    const s = document.documentElement.style;
    s.setProperty("--vv-top", `${Math.max(0, Math.round(b.top))}px`);
    s.setProperty("--vv-height", `${Math.round(b.height)}px`);
  }

  static init() {
    if (Viewport.started) return;
    Viewport.started = true;
    const later = () => setTimeout(Viewport.settle, 120);
    let frame = 0;
    const publishSoon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(Viewport.publish); };
    window.visualViewport?.addEventListener("resize", publishSoon);
    window.visualViewport?.addEventListener("scroll", publishSoon);
    window.addEventListener("resize", publishSoon);
    Viewport.publish();
    window.visualViewport?.addEventListener("resize", later);
    document.addEventListener("focusout", later);
    // iOS zooms the page into a field whose text is smaller than 16px and
    // leaves it zoomed. maximum-scale stops that; iOS still lets people pinch
    // to zoom (it ignores the limit for that), so it is set there only:
    // elsewhere it would take pinch zoom away.
    const ios = /iP(hone|ad|od)/.test(navigator.platform) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    if (ios) {
      document.documentElement.classList.add("ios");
      const meta = document.querySelector('meta[name="viewport"]');
      if (meta && !/maximum-scale/.test(meta.content)) meta.content += ", maximum-scale=1";
    }
  }
}
window.Viewport = Viewport;
Viewport.init();
