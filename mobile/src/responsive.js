// Responsive layout helpers (pure, unit-tested). The app declares
// ios.supportsTablet=true and Android foldables/split-screen can resize
// the window at runtime, so grids must derive columns from the CURRENT
// width (useWindowDimensions), never a module-load Dimensions snapshot.
export function columnsForWidth(width) {
  const w = Number(width) || 0;
  if (w >= 1200) return 5;
  if (w >= 900) return 4;
  if (w >= 600) return 3;
  return 2;
}
export function cardWidthFor(width, columns, { gap = 10, padding = 12 } = {}) {
  const cols = Math.max(1, columns || columnsForWidth(width));
  return Math.max(120, Math.floor((width - padding * 2 - gap * (cols - 1)) / cols));
}
export function clampFabPosition(pos, { width, height, size = 56, margin = 16, top = 80, bottom = 160 } = {}) {
  const maxX = Math.max(margin, width - size - margin);
  const maxY = Math.max(top, height - size - bottom);
  return {
    x: Math.min(Math.max(margin, pos?.x ?? maxX), maxX),
    y: Math.min(Math.max(top, pos?.y ?? maxY), maxY),
  };
}
