/**
 * overlay.mjs — numbered boxes drawn over a page before a screenshot.
 *
 * Pure string builders (no I/O): the caller sends the script through
 * `client.eval()` from ab.mjs. The overlay is one SVG as large as the whole
 * document, `position: absolute` at the document origin with
 * `pointer-events: none` and the largest z-index, so a full-page screenshot
 * shows the boxes below the fold too. It is styled through SVG attributes and
 * CSSOM only, so a strict Content-Security-Policy (`style-src 'self'`) cannot block it.
 */

/** id of the overlay element; `overlayRemoveJs()` removes it. */
export const OVERLAY_ID = "goldberry-overlay";

/**
 * overlayInjectJs(boxes) -> JS expression that replaces any previous overlay
 * with one rectangle per box and returns the number of boxes drawn.
 * `boxes: [{ index, x, y, width, height }]` — in DOCUMENT pixels (the box an
 * element reports at `left + scrollX`, `top + scrollY`); `index` is the number
 * printed on the label, exactly as given.
 */
export function overlayInjectJs(boxes) {
  return `(() => {
  document.getElementById(${JSON.stringify(OVERLAY_ID)})?.remove();
  const boxes = ${JSON.stringify(boxes)};
  const NS = "http://www.w3.org/2000/svg";
  const make = (tag, attrs) => {
    const el = document.createElementNS(NS, tag);
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, String(value));
    return el;
  };
  const root = document.documentElement;
  const body = document.body;
  const width = Math.max(root.scrollWidth, root.clientWidth, body ? body.scrollWidth : 0);
  const height = Math.max(root.scrollHeight, root.clientHeight, body ? body.scrollHeight : 0);
  const svg = make("svg", { id: ${JSON.stringify(OVERLAY_ID)}, width, height, viewBox: \`0 0 \${width} \${height}\`, "aria-hidden": "true", focusable: "false" });
  Object.assign(svg.style, {
    position: "absolute", left: "0", top: "0", width: \`\${width}px\`, height: \`\${height}px\`, margin: "0", padding: "0",
    display: "block", visibility: "visible", opacity: "1", pointerEvents: "none", zIndex: "2147483647",
  });
  for (const box of boxes) {
    const label = String(box.index);
    const group = make("g", {});
    group.appendChild(make("rect", { x: box.x - 1.5, y: box.y - 1.5, width: box.width + 3, height: box.height + 3, fill: "none", stroke: "#ff3366", "stroke-width": 3 }));
    group.appendChild(make("rect", { x: box.x, y: box.y, width: Math.max(28, 12 + 10 * label.length), height: 28, rx: 4, fill: "#ff3366" }));
    const text = make("text", { x: box.x + Math.max(14, 6 + 5 * label.length), y: box.y + 20, "text-anchor": "middle", fill: "#ffffff", "font-size": 18, "font-weight": 700 });
    Object.assign(text.style, { fontFamily: "system-ui, sans-serif", fontSize: "18px", fontWeight: "700", lineHeight: "1", fill: "#ffffff" });
    text.textContent = label;
    group.appendChild(text);
    svg.appendChild(group);
  }
  root.appendChild(svg);
  return boxes.length;
})()`;
}

/** JS expression that removes the overlay; returns true when there was one. */
export function overlayRemoveJs() {
  return `(() => {
  const el = document.getElementById(${JSON.stringify(OVERLAY_ID)});
  if (el) el.remove();
  return el !== null;
})()`;
}
