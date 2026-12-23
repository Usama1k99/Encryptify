// The Rust version of transformBlock, as WebAssembly. It writes the same bytes, only faster.
// Browsers that can't run it get null back and use the JavaScript version.
import { BLOCK_SIZE } from "./enigmatrix.js";

let engine; // undefined: not loaded yet, null: doesn't work here

async function load() {
    try {
        const { default: code } = await import("./enigmatrix-wasm.js");
        const bytes = Uint8Array.from(atob(code), (c) => c.charCodeAt(0));
        const { exports } = (await WebAssembly.instantiate(bytes)).instance;
        return { exports, address: exports.buffer(), plan: null };
    } catch {
        return null;
    }
}

export async function transformBlockFast(plan, index, input, decrypt) {
    if (engine === undefined) engine = await load();
    if (!engine || plan.rawKey.length > BLOCK_SIZE) return null;
    const { exports, address } = engine;
    // Made anew each time, because the old view stops working when the memory grows.
    const buffer = () => new Uint8Array(exports.memory.buffer, address, BLOCK_SIZE);
    try {
        if (engine.plan !== plan) {
            buffer().set(plan.rawKey);
            exports.set_key(plan.rawKey.length);
            engine.plan = plan;
        }
        buffer().set(input);
        exports.transform(index, decrypt);
        return buffer().slice();
    } catch {
        engine = null;
        return null;
    }
}
