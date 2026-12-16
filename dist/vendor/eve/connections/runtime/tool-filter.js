export function passesToolFilter(names, filter) {
    if (filter === undefined) {
        return true;
    }
    if ("allow" in filter) {
        return names.some((name) => filter.allow.includes(name));
    }
    return !names.some((name) => filter.block.includes(name));
}
