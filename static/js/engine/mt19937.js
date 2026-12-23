// Mersenne Twister, seeded and used like np.random.seed(n) and np.random.shuffle in the Python code.
const N = 624;
const M = 397;

export class MT19937 {
    constructor() {
        this.mt = new Uint32Array(N);
        this.pos = N;
    }

    static fromUint32(seed) {
        const rng = new MT19937();
        const mt = rng.mt;
        mt[0] = seed;
        for (let i = 1; i < N; i++) {
            const prev = mt[i - 1] ^ (mt[i - 1] >>> 30);
            mt[i] = Math.imul(1812433253, prev) + i;
        }
        return rng;
    }

    _refill() {
        const mt = this.mt;
        for (let k = 0; k < N; k++) {
            const y = (mt[k] & 0x80000000) | (mt[k + 1 < N ? k + 1 : 0] & 0x7fffffff);
            mt[k] = mt[k + M < N ? k + M : k + M - N] ^ (y >>> 1) ^ (-(y & 1) & 0x9908b0df);
        }
        this.pos = 0;
    }

    next() {
        if (this.pos >= N) this._refill();
        let y = this.mt[this.pos++];
        y ^= y >>> 11;
        y ^= (y << 7) & 0x9d2c5680;
        y ^= (y << 15) & 0xefc60000;
        return (y ^ (y >>> 18)) >>> 0;
    }

    shuffleLikeNumpy(array) {
        for (let i = array.length - 1; i > 0; i--) {
            const mask = 0xffffffff >>> Math.clz32(i);
            let j;
            do j = (this.next() & mask) >>> 0; while (j > i);
            const tmp = array[i];
            array[i] = array[j];
            array[j] = tmp;
        }
        return array;
    }
}

// Same order as shuffleLikeNumpy, undone: scrambled[k] came from original[order[k]].
export function unshuffleLikeNumpy(array, seed) {
    const order = new Uint32Array(array.length);
    for (let i = 0; i < order.length; i++) order[i] = i;
    MT19937.fromUint32(seed).shuffleLikeNumpy(order);
    const out = new array.constructor(array.length);
    for (let k = 0; k < order.length; k++) out[order[k]] = array[k];
    return out;
}
