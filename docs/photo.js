// Where each key is on the photo (img/mini60he-max.webp), in pixels of the picture.
export const W = 1326, H = 451;
export const place = (k) => [46.7 + k.x * 84.3, 14.7 + k.y * 84.4, k.w * 84.3, 84.4];
export function put(n, k) { const [x, y, w, h] = place(k); Object.assign(n.style, { left: x / W * 100 + "%", top: y / H * 100 + "%", width: w / W * 100 + "%", height: h / H * 100 + "%" }); return n; }
