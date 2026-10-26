// The ring probe (owner: tour): evaluated in the page by tour-ring.spec.ts, it defines globalThis.ringProbe(), which
// checks that every visible [data-tour-ring] and [data-tour-mark] is a complete, visible outline of its target.
// Plain JavaScript so it runs in the page as written. For each ring or mark it:
// - walks each side of the box every 8 px, 1 px inside the stroke, plus one point on each rounded corner, and asks
//   document.elementsFromPoint (with every element hit-testable for the read) what paints on top there:
//     ring     the ring itself
//     allowed  a popover, menu, dialog or listbox over the target that does not contain it, the tour card, or the
//              assistant's own UI ([data-assist-ui])
//     defect   anything else that paints at that point (a background, a border band, its own text, a replaced
//              element or an SVG shape), named by tag, test id, data-tour, role and aria-label
//     missing  nothing of the ring is hit there (off screen)
// - checks that every side that is not faded draws a visible stroke (a border, or the mark's outline), inside the
//   window;
// - checks that every faded side (data-clip) sits where the target continues inside an ancestor that really scrolls
//   on that axis. A fade at the window edge or at a clip that does not scroll is a defect.
// The ring's target comes from React's fiber (TourRing props.target, SecondaryMark props.el) in a dev build, else from
// the tour card's aria-describedby link.
(function () {
  const STEP = 8;
  const INSET = 1;
  const ALLOWED_LAYER = '[data-radix-popper-content-wrapper], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="tooltip"]';
  const SIDES = ["top", "right", "bottom", "left"];

  const R = (r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });

  function describe(el) {
    if (!el || el.nodeType !== 1) return String(el);
    const bits = [el.tagName.toLowerCase()];
    for (const [attr, fmt] of [["data-testid", (v) => `[data-testid=${v}]`], ["data-tour", (v) => `[data-tour="${v}"]`], ["role", (v) => `[role=${v}]`], ["aria-label", (v) => `[aria-label="${v.slice(0, 40)}"]`]]) {
      const v = el.getAttribute(attr);
      if (v) bits.push(fmt(v));
    }
    return bits.join("");
  }

  function name(el) {
    const out = [describe(el)];
    let n = 0;
    for (let p = el.parentElement; p && p !== document.body && n < 2; p = p.parentElement) {
      if (p.getAttribute("data-testid") || p.getAttribute("data-tour") || p.getAttribute("aria-label") || p.getAttribute("role") || ["HEADER", "NAV", "ASIDE", "MAIN", "TABLE", "TR"].includes(p.tagName)) { out.push(describe(p)); n++; }
    }
    return out.join(" < ");
  }

  function targetOf(node) {
    const k = Object.keys(node).find((key) => key.startsWith("__reactFiber$"));
    for (let f = k ? node[k] : null; f; f = f.return) {
      const p = typeof f.type === "function" ? f.memoizedProps || {} : {};
      if (p.target instanceof Element) return p.target;
      if (p.el instanceof Element) return p.el;
    }
    const body = document.querySelector("[data-tour-card] p[id]");
    return body ? document.querySelector(`[aria-describedby~="${body.id}"]`) : null;
  }

  const alpha = (c) => {
    if (!c || c === "transparent") return 0;
    const m = /rgba?\(([^)]+)\)/.exec(c);
    if (m) { const parts = m[1].split(/[ ,/]+/).filter(Boolean); return parts.length >= 4 ? Number(parts[3]) : 1; }
    const o = /\/\s*([\d.]+)\s*\)$/.exec(c);
    return o ? Number(o[1]) : 1;
  };

  function opacityChain(el) {
    let op = 1;
    for (let p = el; p && p.nodeType === 1; p = p.parentElement) op *= Number(getComputedStyle(p).opacity);
    return op;
  }

  function paintsAt(el, x, y) {
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "contents") return false;
    if (opacityChain(el) < 0.05) return false;
    if (el instanceof SVGElement && !(el instanceof SVGSVGElement)) return true;
    if (["IMG", "CANVAS", "VIDEO", "INPUT", "TEXTAREA", "SELECT", "IFRAME"].includes(el.tagName)) return true;
    if (alpha(cs.backgroundColor) > 0.05 || cs.backgroundImage !== "none") return true;
    if (cs.backdropFilter && cs.backdropFilter !== "none") return true;
    if (cs.boxShadow !== "none" && cs.boxShadow.includes("inset")) return true;
    const r = el.getBoundingClientRect();
    const bw = (s) => parseFloat(cs[`border${s}Width`]) || 0, bc = (s) => alpha(cs[`border${s}Color`]) > 0.05;
    if ((bw("Top") && bc("Top") && y < r.top + bw("Top")) || (bw("Bottom") && bc("Bottom") && y > r.bottom - bw("Bottom")) ||
        (bw("Left") && bc("Left") && x < r.left + bw("Left")) || (bw("Right") && bc("Right") && x > r.right - bw("Right"))) return true;
    for (const c of el.childNodes) {
      if (c.nodeType !== 3 || !c.textContent.trim()) continue;
      const rg = document.createRange();
      rg.selectNodeContents(c);
      for (const q of rg.getClientRects()) if (x >= q.left && x <= q.right && y >= q.top && y <= q.bottom) return true;
    }
    return false;
  }

  /** The clip rect of `el` and, per side, the element that set that edge and whether it scrolls on that axis. */
  function clipSources(el) {
    const r = { left: 0, top: 0, right: document.documentElement.clientWidth, bottom: window.innerHeight };
    const src = { left: "window", top: "window", right: "window", bottom: "window" };
    for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.overflowX !== "visible" || cs.overflowY !== "visible") {
        const b = p.getBoundingClientRect();
        const inner = { left: b.left + p.clientLeft, top: b.top + p.clientTop, right: b.left + p.clientLeft + p.clientWidth, bottom: b.top + p.clientTop + p.clientHeight };
        const tag = { name: name(p), x: /auto|scroll/.test(cs.overflowX) && p.scrollWidth > p.clientWidth + 1, y: /auto|scroll/.test(cs.overflowY) && p.scrollHeight > p.clientHeight + 1 };
        // A scroller whose edge meets a tighter one (the main pane at the bottom of the window) is the clip that counts.
        const tie = (a, b, sc, s) => Math.abs(a - b) < 0.5 && sc && (src[s] === "window" || !src[s][s === "top" || s === "bottom" ? "y" : "x"]);
        if (inner.left > r.left + 0.5 || tie(inner.left, r.left, tag.x, "left")) { r.left = inner.left; src.left = tag; }
        if (inner.top > r.top + 0.5 || tie(inner.top, r.top, tag.y, "top")) { r.top = inner.top; src.top = tag; }
        if (inner.right < r.right - 0.5 || tie(inner.right, r.right, tag.x, "right")) { r.right = inner.right; src.right = tag; }
        if (inner.bottom < r.bottom - 0.5 || tie(inner.bottom, r.bottom, tag.y, "bottom")) { r.bottom = inner.bottom; src.bottom = tag; }
      }
      if (cs.position === "fixed") break;
    }
    return { rect: r, src };
  }
  const axisOf = (side) => (side === "top" || side === "bottom" ? "y" : "x");
  const srcText = (s, side) => (s === "window" ? "the window edge" : `${s.name} (${s[axisOf(side)] ? "scrolls" : "does not scroll"})`);

  function samplePoints(box, radii) {
    const pts = [];
    const e = 0.01;
    const sides = {
      top: { from: box.left + Math.max(radii.tl, 2), to: box.right - Math.max(radii.tr, 2), at: (t) => [t, box.top + INSET] },
      bottom: { from: box.left + Math.max(radii.bl, 2), to: box.right - Math.max(radii.br, 2), at: (t) => [t, box.bottom - INSET - e] },
      left: { from: box.top + Math.max(radii.tl, 2), to: box.bottom - Math.max(radii.bl, 2), at: (t) => [box.left + INSET, t] },
      right: { from: box.top + Math.max(radii.tr, 2), to: box.bottom - Math.max(radii.br, 2), at: (t) => [box.right - INSET - e, t] },
    };
    for (const [side, s] of Object.entries(sides)) {
      if (s.to <= s.from) continue;
      const n = Math.max(1, Math.floor((s.to - s.from) / STEP));
      for (let i = 0; i <= n; i++) { const [x, y] = s.at(s.from + ((s.to - s.from) * i) / n); pts.push({ side, x, y }); }
    }
    const k = Math.SQRT1_2;
    const corner = (side, rad, dx, dy) => {
      const ox = dx < 0 ? box.left : box.right - e, oy = dy < 0 ? box.top : box.bottom - e;
      if (rad <= 1) { pts.push({ side, x: ox - dx * INSET, y: oy - dy * INSET }); return; }
      const cx = ox - dx * rad, cy = oy - dy * rad;
      pts.push({ side, x: cx + dx * (rad - INSET) * k, y: cy + dy * (rad - INSET) * k });
    };
    corner("top-left", radii.tl, -1, -1);
    corner("top-right", radii.tr, 1, -1);
    corner("bottom-left", radii.bl, -1, 1);
    corner("bottom-right", radii.br, 1, 1);
    return pts;
  }

  function classify(stack, ring, target, x, y) {
    for (const el of stack) {
      if (el === ring) return { kind: "ring" };
      if (el.closest("[data-tour-ring],[data-tour-mark]")) continue;
      if (!paintsAt(el, x, y)) continue;
      const wrap = el.closest("[data-radix-popper-content-wrapper]");
      if (el.closest("[data-tour-card]") || (wrap && wrap.querySelector("[data-tour-card]"))) return { kind: "allowed", label: "tour card" };
      const assist = el.closest("[data-assist-ui]");
      if (assist) return { kind: "allowed", label: `assistant UI ${describe(assist)}` };
      const layer = el.closest(ALLOWED_LAYER);
      if (layer && !(target && layer.contains(target))) return { kind: "allowed", label: `layer over the target ${describe(layer)}` };
      return { kind: "defect", label: target && (el === target || target.contains(el)) ? `its own target ${name(el)}` : name(el) };
    }
    return { kind: "missing" };
  }

  function probeOne(node) {
    const kind = node.hasAttribute("data-tour-ring") ? "ring" : "mark";
    const target = targetOf(node);
    const cs = getComputedStyle(node);
    const box = R(node.getBoundingClientRect());
    const clip = target ? clipSources(target) : null;
    const clipped = (node.getAttribute("data-clip") || "").split(" ").filter(Boolean);
    const inside = (node.getAttribute("data-inside") || "").split(" ").filter(Boolean);
    const radii = { tl: parseFloat(cs.borderTopLeftRadius) || 0, tr: parseFloat(cs.borderTopRightRadius) || 0, bl: parseFloat(cs.borderBottomLeftRadius) || 0, br: parseFloat(cs.borderBottomRightRadius) || 0 };
    const defects = [];
    const counts = {};
    for (const p of samplePoints(box, radii)) {
      const c = classify(document.elementsFromPoint(p.x, p.y), node, target, p.x, p.y);
      const s = (counts[p.side] ??= { points: 0, ring: 0, allowed: 0, defect: {}, missing: 0 });
      s.points++;
      if (c.kind === "ring") s.ring++;
      else if (c.kind === "allowed") s.allowed++;
      else if (c.kind === "missing") s.missing++;
      else s.defect[c.label] = (s.defect[c.label] || 0) + 1;
    }
    for (const [side, s] of Object.entries(counts)) {
      for (const [label, n] of Object.entries(s.defect)) defects.push(`${side}: ${n}/${s.points} points painted under ${label} (ring z ${cs.zIndex})`);
      if (s.missing) defects.push(`${side}: ${s.missing}/${s.points} points where the ring is not hit at all`);
    }
    // Every side that does not fade draws a visible stroke, inside the window.
    const vw = document.documentElement.clientWidth, vh = window.innerHeight;
    const outlineOk = kind === "mark" && cs.outlineStyle !== "none" && (parseFloat(cs.outlineWidth) || 0) >= 1 && alpha(cs.outlineColor) > 0.5;
    const outlineOutside = Math.max(0, (parseFloat(cs.outlineWidth) || 0) + (parseFloat(cs.outlineOffset) || 0));
    for (const side of SIDES) {
      if (clipped.includes(side)) continue;
      const Side = side[0].toUpperCase() + side.slice(1);
      const borderOk = (parseFloat(cs[`border${Side}Width`]) || 0) >= 1.5 && alpha(cs[`border${Side}Color`]) > 0.5;
      if (!borderOk && !outlineOk) defects.push(`${side}: no visible stroke (border ${cs[`border${Side}Width`]} ${cs[`border${Side}Color`]})`);
      const out = borderOk || !outlineOk ? 0 : outlineOutside;
      const edge = side === "top" ? box.top - out : side === "left" ? box.left - out : side === "right" ? box.right + out : box.bottom + out;
      if ((side === "top" || side === "left") && edge < -0.5) defects.push(`${side}: stroke starts ${-edge}px outside the window`);
      if (side === "right" && edge > vw + 0.5) defects.push(`right: stroke ends ${edge - vw}px outside the window`);
      if (side === "bottom" && edge > vh + 0.5) defects.push(`bottom: stroke ends ${edge - vh}px outside the window`);
    }
    // A fade only where the target continues inside a real scroller on that axis.
    const allowedFades = [];
    for (const side of clipped) {
      const src = clip ? clip.src[side] : "window";
      if (src !== "window" && src[axisOf(side)]) allowedFades.push(`${side}: continues in ${srcText(src, side)}`);
      else defects.push(`${side}: faded out by the mask at ${srcText(src, side)}, no edge drawn`);
    }
    return { kind, target: target ? name(target) : null, z: Number(cs.zIndex), box, targetRect: target ? R(target.getBoundingClientRect()) : null, clipped, inside, radii, counts, allowedFades, defects };
  }

  globalThis.ringProbe = function ringProbe() {
    const nodes = [...document.querySelectorAll("[data-tour-ring],[data-tour-mark]")].filter((n) => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    const style = document.createElement("style");
    style.textContent = "*, *::before, *::after { pointer-events: auto !important; }";
    document.head.appendChild(style);
    let rings;
    try { rings = nodes.map(probeOne); } finally { style.remove(); }
    return {
      url: location.pathname + location.search,
      step: document.querySelector("[data-tour-card]")?.getAttribute("data-step") ?? null,
      rings,
      defects: rings.flatMap((r, i) => r.defects.map((d) => `${r.kind} ${i} on ${r.target}: ${d}`)),
    };
  };
})();
