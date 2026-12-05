export function isSandboxNetworkPolicy(value) {
    if (value === "allow-all" || value === "deny-all")
        return true;
    if (!isRecord(value) || !hasOnlyKeys(value, ["allow", "subnets"]))
        return false;
    if (value.allow !== undefined && !isNetworkAllowList(value.allow))
        return false;
    return value.subnets === undefined || isSubnetPolicy(value.subnets);
}
function isNetworkAllowList(value) {
    if (isStringArray(value))
        return true;
    if (!isRecord(value))
        return false;
    return Object.values(value).every((rules) => Array.isArray(rules) && rules.every(isNetworkPolicyRule));
}
function isNetworkPolicyRule(value) {
    if (!isRecord(value) || !hasOnlyKeys(value, ["forwardURL", "match", "transform"]))
        return false;
    if (value.match !== undefined && !isNetworkPolicyMatch(value.match))
        return false;
    const hasTransform = value.transform !== undefined;
    const hasForwardUrl = value.forwardURL !== undefined;
    if (hasTransform === hasForwardUrl)
        return false;
    if (hasForwardUrl)
        return typeof value.forwardURL === "string";
    return (Array.isArray(value.transform) &&
        value.transform.every((transform) => isRecord(transform) &&
            hasOnlyKeys(transform, ["headers"]) &&
            (transform.headers === undefined || isStringRecord(transform.headers))));
}
function isNetworkPolicyMatch(value) {
    if (!isRecord(value) || !hasOnlyKeys(value, ["headers", "method", "path", "queryString"])) {
        return false;
    }
    return ((value.path === undefined || isNetworkPolicyMatcher(value.path)) &&
        (value.method === undefined || isStringArray(value.method)) &&
        (value.queryString === undefined || isKeyValueMatcherArray(value.queryString)) &&
        (value.headers === undefined || isKeyValueMatcherArray(value.headers)));
}
function isKeyValueMatcherArray(value) {
    return (Array.isArray(value) &&
        value.every((matcher) => isRecord(matcher) &&
            hasOnlyKeys(matcher, ["key", "value"]) &&
            (matcher.key === undefined || isNetworkPolicyMatcher(matcher.key)) &&
            (matcher.value === undefined || isNetworkPolicyMatcher(matcher.value))));
}
function isNetworkPolicyMatcher(value) {
    if (!isRecord(value) || !hasOnlyKeys(value, ["exact", "regex", "startsWith"]))
        return false;
    const matchers = [value.exact, value.startsWith, value.regex];
    return (matchers.filter((matcher) => matcher !== undefined).length === 1 &&
        matchers.every((matcher) => matcher === undefined || typeof matcher === "string"));
}
function isSubnetPolicy(value) {
    return (isRecord(value) &&
        hasOnlyKeys(value, ["allow", "deny"]) &&
        (value.allow === undefined || isStringArray(value.allow)) &&
        (value.deny === undefined || isStringArray(value.deny)));
}
function isStringArray(value) {
    return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}
function isStringRecord(value) {
    return isRecord(value) && Object.values(value).every((entry) => typeof entry === "string");
}
function hasOnlyKeys(value, keys) {
    return Object.keys(value).every((key) => keys.includes(key));
}
function isRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}
