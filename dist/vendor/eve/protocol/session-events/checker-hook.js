let registeredChecker;
export function registerStreamLineChecker(checker) {
    registeredChecker = checker;
}
export function checkStreamLineIfRegistered(view, line, position) {
    registeredChecker?.(view, line, position);
}
