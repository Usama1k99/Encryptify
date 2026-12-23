import * as engine from "../engine-client.js";
import { stegCapacity } from "../engine/image.js";
import { UserError } from "../engine/errors.js";
import {
    $, $$, baseName, choose, chosen, copy, explain, fileDrop, formatNumber, formatSize, need,
    onSubmit, save, saveBox, say, showSlip,
} from "./common.js";

// ---- Which of the three tools is showing, kept in the address so it can be linked to ----

const tools = $$("[data-tool]");
function route() {
    const current = tools.find((t) => `#${t.id}` === location.hash) || tools[0];
    for (const tool of tools) tool.hidden = tool !== current;
    for (const link of $$(".tabs a")) {
        if (link.hash === `#${current.id}`) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
    }
    document.title = `${$("h1", current).textContent} | Encryptify`;
}
window.addEventListener("hashchange", () => { route(); scrollTo(0, 0); });
route();

const showImage = (img, blob) => {
    if (img.src) URL.revokeObjectURL(img.src);
    img.src = URL.createObjectURL(blob);
    return img.src;
};

function showMessage(tray, message) {
    $("textarea", tray).value = message;
    showSlip(tray, "message");
}

for (const slip of $$("[data-slip=message]")) {
    const text = $("textarea", slip);
    $("[data-copy]", slip).addEventListener("click", (e) => copy(e.currentTarget, text.value));
    $("[data-save-text]", slip).addEventListener("click", () => save(new Blob([text.value], { type: "text/plain;charset=utf-8" }), "message.txt"));
}

// ---- Hide a message in a photo ----

{
    const form = $("#steg-form");
    const tray = $("#steg-tray");
    const [message, key, cipher, locked] = ["#steg-message", "#steg-key", "#steg-cipher", "#steg-locked"].map((id) => $(id));
    const setResult = saveBox($("[data-slip=done]", tray));
    const compare = $("#steg-compare");
    const result = $("#steg-result");
    let pixels = null; // decoded once per photo, for the capacity count and for hiding
    let urls = null;

    const drop = fileDrop($(".drop", form), async (file) => {
        showSlip(tray, "empty");
        say(form, "");
        pixels = null;
        try {
            const loaded = await engine.loadImage(file);
            if (drop.file === file) pixels = loaded;
        } catch (err) {
            explain(form, err);
        }
        count();
    });

    function count() {
        const text = message.value;
        // Characters beyond Latin-1 are stored as several bytes, which makes every accent count too.
        const used = /[^\u0000-\u00ff]/.test(text) ? new TextEncoder().encode(text).length : text.length;
        $("#steg-count").textContent = pixels
            ? `${formatNumber(used)} of ${formatNumber(stegCapacity(pixels, { cipher: cipher.value, withKey: locked.checked }))} characters`
            : "";
    }

    function refresh() {
        const reading = chosen(form, "steg-mode") === "read";
        for (const el of $$("[data-hide-only]", form)) el.hidden = reading;
        $("#steg-key-field").hidden = !reading && !locked.checked;
        $("#steg-key-label").textContent = reading ? "Key, if it needs one" : "Key";
        $("[data-suggest]", form).hidden = reading;
        $("[type=submit]", form).textContent = reading ? "Read message" : "Hide message";
        $("[data-slip=empty]", tray).textContent = reading ? "The message will come out here." : "Your photo will come out here with the message inside.";
        count();
    }

    form.addEventListener("input", (e) => {
        if (e.target.name === "steg-mode") { showSlip(tray, "empty"); say(form, ""); }
        refresh();
    });

    onSubmit(form, async () => {
        const reading = chosen(form, "steg-mode") === "read";
        const file = need(drop.file, reading ? "Choose the image that has a message in it." : "Choose a photo first.", $(".drop input", form));
        if (reading) {
            const source = await engine.loadImage(file, { needsExactPixels: true });
            showMessage(tray, await engine.readMessage(source, key.value.trim()));
            return;
        }
        need(message.value.trim(), "Write the message you want to hide.", message);
        if (locked.checked) need(key.value.trim(), "Enter a key, or turn off “Lock it with a key”.", key);
        pixels ??= await engine.loadImage(file);
        const blob = await engine.hideMessage(pixels, message.value, locked.checked ? key.value.trim() : null, cipher.value);
        if (urls) URL.revokeObjectURL(urls.before);
        urls = { before: URL.createObjectURL(file), after: showImage(result, blob) };
        compare.textContent = "Show the original";
        $("#steg-done-title").textContent = "Your message is in this photo";
        setResult(blob, `${baseName(file.name)}-hidden.png`);
        showSlip(tray, "done");
    }, { keyInput: key });

    compare.addEventListener("click", () => {
        const showingResult = result.src === urls.after;
        result.src = showingResult ? urls.before : urls.after;
        compare.textContent = showingResult ? "Show the one with the message" : "Show the original";
        $("#steg-done-title").textContent = showingResult ? "This is the original" : "Your message is in this photo";
    });

    refresh();
}

