// The browser engine must produce exactly what the Python reference produces.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Engine, MAX_HEADER } from "../static/js/engine/enigmatrix.js";
import * as image from "../static/js/engine/image.js";
import { cleanPem, generateKeyPair } from "../static/js/engine/rsa.js";
import { decodePng, encodePng } from "../static/js/engine/png.js";
import { armor, decryptText, encryptText, unarmor } from "../static/js/engine/text.js";

const fx = JSON.parse(readFileSync(new URL("./fixtures.json", import.meta.url)));
const desktop = JSON.parse(readFileSync(new URL("./engine-files.json", import.meta.url)));
const bytes = (b64) => new Uint8Array(Buffer.from(b64, "base64"));
const same = (a, b) => assert.ok(Buffer.from(a).equals(Buffer.from(b)));
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const sample = (size) => Uint8Array.from({ length: size }, (_, i) => (i * 31 + Math.floor(i / 256)) % 256);
const photo = { width: fx.photo.width, height: fx.photo.height, rgb: bytes(fx.photo.rgb) };
const bigPhoto = { width: 300, height: 200, rgb: sample(300 * 200 * 3) };

test("text ciphers match Python", () => {
    for (const { key, cipher, text, out } of fx.text) {
        assert.equal(encryptText(text, key, cipher), out, `${cipher} / ${key}`);
        // Vigenere has no slot for code 0, so only that case can't round-trip; TEXT avoids it.
        assert.equal(decryptText(out, key, cipher), text, `${cipher} / ${key}`);
    }
});

test("any language survives every text cipher, wrapped or not", () => {
    const text = "یہ راز ہے 🌼 “quoted” naïve";
    for (const cipher of ["vigenere", "vigenere_plus", "scramble", "xor", "binary"]) {
        const raw = encryptText(text, "marigold", cipher);
        assert.equal(decryptText(raw, "marigold", cipher), text, cipher);
        assert.equal(decryptText(` ${armor(raw)}\n`, "marigold", cipher), text, cipher);
    }
    assert.throws(() => unarmor("enc:abc$"), /missing or changed/);
    assert.throws(() => decryptText("0101010", "", "binary"), /1 short/);
    assert.throws(() => encryptText("x", "  ", "xor"), /Enter a key/);
});

test("image encryption matches Python and reverses", () => {
    for (const { key, mode, rgb } of fx.image) {
        const out = image.encryptImage(photo, key, mode);
        same(out.rgb, bytes(rgb));
        same(image.decryptImage(out, key, mode).rgb, photo.rgb);
    }
});

test("PNG reader and writer are lossless", async () => {
    same((await decodePng(bytes(fx.photo.png))).rgb, photo.rgb);
    for (const { name, png, rgb } of fx.png) {
        assert.ok(Buffer.from((await decodePng(bytes(png))).rgb).equals(Buffer.from(bytes(rgb))), name);
    }
    for (const noise of [true, false]) {
        const blob = await encodePng(bigPhoto, { noise });
        same((await decodePng(new Uint8Array(await blob.arrayBuffer()))).rgb, bigPhoto.rgb);
    }
    await assert.rejects(decodePng(bytes(fx.photo.png).slice(0, 200)), /damaged/);
});

test("reads messages hidden by Python", async () => {
    for (const { cipher, key, message, png } of fx.steg) {
        const img = await decodePng(bytes(png));
        assert.equal(image.readMessage(img, key), message);
        if (key && cipher !== "binary") { // binary never uses its key
            assert.throws(() => image.readMessage(img, "wrong key"), { code: "WRONG_KEY" });
            assert.throws(() => image.readMessage(img, ""), { code: "NO_KEY" });
        }
    }
});

test("hides and reads messages in both directions, up to the stated capacity", () => {
    for (const cipher of ["vigenere", "vigenere_plus", "scramble", "xor"]) {
        for (const key of ["marigold", null]) {
            for (const direction of [0, 1]) {
                const room = image.stegCapacity(bigPhoto, { cipher, withKey: Boolean(key) });
                for (const message of ["  راز 🌼  ", "x".repeat(room)]) {
                    const out = image.hideMessage(bigPhoto, message, key, cipher, direction);
                    assert.equal(image.readMessage(out, key), message);
                    assert.ok(out.rgb.every((v, i) => Math.abs(v - bigPhoto.rgb[i]) <= 1));
                }
                if (key) {
                    assert.throws(() => image.hideMessage(bigPhoto, "x".repeat(room + 1), key, cipher, direction), { code: "TOO_LONG" });
                }
            }
        }
    }
    assert.throws(() => image.readMessage(bigPhoto, "marigold"), { code: "NOTHING_HIDDEN" });
});

test("reads text images made by Python, even rotated", async () => {
    for (const { key, message, png, turned } of fx.picit) {
        assert.equal(image.imageToText(await decodePng(bytes(png)), key), message);
        assert.equal(image.imageToText(await decodePng(bytes(turned)), key), message);
    }
});

