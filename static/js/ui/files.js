import { decryptFile, encryptFile, needsPrivateKey } from "../engine-client.js";
import { generateKeyPair } from "../engine/rsa.js";
import {
    $, $$, choose, chosen, copy, explain, fileDrop, formatSize, MissingField, need,
    onSubmit, save, saveBox, say, showSlip,
} from "./common.js";

const form = $("#file-form");
const tray = $("#file-tray");
const button = $("[type=submit]", form);
const key = $("#file-key");
const publicPem = $("#file-public");
const privatePem = $("#file-private");
const setResult = saveBox($("[data-slip=done]", tray));

// Set when an .emx is chosen: true if it was made with a public key.
let forKeyPair = false;

const drop = fileDrop($(".drop", form), async (file) => {
    showSlip(tray, "empty");
    say(form, "");
    forKeyPair = false;
    try {
        const answer = await needsPrivateKey(file);
        if (drop.file !== file) return; // another one was chosen meanwhile
        forKeyPair = answer;
        if (/\.emx$/i.test(file.name)) choose(form, "mode", "decrypt");
    } catch {
        if (drop.file !== file) return;
        // Not an encrypted file. Decrypting it will say so.
        if (!/\.emx$/i.test(file.name)) choose(form, "mode", "encrypt");
    }
    refresh();
});

function refresh() {
    const decrypting = chosen(form, "mode") === "decrypt";
    const withPair = decrypting ? forKeyPair : chosen(form, "with") === "public";
    $("#file-with").hidden = decrypting;
    $("#file-key-field").hidden = withPair;
    $("#file-public-field").hidden = decrypting || !withPair;
    $("#file-private-field").hidden = !decrypting || !withPair;
    for (const el of $$("[data-encrypt-only]", form)) el.hidden = decrypting;
    button.textContent = decrypting ? "Decrypt file" : "Encrypt file";
    $("[data-slip=empty]", tray).textContent = decrypting
        ? "Your original file will come out here."
        : "Your encrypted file will come out here.";
}

form.addEventListener("change", (e) => {
    if (e.target.type !== "radio") return;
    if (e.target.name === "mode") showSlip(tray, "empty");
    say(form, "");
    refresh();
});

let controller = null;
$("#file-cancel").addEventListener("click", () => controller?.abort());

onSubmit(form, async () => {
    const decrypting = chosen(form, "mode") === "decrypt";
    const file = need(drop.file, "Choose a file first.", $(".drop input", form));
    controller = new AbortController();

    const bar = $("progress", tray);
    const options = {
        signal: controller.signal,
        onProgress: (done) => { bar.value = done; },
    };
    if (decrypting && forKeyPair) {
        options.privatePem = need(privatePem.value.trim(), "Paste your private key.", privatePem);
    } else if (!decrypting && chosen(form, "with") === "public") {
        options.publicPem = need(publicPem.value.trim(), "Paste the other person’s public key.", publicPem);
    } else {
        options.key = need(key.value.trim(), decrypting ? "Enter the key this file was encrypted with." : "Enter a key.", key);
        if (!decrypting && new TextEncoder().encode(options.key).length < 4) {
            throw new MissingField("Use a key with at least 4 characters.", key);
        }
    }

    bar.value = 0;
    $("#file-working").textContent = `${decrypting ? "Decrypting" : "Encrypting"} ${file.name}`;
    showSlip(tray, "working");
    try {
        const { blob, checked } = await (decrypting ? decryptFile : encryptFile)(file, options);
        // Earlier versions put a timestamp in the name: photo.jpg_20250101_120000.emx
        const name = decrypting
            ? file.name.replace(/\.emx$/i, "").replace(/_\d{8}_\d{6}$/, "") || "decrypted"
            : `${file.name}.emx`;
        setResult(blob, name);
        $("#file-done-title").textContent = decrypting ? "Decrypted" : "Encrypted";
        $("#file-done-note").textContent = decrypting
            ? `${formatSize(blob.size)}. ${checked
                ? "The key was right and nothing in the file has changed."
                : "It was encrypted with an older version that can’t notice damage, so check that it opens."}`
            : options.publicPem
                ? `${formatSize(blob.size)}. Only the owner of the matching private key can open it. That excludes you.`
                : `${formatSize(blob.size)}. Keep the key somewhere safe. Without it, nobody can open this file.`;
        showSlip(tray, "done");
    } catch (err) {
        showSlip(tray, "empty");
        throw err;
    }
}, { busy: "", keyInput: () => (forKeyPair ? privatePem : key) });

// ---- Key pairs ----

const pairForm = $("#pair-form");
onSubmit(pairForm, async () => {
    const pair = await generateKeyPair(Number($("#pair-size").value));
    $("#pair-public").value = pair.publicPem;
    $("#pair-private").value = pair.privatePem;
    $("#pair-result").hidden = false;
}, { busy: "Making a key pair. This can take a few seconds." });

for (const half of ["public", "private"]) {
    const text = $(`#pair-${half}`);
    $(`#pair-${half}-save`).addEventListener("click", () => save(new Blob([text.value]), `encryptify-${half}.pem`));
    $(`#pair-${half}-copy`).addEventListener("click", (e) => copy(e.currentTarget, text.value));
}

refresh();
