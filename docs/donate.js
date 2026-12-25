// The "support" card at the foot of every page, and the button in the header that leads to it. Sends nothing anywhere by itself.
const TEXT = {
  vi: { open: "Ủng hộ", title: "Ủng hộ dự án", why: "Trang và firmware miễn phí. Nếu thấy hữu ích, bạn có thể mời tôi một ly cà phê. Cảm ơn bạn!", bank: "Chuyển khoản TPBank", scan: "Quét mã bằng ứng dụng ngân hàng", copy: "Chép", copied: "Đã chép", pay: "Mở PayPal" },
  en: { open: "Donate", title: "Support this project", why: "The page and the firmware are free. If they help you, you can buy me a coffee. Thank you!", bank: "TPBank transfer (Vietnam)", scan: "Scan with a Vietnamese banking app", copy: "Copy", copied: "Copied", pay: "Open PayPal" },
  zh: { open: "赞助", title: "支持本项目", why: "网页和固件均免费。如果对你有帮助，可以请我喝杯咖啡。谢谢！", bank: "TPBank 转账（越南）", scan: "使用越南银行应用扫码", copy: "复制", copied: "已复制", pay: "打开 PayPal" } };
const BANK = "0973886038", PAYPAL = "kida7kahp@gmail.com", root = document.documentElement;
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const open = el("button", { type: "button", id: "give" }), card = el("section", { id: "donate", tabIndex: -1 });
open.onclick = () => { card.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "end" }); card.focus({ preventScroll: true }); };
function draw() {
  const t = TEXT[root.lang] || TEXT.en; open.textContent = t.open; card.setAttribute("aria-label", t.title);
  const account = (value) => { const b = el("button", { type: "button", onclick: async () => { try { await navigator.clipboard.writeText(value); b.textContent = t.copied; setTimeout(() => { b.textContent = t.copy; }, 2000); } catch { getSelection().selectAllChildren(text); } } }, t.copy), text = el("b", {}, value); return el("div", { className: "acc" }, text, b); };
  card.replaceChildren(
    el("div", { className: "why" }, el("h2", {}, t.title), el("p", {}, t.why)),
    el("div", { className: "bank" }, el("img", { src: "img/donate-tpbank.svg", alt: `QR TPBank ${BANK}`, width: 148, height: 148 }), el("div", {}, el("h3", {}, t.bank), account(BANK), el("p", {}, t.scan))),
    el("div", {}, el("h3", {}, "PayPal"), account(PAYPAL), el("a", { href: "https://www.paypal.com/donate/?business=" + encodeURIComponent(PAYPAL) + "&currency_code=USD", target: "_blank", rel: "noopener noreferrer" }, t.pay)));
}
document.getElementById("lang").before(open); (document.getElementById("savebar") ?? document.querySelector("script[type=module]")).before(card);
draw(); new MutationObserver(draw).observe(root, { attributeFilter: ["lang"] });
