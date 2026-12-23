// The browser engine must produce exactly what the Python reference produces.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import * as emx from "../static/js/engine/enigmatrix.js";
import { transformBlockFast } from "../static/js/engine/enigmatrix-fast.js";
import * as image from "../static/js/engine/image.js";
import * as rsa from "../static/js/engine/rsa.js";
import { sha512 } from "../static/js/engine/sha512.js";
import { decodePng, encodePng } from "../static/js/engine/png.js";
import { armor, decryptText, encryptText, unarmor } from "../static/js/engine/text.js";

const fx = JSON.parse(readFileSync(new URL("./fixtures.json", import.meta.url)));
const bytes = (b64) => new Uint8Array(Buffer.from(b64, "base64"));
const utf8 = (s) => new TextEncoder().encode(s);
const same = (a, b) => assert.ok(Buffer.from(a).equals(Buffer.from(b)));
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const sample = (size) => Uint8Array.from({ length: size }, (_, i) => (i * 31 + Math.floor(i / 256)) % 256);
const photo = { width: fx.photo.width, height: fx.photo.height, rgb: bytes(fx.photo.rgb) };
const bigPhoto = { width: 300, height: 200, rgb: sample(300 * 200 * 3) };

test("SHA-512 matches Node at every padding boundary", () => {
    for (const n of [0, 1, 63, 64, 111, 112, 127, 128, 129, 239, 240, 1000]) {
        same(sha512(sample(n)), createHash("sha512").update(sample(n)).digest());
    }
});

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

const pad = (data) => { const b = new Uint8Array(emx.BLOCK_SIZE); b.set(data); return b; };

test("Enigmatrix output matches Python byte for byte", () => {
    for (const { key, size, sha } of fx.emx) {
        const data = sample(size);
        const plan = emx.makePlan(utf8(key));
        const parts = [emx.packHeader(size % emx.BLOCK_SIZE)];
        for (let i = 0; i * emx.BLOCK_SIZE < size; i++) {
            const block = pad(data.subarray(i * emx.BLOCK_SIZE, (i + 1) * emx.BLOCK_SIZE));
            const out = emx.transformBlock(plan, i, block, false);
            same(emx.transformBlock(plan, i, out, true), block);
            parts.push(out);
        }
        assert.equal(sha256(Buffer.concat(parts)), sha);
    }
});

test("the Rust engine matches the JavaScript one", async () => {
    const block = sample(emx.BLOCK_SIZE);
    // Between them, these keys use every order of the steps.
    const orders = new Set();
    for (let i = 0; orders.size < 12; i++) {
        const plan = emx.makePlan(utf8(`ключ ${i}`));
        const order = `${plan.steps} ${plan.sign}`;
        if (orders.has(order)) continue;
        orders.add(order);
        const out = await transformBlockFast(plan, i * 1000, block, false);
        assert.ok(out, "the Rust engine didn't run");
        same(out, emx.transformBlock(plan, i * 1000, block, false));
        same(await transformBlockFast(plan, i * 1000, out, true), block);
    }
});

test("a wrong Enigmatrix key is noticed", () => {
    const out = emx.transformBlock(emx.makePlan(utf8("marigold")), 0, pad(sample(500)), false);
    const open = (key) => emx.paddingIntact(emx.transformBlock(emx.makePlan(utf8(key)), 0, out, true), 500);
    assert.equal(open("marigold"), true);
    assert.equal(open("marigolD"), false);
});

test("headers that aren't Enigmatrix are rejected", () => {
    const size = emx.BLOCK_SIZE + 9;
    assert.equal(emx.readHeader(emx.packHeader(5), size).blocks, 1);
    for (const [head, n] of [[emx.packHeader(5), size + 1], [utf8("%PDF-1.7 hello"), size], [new Uint8Array(3), 3]]) {
        assert.throws(() => emx.readHeader(head, n), { code: "NOT_EMX" });
    }
});

test("opens RSA files from Python, and new key pairs work", async () => {
    const header = bytes(fx.emxRsa.header);
    const { wrappedKey, lastBlockSize } = emx.readHeader(header, header.length + emx.BLOCK_SIZE);
    assert.equal(lastBlockSize, 100);
    assert.equal(new TextDecoder().decode(await rsa.unwrapKey(wrappedKey, fx.rsa.private)), "marigold");

    const pair = await rsa.generateKeyPair(2048);
    const wrapped = await rsa.wrapKey(utf8("hello"), pair.publicPem);
    same(await rsa.unwrapKey(wrapped, pair.privatePem), utf8("hello"));
    await assert.rejects(rsa.unwrapKey(wrapped, fx.rsa.private), { code: "WRONG_KEY" });
    await assert.rejects(rsa.wrapKey(utf8("x"), pair.privatePem), /private key/);
    await assert.rejects(rsa.unwrapKey(wrapped, pair.publicPem), /public key/);
    await assert.rejects(rsa.wrapKey(utf8("x"), "nope"), /BEGIN/);
});

test("the offline cache lists every file the site serves", async () => {
    const { existsSync, readdirSync } = await import("node:fs");
    const root = new URL("../", import.meta.url);
    const sw = readFileSync(new URL("sw.js", root), "utf8");
    const listed = [...sw.matchAll(/"(\/[^"]*)"/g)].map((m) => m[1]);
    const files = readdirSync(new URL("static/", root), { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile() && f.name !== "LICENSE")
        .map((f) => `/${(f.parentPath + "/" + f.name).split("/static/").pop()}`.replace(/^/, "/static"));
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
