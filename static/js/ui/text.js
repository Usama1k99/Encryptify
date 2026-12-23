// Text is quick enough to encrypt on every keystroke, so there's no button to press.
import { armor, CIPHERS, decryptText, encryptText } from "../engine/text.js";
import { $, chosen, copy, explain, formatNumber, save, say } from "./common.js";

const form = $("#text-form");
const [input, output, key, cipher, wrap] = ["#text-in", "#text-out", "#text-key", "#text-cipher", "#text-wrap"].map((id) => $(id));
const NEEDS_WRAP = new Set(["vigenere", "vigenere_plus", "xor"]);
const ABOUT = {
    vigenere_plus: "Shuffles the letters, then shifts each one by the key.",
    vigenere: "Shifts each letter along by the key.",
    xor: "Flips the bits of each letter using the key.",
    scramble: "Only changes the order of the letters. They all stay readable.",
    binary: "Writes each letter as 0s and 1s. This hides nothing and has no key.",
};

// Kept separately because a text box rewrites some of the characters ciphers produce.
let result = "";

const count = (text) => {
    const n = [...text].length;
    return `${formatNumber(n)} ${n === 1 ? "character" : "characters"}`;
};

function update() {
    const decrypting = chosen(form, "mode") === "decrypt";
    const keyless = Boolean(CIPHERS[cipher.value].keyless);
    $("#text-key-field").hidden = keyless;
    $("#text-about").textContent = ABOUT[cipher.value];
    $("#text-wrap-field").hidden = decrypting || !NEEDS_WRAP.has(cipher.value);
    $("#text-in-label").textContent = decrypting ? "Encrypted text" : "Your text";
    $("#text-out-label").textContent = decrypting ? "Decrypted text" : "Encrypted text";
    $("#text-in-count").textContent = count(input.value);

    result = "";
    let hint = "";
    say(form, "");
    if (!input.value.trim()) hint = decrypting ? "Paste some encrypted text to read it here." : "Start typing and the encrypted version appears here.";
    else if (!keyless && !key.value.trim()) hint = "Now enter a key.";
    else {
        try {
            const args = [input.value, key.value.trim(), cipher.value];
            if (decrypting) result = decryptText(...args);
            else {
                result = encryptText(...args);
                if (wrap.checked && NEEDS_WRAP.has(cipher.value)) result = armor(result);
            }
        } catch (err) {
            explain(form, err);
        }
    }
    output.value = result;
    output.placeholder = hint;
    $("#text-out-count").textContent = result ? count(result) : "";
    $("#text-actions").hidden = !result;
    $("#text-swap").textContent = decrypting ? "Encrypt this" : "Decrypt this";
}

let queued = 0;
form.addEventListener("input", () => {
    // Long texts take a moment, so wait for a pause in typing.
    clearTimeout(queued);
    queued = setTimeout(update, input.value.length > 20_000 ? 250 : 0);
});
form.addEventListener("submit", (e) => e.preventDefault());

// Only a complete, prefixed message can be ours, so switching over is safe.
input.addEventListener("paste", () => setTimeout(() => {
    if (/^\s*enc:/.test(input.value)) {
        $("input[name=mode][value=decrypt]", form).checked = true;
        update();
    }
}));

$("#text-copy").addEventListener("click", (e) => copy(e.currentTarget, result));
$("#text-save").addEventListener("click", () => {
    save(new Blob([result], { type: "text/plain;charset=utf-8" }), chosen(form, "mode") === "decrypt" ? "decrypted.txt" : "encrypted.txt");
});
$("#text-swap").addEventListener("click", () => {
    const next = chosen(form, "mode") === "decrypt" ? "encrypt" : "decrypt";
    input.value = result;
    $(`input[name=mode][value=${next}]`, form).checked = true;
    update();
});

update();
