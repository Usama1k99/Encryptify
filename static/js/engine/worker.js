// Runs the heavy work off the main thread. One job at a time; the client pools workers.
import { UserError } from "./errors.js";
import { makePlan, transformBlock, BLOCK_SIZE, paddingIntact } from "./enigmatrix.js";
import { transformBlockFast } from "./enigmatrix-fast.js";
import { decodePng, encodePng } from "./png.js";
import * as image from "./image.js";

let cachedPlan = null;

function planFor(rawKey) {
    const same = cachedPlan && cachedPlan.rawKey.length === rawKey.length
        && cachedPlan.rawKey.every((b, i) => b === rawKey[i]);
    if (!same) cachedPlan = makePlan(rawKey);
    return cachedPlan;
}

const jobs = {
    async block({ blob, index, rawKey, decrypt, keep }) {
        const input = new Uint8Array(BLOCK_SIZE);
        input.set(new Uint8Array(await blob.arrayBuffer()));
        const plan = planFor(rawKey);
        const out = await transformBlockFast(plan, index, input, decrypt) ?? transformBlock(plan, index, input, decrypt);
        const isLast = decrypt && keep !== undefined;
        return {
            data: new Blob([isLast && keep ? out.subarray(0, keep) : out]),
            intact: !isLast || paddingIntact(out, keep),
        };
    },
    decodePng: async ({ blob }) => decodePng(new Uint8Array(await blob.arrayBuffer())),
    encryptImage: async ({ source, key, mode }) => encodePng(image.encryptImage(source, key, mode), { noise: mode !== "xor" }),
    decryptImage: async ({ source, key, mode }) => encodePng(image.decryptImage(source, key, mode)),
    hideMessage: async ({ source, message, key, cipher }) => encodePng(image.hideMessage(source, message, key, cipher)),
    readMessage: async ({ source, key }) => image.readMessage(source, key),
    textToImage: async ({ message, key, cipher }) => encodePng(image.textToImage(message, key, cipher), { noise: true }),
    imageToText: async ({ source, key }) => image.imageToText(source, key),
};

self.onmessage = async ({ data: { id, job, payload } }) => {
    try {
        self.postMessage({ id, result: await jobs[job](payload) });
    } catch (err) {
        const known = err instanceof UserError;
        if (!known) console.error(err);
        self.postMessage({ id, error: { message: err.message, code: known ? err.code : "UNEXPECTED" } });
    }
};
