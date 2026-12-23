// Synchronous SHA-512 on 32-bit halves.
// Enigmatrix chains 16,384 hashes per megabyte, each depending on the last. WebCrypto is
// async, and awaiting it that many times costs far more than the hashing itself.

// Round constants: fractional parts of the cube roots of the first 80 primes.
const K = (() => {
    const icbrt = (n) => {
        let x = 1n << BigInt(Math.ceil(n.toString(2).length / 3));
        for (;;) {
            const y = (2n * x + n / (x * x)) / 3n;
            if (y >= x) return x;
            x = y;
        }
    };
    const out = new Int32Array(160);
    let count = 0;
    for (let p = 2; count < 80; p++) {
        let prime = true;
        for (let d = 2; d * d <= p; d++) if (p % d === 0) { prime = false; break; }
        if (!prime) continue;
        const frac = icbrt(BigInt(p) << 192n) & 0xffffffffffffffffn;
        out[count * 2] = Number(frac >> 32n) | 0;
        out[count * 2 + 1] = Number(frac & 0xffffffffn) | 0;
        count++;
    }
    return out;
})();

const IV = new Int32Array([
    0x6a09e667, 0xf3bcc908, 0xbb67ae85, 0x84caa73b, 0x3c6ef372, 0xfe94f82b, 0xa54ff53a, 0x5f1d36f1,
    0x510e527f, 0xade682d1, 0x9b05688c, 0x2b3e6c1f, 0x1f83d9ab, 0xfb41bd6b, 0x5be0cd19, 0x137e2179,
]);

const W = new Int32Array(160);

// W[0..31] must hold the block as big-endian words (hi, lo, hi, lo, ...).
function compress(H) {
    for (let i = 32; i < 160; i += 2) {
        const h15 = W[i - 30], l15 = W[i - 29], h2 = W[i - 4], l2 = W[i - 3];
        const s0h = ((h15 >>> 1) | (l15 << 31)) ^ ((h15 >>> 8) | (l15 << 24)) ^ (h15 >>> 7);
        const s0l = ((l15 >>> 1) | (h15 << 31)) ^ ((l15 >>> 8) | (h15 << 24)) ^ ((l15 >>> 7) | (h15 << 25));
        const s1h = ((h2 >>> 19) | (l2 << 13)) ^ ((l2 >>> 29) | (h2 << 3)) ^ (h2 >>> 6);
        const s1l = ((l2 >>> 19) | (h2 << 13)) ^ ((h2 >>> 29) | (l2 << 3)) ^ ((l2 >>> 6) | (h2 << 26));
        const lo = (W[i - 31] >>> 0) + (s0l >>> 0) + (W[i - 13] >>> 0) + (s1l >>> 0);
        W[i + 1] = lo;
        W[i] = W[i - 32] + s0h + W[i - 14] + s1h + ((lo / 4294967296) | 0);
    }

    let ah = H[0], al = H[1], bh = H[2], bl = H[3], ch = H[4], cl = H[5], dh = H[6], dl = H[7];
    let eh = H[8], el = H[9], fh = H[10], fl = H[11], gh = H[12], gl = H[13], hh = H[14], hl = H[15];

    for (let i = 0; i < 160; i += 2) {
        const S1h = ((eh >>> 14) | (el << 18)) ^ ((eh >>> 18) | (el << 14)) ^ ((el >>> 9) | (eh << 23));
        const S1l = ((el >>> 14) | (eh << 18)) ^ ((el >>> 18) | (eh << 14)) ^ ((eh >>> 9) | (el << 23));
        const chh = (eh & fh) ^ (~eh & gh);
        const chl = (el & fl) ^ (~el & gl);
        const t1lo = (hl >>> 0) + (S1l >>> 0) + (chl >>> 0) + (K[i + 1] >>> 0) + (W[i + 1] >>> 0);
        const t1l = t1lo | 0;
        const t1h = (hh + S1h + chh + K[i] + W[i] + ((t1lo / 4294967296) | 0)) | 0;
        const S0h = ((ah >>> 28) | (al << 4)) ^ ((al >>> 2) | (ah << 30)) ^ ((al >>> 7) | (ah << 25));
        const S0l = ((al >>> 28) | (ah << 4)) ^ ((ah >>> 2) | (al << 30)) ^ ((ah >>> 7) | (al << 25));
        const mjh = (ah & bh) ^ (ah & ch) ^ (bh & ch);
        const mjl = (al & bl) ^ (al & cl) ^ (bl & cl);
        const t2lo = (S0l >>> 0) + (mjl >>> 0);
        const t2h = (S0h + mjh + ((t2lo / 4294967296) | 0)) | 0;

        hh = gh; hl = gl; gh = fh; gl = fl; fh = eh; fl = el;
        const elo = (dl >>> 0) + (t1l >>> 0);
        el = elo | 0;
        eh = (dh + t1h + ((elo / 4294967296) | 0)) | 0;
        dh = ch; dl = cl; ch = bh; cl = bl; bh = ah; bl = al;
        const alo = (t1l >>> 0) + (t2lo >>> 0);
        al = alo | 0;
        ah = (t1h + t2h + ((alo / 4294967296) | 0)) | 0;
    }

    const add = (i, h, l) => {
        const lo = (H[i + 1] >>> 0) + (l >>> 0);
        H[i + 1] = lo;
        H[i] = H[i] + h + ((lo / 4294967296) | 0);
    };
    add(0, ah, al); add(2, bh, bl); add(4, ch, cl); add(6, dh, dl);
    add(8, eh, el); add(10, fh, fl); add(12, gh, gl); add(14, hh, hl);
}

function digestWords(bytes) {
    const H = IV.slice();
    const padded = new Uint8Array((Math.floor((bytes.length + 16) / 128) + 1) * 128);
    padded.set(bytes);
    padded[bytes.length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(padded.length - 8, Math.floor(bytes.length / 0x20000000));
    view.setUint32(padded.length - 4, bytes.length << 3);
    for (let off = 0; off < padded.length; off += 128) {
        for (let i = 0; i < 32; i++) W[i] = view.getInt32(off + i * 4);
        compress(H);
    }
    return H;
}

const wordsToBytes = (words) => {
    const out = new Uint8Array(words.length * 4);
    const view = new DataView(out.buffer);
    for (let i = 0; i < words.length; i++) view.setInt32(i * 4, words[i]);
    return out;
};

export const sha512 = (bytes) => wordsToBytes(digestWords(bytes));

// h0 = H(seed); h1 = H(h0); ... output = (h0^h1) || (h1^h2) || ...
export function expandChain(seed, length) {
    const out = new Uint8Array(length);
    const view = new DataView(out.buffer);
    let prev = digestWords(seed);
    const next = new Int32Array(16);
    for (let off = 0; off < length; off += 64) {
        W.set(prev);
        W.fill(0, 16, 32);
        W[16] = 0x80000000;
        W[31] = 512;
        next.set(IV);
        compress(next);
        for (let i = 0; i < 16; i++) view.setInt32(off + i * 4, prev[i] ^ next[i]);
        prev.set(next);
    }
    return out;
}