test("text images round-trip", () => {
    for (const cipher of ["vigenere", "vigenere_plus", "scramble", "xor"]) {
        for (const direction of [0, 1]) {
            for (const message of ["a", "راز 🌼", "long ".repeat(3000)]) {
                const out = image.textToImage(message, "marigold", cipher, direction);
                assert.equal(image.imageToText(out, "marigold"), message);
                assert.throws(() => image.imageToText(out, "wrong"), { code: "WRONG_KEY" });
            }
        }
    }
});

// ---- Files ----

const MIB = 1024 * 1024;
const concat = (...parts) => new Uint8Array(Buffer.concat(parts));
const newSeed = () => crypto.getRandomValues(new Uint8Array(1024));

// What the workers do, with `perRun` blocks at a time and a new engine for each of `workers`.
async function encrypt(data, options, { perRun = 4, workers = 1 } = {}) {
    const engines = [];
    let header;
    options = { seed: newSeed(), ...options, size: data.length };
    for (let i = 0; i < workers; i++) {
        engines.push(await Engine.load());
        const made = engines[i].encrypt(options);
        if (header) same(made, header);
        header = made;
    }
    const parts = [header];
    for (let first = 0, i = 0; first < engines[0].blocks; first += perRun, i++) {
        const engine = engines[i % workers];
        const count = Math.min(perRun, engine.blocks - first);
        parts.push(engine.process(first, count, data.subarray(first * engine.blockSize, (first + count) * engine.blockSize)));
    }
    return concat(...parts);
}

async function decrypt(file, options, perRun = 4) {
    const engine = await Engine.load();
    const checked = engine.decrypt({ ...options, start: file.subarray(0, MAX_HEADER), size: file.length });
    if (engine.lastBlockTells) engine.checkLastBlock(file.subarray(engine.offset(engine.blocks - 1)));
    const parts = [];
    for (let first = 0; first < engine.blocks; first += perRun) {
        const count = Math.min(perRun, engine.blocks - first);
        parts.push(engine.process(first, count, file.subarray(engine.offset(first), engine.offset(first + count))));
    }
    return { data: concat(...parts), checked };
}

const needsPrivateKey = async (file) => (await Engine.load()).needsPrivateKey(file.subarray(0, MAX_HEADER), file.length);

test("files of any size round-trip, however the work is split", async () => {
    for (const size of [1, MIB - 1, MIB, MIB + 1, 5 * MIB + 77]) {
        const data = sample(size);
        const file = await encrypt(data, { key: "چابی" }, { perRun: 2, workers: 3 });
        assert.equal(file.length, size + 96 + 16 * Math.ceil(size / MIB));
        for (const perRun of [1, 4]) {
            const out = await decrypt(file, { key: "چابی" }, perRun);
            same(out.data, data);
            assert.equal(out.checked, true);
        }
    }
});

test("opens files from the desktop engine", async () => {
    const { key, text, private: privatePem, files } = desktop;
    const read = async (name, options) => new TextDecoder().decode((await decrypt(bytes(files[name]), options)).data);
    assert.equal(await read("key", { key }), text);
    assert.equal(await read("rsa", { privatePem }), text);
    assert.equal(await read("empty", { key }), "");
    assert.equal(await needsPrivateKey(bytes(files.key)), false);
    assert.equal(await needsPrivateKey(bytes(files.rsa)), true);
});

test("the desktop engine's version is the one the site is built with", () => {
    const cargo = readFileSync(new URL("../wasm/Cargo.toml", import.meta.url), "utf8");
    assert.ok(cargo.includes(`tag = "v${desktop.version}"`), "run tests/make_engine_files.py");
});

test("a wrong key and any damage are noticed", async () => {
    const good = await encrypt(sample(2 * MIB + 5), { key: "marigold" });
    await assert.rejects(decrypt(good, { key: "marigolD" }), { code: "WRONG_KEY" });
    await assert.rejects(decrypt(good, { key: "" }), { code: "WRONG_KEY" });
    for (const at of [8, 20, 40, 95, 96, 96 + MIB + 15, good.length - 1]) {
        const bad = good.slice();
        bad[at] ^= 1;
        await assert.rejects(decrypt(bad, { key: "marigold" }), { code: "DAMAGED" }, `byte ${at}`);
    }
    for (const bad of [good.subarray(0, -1), good.subarray(0, 50), concat(good, new Uint8Array(1))]) {
        await assert.rejects(decrypt(bad, { key: "marigold" }), { code: "DAMAGED" }, `${bad.length} bytes`);
    }
});

