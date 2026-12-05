const CATALOG_URL = "https://ai-gateway.vercel.sh/v1/models";
const FETCH_TIMEOUT_MS = 5_000;
const CATALOG_TTL_MS = 60 * 60_000;
const RETRY_AFTER_MS = 5 * 60_000;

let catalog: { windows: Map<string, number>; until: number } | undefined;
let loading: Promise<Map<string, number>> | undefined;

async function fetchCatalog(): Promise<Map<string, number>> {
  const response = await fetch(CATALOG_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`The AI Gateway answered ${response.status}.`);
  const { data } = (await response.json()) as { data?: { id?: unknown; context_window?: unknown }[] };
  return new Map(
    (data ?? []).flatMap((model) =>
      typeof model.id === "string" && typeof model.context_window === "number" && model.context_window > 0
        ? [[model.id, model.context_window] as const]
        : []
    )
  );
}

export async function gatewayContextWindow(
  modelId: string,
  report: (reason: string) => void = () => undefined
): Promise<number | undefined> {
  if (catalog === undefined || Date.now() >= catalog.until) {
    loading ??= fetchCatalog().finally(() => {
      loading = undefined;
    });
    try {
      catalog = { windows: await loading, until: Date.now() + CATALOG_TTL_MS };
    } catch (error) {
      report(error instanceof Error ? error.message : String(error));
      catalog = { windows: catalog?.windows ?? new Map(), until: Date.now() + RETRY_AFTER_MS };
    }
  }
  return catalog.windows.get(modelId);
}

export function forgetGatewayCatalog(): void {
  catalog = undefined;
  loading = undefined;
}