// ---- Turn text into an image ----

{
    const form = $("#picit-form");
    const tray = $("#picit-tray");
    const [message, key, cipher] = ["#picit-message", "#picit-key", "#picit-cipher"].map((id) => $(id));
    const setResult = saveBox($("[data-slip=done]", tray));
    const drop = fileDrop($(".drop", form), () => { showSlip(tray, "empty"); say(form, ""); });

    function refresh() {
        const reading = chosen(form, "picit-mode") === "read";
        for (const el of $$("[data-make-only]", form)) el.hidden = reading;
        for (const el of $$("[data-read-only]", form)) el.hidden = !reading;
        $("[data-suggest]", form).hidden = reading;
        $("[type=submit]", form).textContent = reading ? "Read text" : "Make image";
        $("[data-slip=empty]", tray).textContent = reading ? "The text will come out here." : "Your image will come out here.";
    }
    form.addEventListener("change", (e) => {
        if (e.target.name !== "picit-mode") return;
        showSlip(tray, "empty");
        say(form, "");
        refresh();
    });

    onSubmit(form, async () => {
        if (chosen(form, "picit-mode") === "read") {
            const file = need(drop.file, "Choose the image you want to read.", $(".drop input", form));
            need(key.value.trim(), "Enter the key this image was made with.", key);
            const source = await engine.loadImage(file, { needsExactPixels: true });
            showMessage(tray, await engine.imageToText(source, key.value.trim()));
            return;
        }
        need(message.value.trim(), "Write some text first.", message);
        need(key.value.trim(), "Enter a key.", key);
        const blob = await engine.textToImage(message.value, key.value.trim(), cipher.value);
        const img = $("#picit-result");
        showImage(img, blob);
        await img.decode();
        $("#picit-size").textContent = `${img.naturalWidth} by ${img.naturalHeight} pixels, ${formatSize(blob.size)}. Shown larger than it is.`;
        setResult(blob, "text-image.png");
        showSlip(tray, "done");
    }, { keyInput: key });

    refresh();
}

// ---- Encrypt a picture ----

{
    const form = $("#picture-form");
    const tray = $("#picture-tray");
    const [key, method] = ["#picture-key", "#picture-method"].map((id) => $(id));
    const setResult = saveBox($("[data-slip=done]", tray));
    const drop = fileDrop($(".drop", form), () => { showSlip(tray, "empty"); say(form, ""); });
    let last = null;

    const ABOUT = {
        full: "Shuffles every colour value, then changes them all using the key. The result is pure static.",
        scramble: "Shuffles the colour values without changing them.",
        xor: "Changes the colours but leaves everything in place, so outlines can still be made out.",
        legacy: "The method the first version of this site used. Choose it to open pictures made back then.",
    };

    function refresh() {
        const decrypting = chosen(form, "picture-mode") === "decrypt";
        $("[data-suggest]", form).hidden = decrypting;
        $("[type=submit]", form).textContent = decrypting ? "Decrypt picture" : "Encrypt picture";
        $("[data-slip=empty]", tray).textContent = decrypting ? "Your original picture will come out here." : "Your encrypted picture will come out here.";
        $("#picture-about").textContent = ABOUT[method.value];
    }
    form.addEventListener("change", (e) => {
        if (e.target.name === "picture-mode") { showSlip(tray, "empty"); say(form, ""); }
        refresh();
    });

    onSubmit(form, async () => {
        const decrypting = chosen(form, "picture-mode") === "decrypt";
        const file = need(drop.file, "Choose a picture first.", $(".drop input", form));
        need(key.value.trim(), decrypting ? "Enter the key this picture was encrypted with." : "Enter a key.", key);
        const source = await engine.loadImage(file, { needsExactPixels: decrypting });
        const blob = await (decrypting ? engine.decryptImage : engine.encryptImage)(source, key.value.trim(), method.value);
        const base = baseName(file.name).replace(/-encrypted$/, "");
        last = { blob, name: `${base}-${decrypting ? "decrypted" : "encrypted"}.png` };
        showImage($("#picture-result"), blob);
        setResult(blob, last.name);
        $("#picture-done-title").textContent = decrypting ? "Decrypted" : "Encrypted";
        $("#picture-done-note").textContent = decrypting
            ? "If this still looks like static, the key or the method is different from the one used to encrypt it."
            : "Send it as a file. Chat apps that shrink pictures will make it impossible to decrypt.";
        $("#picture-again").hidden = decrypting;
        showSlip(tray, "done");
    }, { keyInput: key });

    $("#picture-again").addEventListener("click", () => {
        choose(form, "picture-mode", "decrypt");
        drop.set(new File([last.blob], last.name, { type: "image/png" }));
    });

    refresh();
}
