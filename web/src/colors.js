// Agent colours derive from the address, so the panels and the 3D plaza agree.
// Plain numbers and CSS strings: the panels must not need three.js to render.

export function colorsFor(address) {
  const h = parseInt(address.slice(2, 8), 16);
  const hue = h % 360;
  const hue2 = ((h >> 9) % 360 + 180) % 360;
  return {
    hue: hue / 360,
    hue2: hue2 / 360,
    css: `hsl(${hue} 55% 55%)`,
    cssAccent: `hsl(${hue2} 90% 62%)`,
  };
}
