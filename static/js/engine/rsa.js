// RSA key pairs as PEM text. Using them is up to the engine, but only WebCrypto makes them fast.
import { UserError } from "./errors.js";

function toPem(label, base64) {
    return `-----BEGIN ${label}-----\n${base64.match(/.{1,64}/g).join("\n")}\n-----END ${label}-----\n`;
}

// Finds the key in pasted text and lays it out the way the engine expects. `kind` is PUBLIC or PRIVATE.
export function cleanPem(text, kind) {
    const match = /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]+?)-----END \1-----/.exec(text || "");
    if (!match) {
        throw new UserError("That isn’t a PEM key. It should start with “-----BEGIN”.", "BAD_PEM");
    }
    const [, label, body] = match;
    if (label.includes("ENCRYPTED") || body.includes("ENCRYPTED")) {
        throw new UserError("This private key has its own passphrase. Remove the passphrase first, then try again.", "BAD_PEM");
    }
    if (!label.includes(kind)) {
        throw new UserError(kind === "PUBLIC"
            ? "That’s a private key. Encrypting needs the other person’s public key."
            : "That’s a public key. Decrypting needs the matching private key.", "BAD_PEM");
    }
    const base64 = body.replace(/\s/g, "");
    if (!/^[A-Za-z0-9+/]+=*$/.test(base64) || base64.length % 4) {
        throw new UserError("This key is damaged. Copy the whole file, including the BEGIN and END lines.", "BAD_PEM");
    }
    return toPem(label, base64);
}

export async function generateKeyPair(bits) {
    const pair = await crypto.subtle.generateKey(
        { name: "RSA-OAEP", hash: "SHA-256", modulusLength: bits, publicExponent: Uint8Array.of(1, 0, 1) }, true, ["encrypt", "decrypt"],
    );
    const exported = async (format, key, label) => {
        const bytes = new Uint8Array(await crypto.subtle.exportKey(format, key));
        return toPem(label, btoa(String.fromCharCode(...bytes)));
    };
    return {
        publicPem: await exported("spki", pair.publicKey, "PUBLIC KEY"),
        privatePem: await exported("pkcs8", pair.privateKey, "PRIVATE KEY"),
    };
}
