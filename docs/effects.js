// Plays the firmware's own light effects. effects.dat holds what each step of an effect writes, recorded from the firmware
// (tools/record_effects.py), so the pictures move like the real keyboard, at every speed. No DOM here except in paint().
import { KEYS, CUSTOM, getColor } from "./protocol.js";
const N = KEYS.length;                                                  // the recordings use the order of KEYS
let table = null;
const name = (mode, multi, dir) => mode * 4 + (multi ? 2 : 0) + (dir ? 1 : 0);

export async function unpack(gz) {
  const d = new Uint8Array(await new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  let at = d.indexOf(10); const head = JSON.parse(new TextDecoder().decode(d.subarray(0, at++)));
  const palette = head.palette.map((h) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16))), take = (n) => d.subarray(at, at += n), out = new Map();
  for (const e of head.effects) out.set(name(e.mode, e.multi, e.dir), { ...e, colors: e.colors.map((c) => palette[c]), power: take(N), color: take(N), powers: take(N * e.steps), paints: take(N * e.steps) });
  if (at !== d.length) throw new Error("effects.dat has a different length than its header says");
  return out;
}
export async function load(url = new URL("effects.dat", import.meta.url)) { const r = await fetch(url); if (!r.ok) throw new Error("effects.dat: " + r.status); table = await unpack(await r.arrayBuffer()); return table; }
/** Some effects have no one-colour form, most look the same in both directions: then the nearest recording is used. */
export const recording = (l, from = table) => from && [[l.multi, l.dir], [l.multi, 0], [1, l.dir], [1, 0]].map(([m, d]) => from.get(name(l.mode, m, d))).find(Boolean) || null;

/** One running picture. at(ms, light, colors) moves it to that moment and returns 61 colours, 0-255 per channel, at full brightness. */
export class Player {
  constructor(from) { this.from = from; this.rec = null; }
  #start(rec, now) { this.rec = rec; this.power = Uint8Array.from(rec.power); this.color = Uint8Array.from(rec.color); this.step = 0; this.left = rec.periods[2] / 4; this.now = now; }
  #next() {
    const { rec } = this, s = this.step;
    for (let k = 0; k < N; k++) { const p = rec.powers[k * rec.steps + s], c = rec.paints[k * rec.steps + s]; if (p) this.power[k] = p; if (c) this.color[k] = c - 1; }
    if ((this.step = s + 1) === rec.steps) { this.step = 0; this.power.set(rec.power); this.color.set(rec.color); }     // the end meets the start
  }
  /** Time in units of 2 ms, the firmware's own. */
  #run(units, speed) {
    const { rec } = this, period = rec.periods[Math.min(5, Math.max(1, speed)) - 1] / 4; this.left = Math.min(this.left, period);
    while (units > 0) {
      const n = Math.min(units, this.left); if (rec.fades) this.fade(n); units -= n; this.left -= n;
      if (this.left <= 0) { this.#next(); this.left += period; }
    }
  }
  fade(n) { this.rest = (this.rest || 0) + n; const by = Math.floor(this.rest); this.rest -= by; if (by) for (let k = 0; k < N; k++) this.power[k] = Math.max(0, this.power[k] - by); }
  at(now, l, colors) {
    if (l.mode === CUSTOM) return KEYS.map((k) => getColor(colors, k.id));
    const rec = l.mode ? recording(l, this.from) : null; if (!rec) return KEYS.map(() => l.mode ? l.rgb : [0, 0, 0]);
    if (rec !== this.rec) { this.#start(rec, now); if (rec.steps > 1) this.#run(rec.periods[2] / 4 * Math.min(40, rec.steps / 3), 3); }     // not from the dark first moment
    this.#run(Math.min(250, Math.max(0, now - this.now)) / 2, l.speed); this.now = now;     // a page in the background does not catch up
    const one = !rec.multi;
    return KEYS.map((_, k) => { const p = this.power[k] / 255, c = one ? l.rgb : rec.colors[this.color[k]]; return [c[0] * p, c[1] * p, c[2] * p]; });
  }
}
/** The light of an LED as the eye sees it next to a screen: weak light still shows. */
export const seen = (rgb, dim = 1) => rgb.map((v) => Math.round(30 + 225 * (v / 255 * dim) ** .6));
export const WIDTH = 15, ROWS = 5;
/** The same light on the photo of the keyboard; place gives each key's rectangle in a picture `width` wide. */
export function glow(canvas, colors, dim, place, width) {
  const g = canvas.getContext("2d"), s = canvas.width / width; g.clearRect(0, 0, canvas.width, canvas.height);
  KEYS.forEach((k, i) => { g.fillStyle = `rgb(${colors[i].map((v) => Math.round(255 * (v / 255 * dim) ** .6))})`; g.fillRect(...place(k).map((v) => v * s)); });
}
export function paint(canvas, colors, dim = 1) {
  const g = canvas.getContext("2d"), u = canvas.width / WIDTH, gap = Math.max(1, u * .1);
  g.clearRect(0, 0, canvas.width, canvas.height);
  KEYS.forEach((k, i) => { g.fillStyle = `rgb(${seen(colors[i], dim)})`; g.beginPath(); g.roundRect(k.x * u + gap / 2, k.y * u + gap / 2, k.w * u - gap, u - gap, u * .18); g.fill(); });
}
