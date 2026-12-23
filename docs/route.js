// Addresses: #/keys, #/keys/fn, #/advanced, #/travel, #/live, #/light, #/device, #/backup, #/firmware. #/demo/... is the same without a keyboard.
export const PAGES = { keys: "keys", adv: "advanced", rt: "travel", live: "live", led: "light", device: "device", backup: "backup", fw: "firmware" };
export function parse(hash) {
  const p = hash.replace(/^#\/?/, "").split("/"), demo = p[0] === "demo"; if (demo) p.shift();
  const page = Object.keys(PAGES).find((k) => PAGES[k] === p[0]) || "keys";
  return { demo, page, layer: page === "keys" && p[0] === "keys" && p[1] === "fn" ? "fn" : "base" };
}
export const format = ({ demo, page, layer }) => `#/${demo ? "demo/" : ""}${PAGES[page]}${page === "keys" && layer === "fn" ? "/fn" : ""}`;
