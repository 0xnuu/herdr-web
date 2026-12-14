/**
 * Pure page-scale geometry for Mini mobile shell.
 * pageScale shrinks/grows the logical layout inside scale-root;
 * the visual rect after transform must cover the shell content box.
 */

export const PAGE_SCALE_MIN = 0.7;
export const PAGE_SCALE_MAX = 2.0;
export const MOBILE_MIN_LOGICAL_WIDTH = 220;

export function clampPageScale(value, min = PAGE_SCALE_MIN, max = PAGE_SCALE_MAX) {
  let n = Number(value);
  if (!Number.isFinite(n)) n = 1;
  n = Math.max(min, Math.min(max, n));
  return Math.round(n * 100) / 100;
}

/**
 * Keep enlarged mobile layouts wide enough for nested controls. CSS media
 * queries still use the physical viewport width, so transform scale alone can
 * otherwise produce a much narrower logical layout than the responsive rules
 * expect (for example 393 / 1.4 = 281px).
 */
export function resolvePinchScale(scale) {
  const n = Number(scale);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return n;
}

export function isPhoneCssWidth(width) {
  const n = Math.max(0, Number(width) || 0);
  return n >= 280 && n <= 540;
}

/**
 * CSS layout width of the physical phone. Chrome "Desktop site" inflates
 * innerWidth/visualViewport to ~980px; screen.width on Android stays in CSS px.
 * Pinch-zoom shrinks visualViewport.width, so multiply it back by scale.
 */
export function resolvePhoneLayoutWidth({
  visualWidth,
  pinchScale = 1,
  screenWidth = 0,
}) {
  const pinch = resolvePinchScale(pinchScale);
  const visual = Math.max(0, Number(visualWidth) || 0);
  const layout = visual * pinch;
  const screen = Math.max(0, Number(screenWidth) || 0);
  if (isPhoneCssWidth(screen) && layout > screen * 1.15) return screen;
  return layout || screen;
}

export function resolveLayoutCssWidth({
  visualWidth,
  pinchScale = 1,
  innerWidth = 0,
}) {
  const pinch = resolvePinchScale(pinchScale);
  const visual = Math.max(0, Number(visualWidth) || 0);
  const inner = Math.max(0, Number(innerWidth) || 0);
  return (visual * pinch) || inner;
}

/**
 * Desktop-site tabs keep a ~980px layout viewport that Chrome then overview-
 * scales onto the phone. Compensate so 14.5px * pageZoom paints the same
 * physical size as a mobile-site tab at the same stored pageZoom.
 */
export function resolveFitCompensation({ layoutCssWidth, canonicalWidth }) {
  const layout = Math.max(0, Number(layoutCssWidth) || 0);
  const canonical = Math.max(0, Number(canonicalWidth) || 0);
  if (canonical <= 0 || layout <= canonical * 1.15) return 1;
  return layout / canonical;
}

/**
 * Internal scale-root transform. May exceed PAGE_SCALE_MAX when compensating
 * a leftover desktop-site layout viewport. User-facing pageZoom stays clamped.
 */
export function resolveTransformScale({
  requestedScale,
  pinchScale = 1,
  fitCompensation = 1,
}) {
  const requested = clampPageScale(requestedScale);
  const pinch = resolvePinchScale(pinchScale);
  const fit = Number(fitCompensation);
  const f = Number.isFinite(fit) && fit > 0 ? fit : 1;
  return requested * f / pinch;
}

export function resolveEffectiveMobileScale({
  shellWidth,
  requestedScale,
  minLogicalWidth = MOBILE_MIN_LOGICAL_WIDTH,
}) {
  const requested = clampPageScale(requestedScale);
  const width = Math.max(0, Number(shellWidth) || 0);
  const floor = Math.max(1, Number(minLogicalWidth) || MOBILE_MIN_LOGICAL_WIDTH);
  if (requested <= 1 || width <= 0) return requested;

  const widthLimited = Math.floor((width / floor) * 100) / 100;
  return clampPageScale(Math.min(requested, Math.max(PAGE_SCALE_MIN, widthLimited)));
}

/**
 * @param {{ shellWidth: number, shellHeight: number, pageScale: number }} input
 * @returns {{
 *   pageScale: number,
 *   logicalWidth: number,
 *   logicalHeight: number,
 *   visualWidth: number,
 *   visualHeight: number,
 *   transform: string,
 *   transformMatrix: string,
 * }}
 */
export function computeScaleRootLayout({ shellWidth, shellHeight, pageScale, clamp = true }) {
  const w = Math.max(0, Number(shellWidth) || 0);
  const h = Math.max(0, Number(shellHeight) || 0);
  const raw = Number(pageScale);
  const s = clamp
    ? clampPageScale(pageScale)
    : (Number.isFinite(raw) && raw > 0 ? raw : 1);
  const logicalWidth = s > 0 ? w / s : w;
  const logicalHeight = s > 0 ? h / s : h;
  return {
    pageScale: s,
    logicalWidth,
    logicalHeight,
    // After transform: scale(s) from top-left, visual size equals shell content box.
    visualWidth: w,
    visualHeight: h,
    transform: `scale(${s})`,
    transformMatrix: `matrix(${s}, 0, 0, ${s}, 0, 0)`,
  };
}

/**
 * Shell content box = VisualViewport size minus real safe-area insets.
 * Safe insets are NOT multiplied by pageScale.
 */
export function computeShellContentBox({
  viewportWidth,
  viewportHeight,
  safeTop = 0,
  safeRight = 0,
  safeBottom = 0,
  safeLeft = 0,
}) {
  const vw = Math.max(0, Number(viewportWidth) || 0);
  const vh = Math.max(0, Number(viewportHeight) || 0);
  const top = Math.max(0, Number(safeTop) || 0);
  const right = Math.max(0, Number(safeRight) || 0);
  const bottom = Math.max(0, Number(safeBottom) || 0);
  const left = Math.max(0, Number(safeLeft) || 0);
  return {
    shellWidth: Math.max(0, vw - left - right),
    shellHeight: Math.max(0, vh - top - bottom),
    insetTop: top,
    insetRight: right,
    insetBottom: bottom,
    insetLeft: left,
  };
}
