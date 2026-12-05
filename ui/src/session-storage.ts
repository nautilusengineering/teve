export function readSessionStorage(key: string): string | undefined {
  try {
    return globalThis.sessionStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

export function writeSessionStorage(key: string, value?: string): void {
  try {
    if (value === undefined) globalThis.sessionStorage.removeItem(key);
    else globalThis.sessionStorage.setItem(key, value);
  } catch {
  }
}