test("no two files share anything, and a seed that runs out is an error", async () => {
    const [a, b] = [await encrypt(sample(100), { key: "marigold" }), await encrypt(sample(100), { key: "marigold" })];
    assert.notDeepEqual(a.subarray(16, 48), b.subarray(16, 48)); // nonce and salt
    assert.notDeepEqual(a.subarray(96), b.subarray(96));
    await assert.rejects(encrypt(sample(100), { key: "marigold", seed: new Uint8Array(20) }), /Engine: io/);
});

test("anything else isn't taken for an encrypted file", async () => {
    for (const other of ["%PDF-1.7 hello", "", "\x02", "\x00\x00\x00\x18ftypmp42"]) {
        await assert.rejects(needsPrivateKey(new TextEncoder().encode(other)), { code: "NOT_EMX" });
    }
    const later = await encrypt(sample(5), { key: "marigold" });
    later[0] = 3;
    await assert.rejects(needsPrivateKey(later), { code: "TOO_NEW" });
});

test("files from before version 4 open", async () => {
    for (const { key, size, sha } of fx.emx) {
        const data = sample(size);
        const file = await encrypt(data, { key, format: 1 });
        assert.equal(sha256(file), sha, "differs from the Python version");
        const out = await decrypt(file, { key });
        same(out.data, data);
        assert.equal(out.checked, false);
        // Only padding can tell, and a full last block has none.
        if (size % MIB) await assert.rejects(decrypt(file, { key: "not it" }), { code: "WRONG_KEY" });
    }
    // The same for RSA. The fixture leaves the block out, which only depends on the key.
    const body = (await encrypt(new Uint8Array(100).fill(5), { key: "marigold", format: 1 })).subarray(9);
    assert.equal(sha256(body), fx.emxRsa.bodySha);
    const file = concat(bytes(fx.emxRsa.header), body);
    assert.equal(await needsPrivateKey(file), true);
    same((await decrypt(file, { privatePem: cleanPem(fx.rsa.private, "PRIVATE") })).data, new Uint8Array(100).fill(5));
});

test("key pairs made here work, and always", async () => {
    const pair = await generateKeyPair(2048);
    const file = await encrypt(sample(100), { publicPem: cleanPem(pair.publicPem, "PUBLIC") }, { workers: 2 });
    // Unlocking takes an unpredictable amount of random numbers, so once wouldn't tell.
    for (let i = 0; i < 40; i++) same((await decrypt(file, { privatePem: pair.privatePem })).data, sample(100));
    await assert.rejects(decrypt(file, { privatePem: desktop.private }), { code: "WRONG_KEY" });
    await assert.rejects(decrypt(file, { key: "marigold" }), { code: "NO_KEY" });
});

test("pasted RSA keys are cleaned up, or refused with a reason", async () => {
    const messy = `Here you go:\r\n${desktop.public.replace(/\n/g, "\r\n  ")}\r\nBye`;
    await encrypt(sample(5), { publicPem: cleanPem(messy, "PUBLIC") });
    assert.throws(() => cleanPem(desktop.private, "PUBLIC"), /private key/);
    assert.throws(() => cleanPem(desktop.public, "PRIVATE"), /public key/);
    assert.throws(() => cleanPem("nope", "PUBLIC"), /BEGIN/);
    assert.throws(() => cleanPem(desktop.public.replace("M", "*"), "PUBLIC"), /damaged/);
    const wrong = `-----BEGIN PUBLIC KEY-----\n${btoa("not a key")}\n-----END PUBLIC KEY-----`;
    await assert.rejects(encrypt(sample(5), { publicPem: cleanPem(wrong, "PUBLIC") }), { code: "BAD_PEM" });
});

test("the offline cache lists every file the site serves", async () => {
    const { existsSync, readdirSync } = await import("node:fs");
    const root = new URL("../", import.meta.url);
    const sw = readFileSync(new URL("sw.js", root), "utf8");
    const listed = [...sw.matchAll(/"(\/[^"]*)"/g)].map((m) => m[1]);
    const files = readdirSync(new URL("static/", root), { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile() && f.name !== "LICENSE")
        .map((f) => `/static/${`${f.parentPath}/${f.name}`.replaceAll("\\", "/").split("/static/").pop()}`);
    for (const file of files) assert.ok(listed.includes(file), `${file} is missing from sw.js`);
    for (const path of listed) {
        const file = path === "/" ? "index.html" : path.startsWith("/static/") ? path.slice(1) : `${path.slice(1)}.html`;
        assert.ok(existsSync(new URL(file, root)), `${path} is in sw.js but doesn't exist`);
    }
});

test("every page shows the Enigmatrix version it's built with", () => {
    const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    const [, version] = read("wasm/Cargo.toml").match(/tag = "v([\d.]+)"/);
    for (const page of ["index", "enigmatrix", "image", "text", "how-it-works"]) {
        assert.ok(read(`${page}.html`).includes(`/v${version}" rel="noopener">Enigmatrix ${version}</a>`), page);
    }
});
