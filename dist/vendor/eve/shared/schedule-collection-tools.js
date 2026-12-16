const operations = {
    create: true,
    get: true,
    list: true,
    update: true,
    enable: true,
    disable: true,
    invoke: true,
    delete: true,
};
export function isScheduleCollectionTool(slot, name) {
    const prefix = `${slot}__`;
    return name.startsWith(prefix) && Object.hasOwn(operations, name.slice(prefix.length));
}
export function scheduleCollectionToolPrefix(collection) {
    return `schedule__${collection.replaceAll("/", "-")}`;
}
export function scheduleCollectionToolSlot(collection) {
    return scheduleCollectionToolPrefix(collection.namedScope?.definition ?? collection.name);
}
