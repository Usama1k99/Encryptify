// The locked picture. It's encrypted with the same code as the picture tool, and every
// keystroke really does try to decrypt it.
import { decryptImage, encryptImage } from "../engine/image.js";
import { drawPicture } from "./picture.js";
import { $ } from "./common.js";

const KEY = "marigold";
const canvas = $("#picture");
const ctx = canvas.getContext("2d");
const input = $("#picture-key");
const title = $("#title");
const note = $("#picture-note");
const calm = matchMedia("(prefers-reduced-motion: reduce)");

const original = drawPicture(canvas.width, canvas.height);
const locked = encryptImage(original, KEY, "full");
const lockedTitle = title.textContent;
const lockedNote = note.textContent;
const pixels = ctx.createImageData(canvas.width, canvas.height);
let frame = 0;

function paint(rgb, fraction = 1, order = null) {
    const count = Math.floor((rgb.length / 3) * fraction);
    for (let n = 0; n < count; n++) {
        const p = order ? order[n] : n;
        pixels.data[p * 4] = rgb[p * 3];
        pixels.data[p * 4 + 1] = rgb[p * 3 + 1];
        pixels.data[p * 4 + 2] = rgb[p * 3 + 2];
        pixels.data[p * 4 + 3] = 255;
    }
    ctx.putImageData(pixels, 0, 0);
}

// The right key puts the pixels back in a random order over half a second.
function reveal(rgb) {
    if (calm.matches) return paint(rgb);
    const order = Uint32Array.from({ length: rgb.length / 3 }, (_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
    }
    const start = performance.now();
    const step = (now) => {
        const t = Math.min(Math.max((now - start) / 550, 0), 1);
        paint(rgb, t, order);
        if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
}

function update() {
    cancelAnimationFrame(frame);
    const key = input.value.trim();
    const open = key.toLowerCase() === KEY;
    title.textContent = open ? "Open. Now encrypt something of your own." : lockedTitle;
    canvas.setAttribute("aria-label", open ? "Orange marigolds against a pale blue sky" : "Coloured static, a picture that is still encrypted");
    if (open) {
        note.textContent = "Every letter before the last still gave static. ";
        const again = Object.assign(document.createElement("button"), { type: "button", className: "link", textContent: "Lock it again" });
        again.addEventListener("click", () => { input.value = ""; update(); input.focus(); });
        note.append(again);
        reveal(decryptImage(locked, KEY, "full").rgb);
    } else {
        note.textContent = lockedNote;
        paint(key ? decryptImage(locked, key, "full").rgb : locked.rgb);
    }
}

input.addEventListener("input", update);
update();
