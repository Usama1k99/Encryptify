// RSA-OAEP through WebCrypto, compatible with keys and files made by PyCryptodome.
import { UserError } from "./errors.js";

// PyCryptodome's PKCS1_OAEP defaults to SHA-1, so existing files require it.
const ALGO = { name: "RSA-OAEP", hash: "SHA-1" };

const RSA_OID = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];

function der(tag, content) {
    const n = content.length;
    const size = n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : n < 0x10000 ? [0x82, n >> 8, n & 255] : [0x83, n >> 16, (n >> 8) & 255, n & 255];
    return [tag, ...size, ...content];
}

// WebCrypto only reads PKCS#8 / SPKI, while older keys are bare PKCS#1. Wrap those.
const pkcs8FromPkcs1 = (b) => der(0x30, [0x02, 0x01, 0x00, ...RSA_OID, ...der(0x04, b)]);
const spkiFromPkcs1 = (b) => der(0x30, [...RSA_OID, ...der(0x03, [0x00, ...b])]);

function parsePem(pem) {
    const match = /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]+?)-----END \1-----/.exec(pem || "");
    if (!match) {
        throw new UserError("That isn’t a PEM key. It should start with “-----BEGIN”.", "BAD_PEM");
    }
    if (match[1].includes("ENCRYPTED") || match[2].includes("ENCRYPTED")) {
        throw new UserError("This private key has its own passphrase. Remove the passphrase first, then try again.", "BAD_PEM");
    }
    try {
        const bytes = Array.from(atob(match[2].replace(/\s/g, "")), (c) => c.charCodeAt(0));
        return { label: match[1], bytes };
    } catch {
        throw new UserError("This key is damaged. Copy the whole file, including the BEGIN and END lines.", "BAD_PEM");
    }
}

export async function wrapKey(rawKey, pem) {
    const { label, bytes } = parsePem(pem);
    if (label.includes("PRIVATE")) {
        throw new UserError("That’s a private key. Encrypting needs the other person’s public key.", "BAD_PEM");
    }
    const spki = label === "RSA PUBLIC KEY" ? spkiFromPkcs1(bytes) : bytes;
    let key;
    try {
        key = await crypto.subtle.importKey("spki", Uint8Array.from(spki), ALGO, false, ["encrypt"]);
    } catch {
        throw new UserError("This isn’t an RSA public key.", "BAD_PEM");
    }
    return new Uint8Array(await crypto.subtle.encrypt(ALGO, key, rawKey));
}

export async function unwrapKey(wrapped, pem) {
    const { label, bytes } = parsePem(pem);
    if (label.includes("PUBLIC")) {
        throw new UserError("That’s a public key. Decrypting needs the matching private key.", "BAD_PEM");
    }
    const pkcs8 = label === "RSA PRIVATE KEY" ? pkcs8FromPkcs1(bytes) : bytes;
    let key;
    try {
        key = await crypto.subtle.importKey("pkcs8", Uint8Array.from(pkcs8), ALGO, false, ["decrypt"]);
    } catch {
        throw new UserError("This isn’t an RSA private key.", "BAD_PEM");
    }
    try {
        return new Uint8Array(await crypto.subtle.decrypt(ALGO, key, wrapped));
    } catch {
        throw new UserError("This private key doesn’t match the file. It was encrypted for a different key pair.", "WRONG_KEY");
    }
}

export async function generateKeyPair(bits) {
    const pair = await crypto.subtle.generateKey(
        { ...ALGO, modulusLength: bits, publicExponent: Uint8Array.of(1, 0, 1) }, true, ["encrypt", "decrypt"],
    );
    const toPem = async (format, key, label) => {
        const bytes = new Uint8Array(await crypto.subtle.exportKey(format, key));
        const body = btoa(String.fromCharCode(...bytes)).match(/.{1,64}/g).join("\n");
        return `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\n`;
    };
    return {
        publicPem: await toPem("spki", pair.publicKey, "PUBLIC KEY"),
        privatePem: await toPem("pkcs8", pair.privateKey, "PRIVATE KEY"),
    };
}
