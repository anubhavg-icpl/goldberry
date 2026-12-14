/**
 * Deterministic cross-check of a model finding against the DOM extract of its region
 * (`pages/<page>/<capture>.elements.json`, written by diff). The result feeds the confidence
 * adjustment only: it never decides pass or fail (P1).
 */

const LARGE_TEXT_PX = 24;
const LARGE_BOLD_TEXT_PX = 18.66;
const CONTRAST_NORMAL = 4.5;
const CONTRAST_LARGE = 3;
const NAME_CHARS = 60;

const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/;
const RGB_COMMA = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*(?:,\s*(\d+(?:\.\d+)?)\s*)?\)$/;
const RGB_SPACE = /^rgba?\(\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s*(?:\/\s*(\d+(?:\.\d+)?%?)\s*)?\)$/;

/**
 * The subset of an elements.json entry this module reads.
 * @typedef {object} DomElement
 * @property {number} index
 * @property {string} [tag]
 * @property {string} [role]
 * @property {string} [name]
 * @property {string} [text]
 * @property {import("./types.mjs").BBox} [bbox]
 * @property {boolean} [visible]
 * @property {number} [scrollWidth]
 * @property {number} [scrollHeight]
 * @property {number} [clientWidth]
 * @property {number} [clientHeight]
 * @property {string|number} [fontSize]
 * @property {string|number} [fontWeight]
 * @property {string} [color]
 * @property {string} [effectiveBackground]
 * @property {boolean} [broken]
 */

/**
 * The fields of a model finding the DOM check needs. `bbox` is in page coordinates.
 * @typedef {{ element: number|null, bbox: import("./types.mjs").BBox|null, category: string }} DomFinding
 */

/** @typedef {{ r: number, g: number, b: number, a: number }} Rgb */

const unavailable = (detail) => ({ status: "unavailable", detail });
const confirmed = (detail) => ({ status: "confirmed", detail });
const contradicted = (detail) => ({ status: "contradicted", detail });

/**
 * Parse a CSS color as Chrome serializes computed styles: hex, rgb()/rgba(), transparent.
 * @param {unknown} input
 * @returns {Rgb|null}
 */
