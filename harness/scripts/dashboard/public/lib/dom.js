// Tiny DOM layer: h() builds nodes, patch() updates the page in place, so focus, scroll and entry animations survive
// live updates. Text only ever becomes text nodes; markup from data is impossible by construction.

const SVG_NS = 'http://www.w3.org/2000/svg';
const PROPS = new Set(['value', 'checked', 'disabled', 'selected']);

function dispatch(e) { this.__on?.[e.type]?.call(this, e); }

function fill(el, props, children) {
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'key') el.__key = String(v);
    else if (k === 'style') for (const [p, x] of Object.entries(v)) el.style.setProperty(p, String(x));
    else if (k.startsWith('on')) { const type = k.slice(2).toLowerCase(); (el.__on ??= {})[type] = v; el.addEventListener(type, dispatch); }
    else if (!PROPS.has(k)) el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...flat(children));
  // After the children: a <select> takes its value only when the options exist.
  for (const k of PROPS) if (props && props[k] !== undefined && props[k] !== null) { el[k] = props[k]; (el.__props ??= {})[k] = props[k]; }
  return el;
}

const flat = (children) => children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== '').map((c) => (c instanceof Node ? c : document.createTextNode(String(c))));

/** h('div', { class: 'card', onClick, style: { width: '5%' }, key }, ...children) */
export const h = (tag, props, ...children) => fill(document.createElement(tag), props, children);
export const svg = (tag, props, ...children) => fill(document.createElementNS(SVG_NS, tag), props, children);

function update(old, next) {
  if (old === next) return;
  if (old.nodeType === Node.TEXT_NODE) { if (old.data !== next.data) old.data = next.data; return; }
  for (const { name } of [...old.attributes]) if (name !== 'style' && !next.hasAttribute(name)) old.removeAttribute(name);
  for (const { name, value } of next.attributes) if (name !== 'style' && old.getAttribute(name) !== value) old.setAttribute(name, value);
  if (old.style.cssText !== next.style.cssText) old.style.cssText = next.style.cssText;
  for (const type of Object.keys(next.__on ?? {})) if (!old.__on?.[type]) old.addEventListener(type, dispatch);
  old.__on = next.__on;
  patch(old, [...next.childNodes]);
  // What the user is typing right now is never overwritten. A slider has nothing half-typed.
  for (const [k, v] of Object.entries(next.__props ?? {})) if (old[k] !== v && !(k === 'value' && old === document.activeElement && old.type !== 'range')) old[k] = v;
  old.__props = next.__props;
}

/** Makes the children of parent equal to `next`, reusing nodes with the same key (or the same tag in the same place). */
export function patch(parent, next) {
  const nodes = flat([next]);
  const keyed = new Map();
  for (const c of parent.childNodes) if (c.__key !== undefined) keyed.set(c.__key, c);
  // Gone nodes first: then the others stay where they are, and moving a node would take the focus away from it.
  const focused = document.activeElement, wanted = new Set(nodes.map((n) => n.__key));
  for (const [key, c] of keyed) if (!wanted.has(key)) { keyed.delete(key); c.remove(); }
  let cur = parent.firstChild;
  for (const n of nodes) {
    let same = n.__key !== undefined ? keyed.get(n.__key) : cur && cur.__key === undefined ? cur : null;
    if (same && same.nodeName !== n.nodeName) same = null;
    if (!same) { parent.insertBefore(n, cur); continue; }
    if (n.__key !== undefined) keyed.delete(n.__key);
    if (same === cur) cur = cur.nextSibling; else parent.insertBefore(same, cur);
    update(same, n);
  }
  while (cur) { const after = cur.nextSibling; cur.remove(); cur = after; }
  if (focused !== document.activeElement && parent.contains(focused)) focused.focus({ preventScroll: true });
}

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Runs change() and glides elements with the same data-flip to their new places. */
export function flip(root, change) {
  if (reducedMotion()) { change(); return; }
  const rects = () => new Map([...root.querySelectorAll('[data-flip]')].map((el) => [el.dataset.flip, { el, r: el.getBoundingClientRect() }]));
  const before = rects();
  change();
  for (const [id, { el, r }] of rects()) {
    const b = before.get(id)?.r;
    if (!b || (Math.abs(b.left - r.left) < 1 && Math.abs(b.top - r.top) < 1)) continue;
    el.animate([{ transform: `translate(${b.left - r.left}px, ${b.top - r.top}px)`, zIndex: 1 }, { transform: 'none', zIndex: 1 }], { duration: 450, easing: 'cubic-bezier(.2, .7, .2, 1)' });
  }
}
