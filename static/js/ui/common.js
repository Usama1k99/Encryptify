// Behaviour shared by the tool pages.
import { UserError } from "../engine/errors.js";
import { randomKey } from "../engine-client.js";

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});

// A file that misses the drop area shouldn't make the browser navigate away to it.
for (const type of ["dragover", "drop"]) window.addEventListener(type, (e) => e.preventDefault());

export function formatSize(bytes) {
    if (bytes < 1000) return `${bytes} bytes`;
    const units = ["KB", "MB", "GB"];
    let n = bytes;
    let unit = -1;
    do { n /= 1000; unit++; } while (n >= 999.5 && unit < units.length - 1);
    return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[unit]}`;
}

export const formatNumber = (n) => n.toLocaleString("en");

// ---- Copy, show and load buttons ----

export function flash(button, text) {
    button.dataset.text ??= button.textContent;
    button.textContent = text;
    clearTimeout(button.timer);
    button.timer = setTimeout(() => { button.textContent = button.dataset.text; }, 1800);
}

export async function copy(button, text) {
    try {
        await navigator.clipboard.writeText(text);
        flash(button, "Copied");
    } catch {
        flash(button, "Copying was blocked");
    }
}

function setKeyVisible(field, visible) {
    $("input", field).type = visible ? "text" : "password";
    const toggle = $("[data-show]", field);
    toggle.textContent = visible ? "Hide" : "Show";
    toggle.setAttribute("aria-label", visible ? "Hide key" : "Show key");
}

for (const field of $$(".key-field")) {
    const input = $("input", field);
    $("[data-show]", field).addEventListener("click", () => setKeyVisible(field, input.type === "password"));
    $("[data-suggest]", field)?.addEventListener("click", () => {
        input.value = randomKey();
        setKeyVisible(field, true); // it has to be written down somewhere
        input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    $("[data-copy-key]", field)?.addEventListener("click", (e) => {
        if (input.value) copy(e.currentTarget, input.value.trim());
        else input.focus();
    });
}

function fillFromFile(target, file) {
    file.text().then((text) => {
        target.value = text;
        target.dispatchEvent(new Event("input", { bubbles: true }));
    });
}

// <button data-load="textarea-id">: read a text file into a text box
for (const button of $$("[data-load]")) {
    const target = document.getElementById(button.dataset.load);
    const picker = Object.assign(document.createElement("input"), { type: "file" });
    picker.addEventListener("change", () => {
        if (picker.files[0]) fillFromFile(target, picker.files[0]);
        picker.value = "";
    });
    button.addEventListener("click", () => picker.click());
    target.addEventListener("drop", (e) => {
        if (e.dataTransfer.files[0]) { e.preventDefault(); fillFromFile(target, e.dataTransfer.files[0]); }
    });
}

// ---- Choosing a file ----

const KEEP_IN_MEMORY = 32 * 1024 * 1024;

// Returns { file } and calls onChange whenever another one is chosen.
export function fileDrop(drop, onChange) {
    const input = $("input", drop);
    const [title, detail] = [$("strong", drop), $("span", drop)];
    const state = { file: null, set };

    async function set(file) {
        drop.classList.remove("over", "invalid");
        input.removeAttribute("aria-invalid");
        state.file = file;
        drop.classList.add("filled");
        title.textContent = file.name;
        detail.textContent = `${formatSize(file.size)}. Choose a different one`;
        const old = $("img", drop);
        if (old) { URL.revokeObjectURL(old.src); old.remove(); }
        if (file.type.startsWith("image/")) {
            const img = Object.assign(document.createElement("img"), { src: URL.createObjectURL(file), alt: "" });
            img.onerror = () => img.remove();
            drop.prepend(img);
        }
        await onChange?.(file);

        // Android can withdraw access to a picked file after a while, so keep a copy of small ones.
        // The original is usable meanwhile, so nobody has to wait for this.
        if (file.size > KEEP_IN_MEMORY) return;
        try {
            const kept = new File([await file.arrayBuffer()], file.name, { type: file.type });
            if (state.file === file) state.file = kept;
        } catch { /* reading it later reports the problem */ }
    }

    input.addEventListener("change", () => {
        if (input.files[0]) set(input.files[0]);
        input.value = ""; // so the same file can be chosen again
    });
    drop.addEventListener("dragover", () => drop.classList.add("over"));
    drop.addEventListener("dragleave", () => drop.classList.remove("over"));
    drop.addEventListener("drop", (e) => {
        e.preventDefault();
        if (e.dataTransfer.files[0]) set(e.dataTransfer.files[0]);
    });
    return state;
}

// ---- Status and errors ----

export function say(form, message, { bad = false, field = null } = {}) {
    const status = $(".status", form);
    status.textContent = message;
    status.classList.toggle("bad", bad);
    for (const el of $$("[aria-invalid]", form)) el.removeAttribute("aria-invalid");
    for (const el of $$(".invalid", form)) el.classList.remove("invalid");
    if (!field) return;
    field.setAttribute("aria-invalid", "true");
    field.closest(".drop")?.classList.add("invalid");
    field.focus();
}

// Thrown by a form when something needed is missing; points at the field to fix.
export class MissingField extends UserError {
    constructor(message, field) {
        super(message, "MISSING");
        this.field = field;
    }
}

export const need = (value, message, field) => {
    if (!value) throw new MissingField(message, field);
    return value;
};

const KEY_CODES = new Set(["WRONG_KEY", "NO_KEY"]);

export function explain(form, err, keyInput) {
    if (err.name === "AbortError") return say(form, "Cancelled.");
    if (err instanceof UserError) {
        return say(form, err.message, { bad: true, field: err.field || (KEY_CODES.has(err.code) ? keyInput : null) });
    }
    if (err.name === "NotReadableError" || err.name === "NotFoundError") {
        return say(form, "The browser can no longer read that file. Choose it again.", { bad: true });
    }
    console.error(err);
    say(form, "Something went wrong and nothing was saved. If the file is very large, close other tabs and try again.", { bad: true });
}

// Runs `work` when the form is submitted, once at a time.
export function onSubmit(form, work, { busy = "Working…", keyInput = null } = {}) {
    const button = $("[type=submit]", form);
    form.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (button.getAttribute("aria-disabled") === "true") return;
        button.setAttribute("aria-disabled", "true");
        try {
            say(form, busy);
            await work();
            say(form, "");
        } catch (err) {
            explain(form, err, typeof keyInput === "function" ? keyInput() : keyInput);
        } finally {
            button.removeAttribute("aria-disabled");
        }
    });
}

export const chosen = (form, name) => $(`input[name="${name}"]:checked`, form).value;

export function choose(form, name, value) {
    const input = $(`input[name="${name}"][value="${value}"]`, form);
    if (input.checked) return;
    input.checked = true;
    input.dispatchEvent(new Event("change", { bubbles: true }));
}

// ---- Results ----

// Shows one of the slips inside a tray and hides the rest.
export function showSlip(tray, name) {
    for (const slip of $$("[data-slip]", tray)) slip.hidden = slip.dataset.slip !== name;
    if (name !== "empty" && matchMedia("(max-width: 56rem)").matches) {
        tray.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }
}

export function save(blob, name) {
    const url = URL.createObjectURL(blob);
    const link = Object.assign(document.createElement("a"), { href: url, download: name });
    document.body.append(link);
    link.click();
    link.remove();
    // Mobile download managers can take a while to pick the file up.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// A result with an editable file name and a save button.
export function saveBox(root) {
    const name = $("input[name=filename]", root);
    let current = null;
    $("[data-save]", root).addEventListener("click", (e) => {
        save(current.blob, name.value.trim() || current.name);
        flash(e.currentTarget, "Saved");
    });
    return (blob, filename) => {
        current = { blob, name: filename };
        name.value = filename;
    };
}

export const baseName = (name) => name.replace(/\.[^.]+$/, "") || name;
