// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/context/key.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { eveGlobal } from "../shared/eve-global.js";
const keyRegistry = eveGlobal("eve.context-key-registry", () => new Map());
export class ContextKey {
    name;
    codec;
    constructor(name, options = {}) {
        this.name = name;
        this.codec = options.codec;
        const existing = keyRegistry.get(name);
        if (existing !== undefined && (existing.codec === undefined) !== (this.codec === undefined)) {
            throw new Error(`ContextKey name collision: "${name}" is already registered ${existing.codec ? "with" : "without"} a codec, but a key ${this.codec ? "with" : "without"} a codec is being registered under the same name. This silently breaks context serialization — use a distinct name.`);
        }
        keyRegistry.set(name, this);
    }
}
export function resolveKey(name) {
    return keyRegistry.get(name);
}