export function parseColor(input) {
  if (typeof input !== "string") return null;
  const text = input.trim().toLowerCase();
  if (text === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  const hex = HEX.exec(text);
  if (hex) {
    const digits = hex[1].length <= 4 ? [...hex[1]].map((digit) => digit + digit).join("") : hex[1];
    const rgb = parseInt(digits.slice(0, 6), 16);
    return {
      r: (rgb >> 16) & 255,
      g: (rgb >> 8) & 255,
      b: rgb & 255,
      a: digits.length === 8 ? parseInt(digits.slice(6, 8), 16) / 255 : 1,
    };
  }
  const match = RGB_COMMA.exec(text) ?? RGB_SPACE.exec(text);
  if (!match) return null;
  const alpha = match[4] === undefined ? 1 : match[4].endsWith("%") ? parseFloat(match[4]) / 100 : parseFloat(match[4]);
  return {
    r: Math.min(255, Math.round(Number(match[1]))),
    g: Math.min(255, Math.round(Number(match[2]))),
    b: Math.min(255, Math.round(Number(match[3]))),
    a: Math.min(1, Math.max(0, alpha)),
  };
}

/**
 * WCAG relative luminance of an opaque color.
 * @param {Rgb} param0
 * @returns {number}
 */
export function relativeLuminance({ r, g, b }) {
  const [red, green, blue] = [r, g, b].map((value) => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/**
 * WCAG contrast ratio between two opaque colors: 1 (identical) to 21 (black on white).
 * @param {Rgb} first
 * @param {Rgb} second
 * @returns {number}
 */
export function contrastRatio(first, second) {
  const a = relativeLuminance(first);
  const b = relativeLuminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/**
 * @param {import("./types.mjs").BBox} a
 * @param {import("./types.mjs").BBox} b
 * @returns {number} the shared area, 0 when the boxes do not overlap
 */
export function intersectionArea(a, b) {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

/**
 * `inner` lies entirely inside `outer`.
 * @param {import("./types.mjs").BBox} outer
 * @param {import("./types.mjs").BBox} inner
 */
function containsRect(outer, inner) {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

/**
 * The element whose bbox overlaps `bbox` the most (ties go to the smaller element), or null.
 * @param {import("./types.mjs").BBox} bbox
 * @param {DomElement[]} elements
 * @returns {DomElement|null}
 */
export function matchElementByBbox(bbox, elements) {
  let best = null;
  let bestArea = 0;
  for (const element of elements) {
    if (element.visible === false || !element.bbox) continue;
    const area = intersectionArea(bbox, element.bbox);
    const tighter =
      area === bestArea && best?.bbox && element.bbox.width * element.bbox.height < best.bbox.width * best.bbox.height;
    if (area > bestArea || tighter) {
      best = element;
      bestArea = area;
    }
  }
  return best;
}

function describe(element) {
  const kind = element.role ?? element.tag ?? "element";
  const label = element.name ?? element.text ?? "";
  return label ? `${kind} ${JSON.stringify(label.slice(0, NAME_CHARS))}` : kind;
}

function checkClipping(el) {
  const { scrollWidth, scrollHeight, clientWidth, clientHeight } = el;
  if (![scrollWidth, scrollHeight, clientWidth, clientHeight].every((n) => typeof n === "number" && Number.isFinite(n))) {
    return unavailable("no scroll metrics for this element");
  }
  // Inline and unlaid-out elements report zero client boxes; their scroll metrics mean nothing.
  if (clientWidth === 0 && clientHeight === 0) {
    return unavailable("element is inline or not laid out; scroll metrics do not apply");
  }
  if (scrollWidth > clientWidth + 1) return confirmed(`scrollWidth ${scrollWidth} > clientWidth ${clientWidth}`);
  if (scrollHeight > clientHeight + 1) return confirmed(`scrollHeight ${scrollHeight} > clientHeight ${clientHeight}`);
  return contradicted(
    `scrollWidth ${scrollWidth} <= clientWidth ${clientWidth}, scrollHeight ${scrollHeight} <= clientHeight ${clientHeight}`,
  );
}

function checkBrokenImage(el) {
  if (el.broken === true) return confirmed("image failed to load (naturalWidth 0)");
  if (el.broken === false && el.tag?.toLowerCase() === "img") return contradicted("image loaded (naturalWidth > 0)");
  return unavailable("element is not an image; CSS background images cannot be verified");
}

function fontSizePx(el) {
  const raw = el.fontSize;
  if (typeof raw === "number") return raw;
  if (typeof raw !== "string") return undefined;
  const px = /^(\d+(?:\.\d+)?)px$/i.exec(raw.trim());
  if (px) return parseFloat(px[1]);
  const pt = /^(\d+(?:\.\d+)?)pt$/i.exec(raw.trim());
  return pt ? parseFloat(pt[1]) * (4 / 3) : undefined;
}

function isBold(el) {
  const raw = el.fontWeight;
  if (typeof raw === "number") return raw >= 700;
  const weight = raw?.trim().toLowerCase();
  return weight === "bold" || weight === "bolder" || (weight !== undefined && weight !== "" && Number(weight) >= 700);
}

function checkContrast(el) {
  const fg = parseColor(el.color);
  const bg = parseColor(el.effectiveBackground);
  if (!fg) return unavailable(`cannot parse text color ${JSON.stringify(el.color ?? null)}`);
  if (!bg) return unavailable(`cannot parse background ${JSON.stringify(el.effectiveBackground ?? null)}`);
  if (bg.a !== 1) return unavailable("background is not opaque; effective color unknown");
  if (!(el.text ?? "").trim()) return unavailable("element has no text to measure");
  const size = fontSizePx(el);
  const large = size !== undefined && (size >= LARGE_TEXT_PX || (isBold(el) && size >= LARGE_BOLD_TEXT_PX));
  const threshold = large ? CONTRAST_LARGE : CONTRAST_NORMAL;
  // Semi-transparent text (e.g. a disabled label) is composited over its background first.
  const text = {
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1,
  };
  const ratio = contrastRatio(text, bg);
  const rounded = Math.round(ratio * 10) / 10;
  const kind = large ? "large" : "normal";
  return ratio < threshold
    ? confirmed(`contrast ${rounded}:1 is below ${threshold}:1 for ${kind} text`)
    : contradicted(`contrast ${rounded}:1 meets ${threshold}:1 for ${kind} text`);
}

function checkOverlap(el, elements) {
  const box = el.bbox;
  if (!box || box.width <= 0 || box.height <= 0) return unavailable("element has no layout box");
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  for (const other of elements) {
    const otherBox = other.bbox;
    if (other.index === el.index || other.visible === false || !otherBox || otherBox.width <= 0 || otherBox.height <= 0) {
      continue;
    }
    // The DOM extract has no parent links, so only text-containing block-level elements are
    // trustworthy overlap partners (inline children sit inside their parent by design).
    if (!(other.text ?? "").trim() || !(other.clientWidth > 0 && other.clientHeight > 0)) continue;
    const ocx = otherBox.x + otherBox.width / 2;
    const ocy = otherBox.y + otherBox.height / 2;
    const coversOther = ocx >= box.x && ocx <= right && ocy >= box.y && ocy <= bottom;
    const coveredByOther = cx >= otherBox.x && cx <= otherBox.x + otherBox.width && cy >= otherBox.y && cy <= otherBox.y + otherBox.height;
    if (!coversOther && !coveredByOther) continue;
    // A box that fully contains the other is treated as its ancestor, not as an overlap.
    if (containsRect(box, otherBox) || containsRect(otherBox, box)) continue;
    const relation = coversOther ? "lies inside" : "contains the center of";
    return confirmed(
      `center of element ${other.index} ${describe(other)} (${Math.round(ocx)}, ${Math.round(ocy)}) ${relation} element ${el.index} ${describe(el)} bbox`,
    );
  }
  return unavailable("no overlapping element found by bbox centers");
}

const CHECKS = {
  clipping: (el) => checkClipping(el),
  truncation: (el) => checkClipping(el),
  "broken-image": (el) => checkBrokenImage(el),
  contrast: (el) => checkContrast(el),
  overlap: (el, elements) => checkOverlap(el, elements),
};

/**
 * Cross-check one model finding against the DOM extract of its region.
 *
 *  - clipping / truncation: scrollWidth > clientWidth + 1 (or the height pair) -> confirmed,
 *    otherwise contradicted.
 *  - broken-image: element.broken -> confirmed; an <img> that loaded -> contradicted.
 *  - contrast: WCAG ratio of color over effectiveBackground, 4.5:1 (3:1 for large text).
 *  - overlap: the element's bbox contains the center of another text-containing block element
 *    that is not its ancestor -> confirmed, otherwise unavailable.
 *  - every other category: unavailable ("no deterministic check").
 *
 * A finding with `element` null and a bbox is matched to the element with the largest overlap.
 *
 * @param {DomFinding} finding
 * @param {DomElement[]} elements   the elements of the finding's region, bbox in page coordinates
 * @param {import("./types.mjs").BBox} region   the region's bbox in page coordinates
 * @returns {import("./types.mjs").DomCheck}
 */
export function domCheck(finding, elements, region) {
  const check = CHECKS[finding.category];
  if (!check) return unavailable("no deterministic check");

  let element;
  let prefix = "";
  if (finding.element !== null) {
    element = elements.find((candidate) => candidate.index === finding.element);
    if (!element) return unavailable(`element ${finding.element} is not in this region`);
  } else if (finding.bbox) {
    // The model's box may stick out of the crop; match on the part inside the region.
    const x = Math.max(finding.bbox.x, region.x);
    const y = Math.max(finding.bbox.y, region.y);
    const clipped = {
      x,
      y,
      width: Math.min(finding.bbox.x + finding.bbox.width, region.x + region.width) - x,
      height: Math.min(finding.bbox.y + finding.bbox.height, region.y + region.height) - y,
    };
    element = clipped.width > 0 && clipped.height > 0 ? matchElementByBbox(clipped, elements) : null;
    if (!element) return unavailable("bbox matches no element in this region");
    prefix = `bbox matched element ${element.index}; `;
  } else {
    return unavailable("no element or bbox referenced");
  }
  const result = check(element, elements);
  return prefix ? { status: result.status, detail: prefix + result.detail } : result;
}
