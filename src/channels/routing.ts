import { type SessionHost, withSessionHost } from "./session.js";

const path = (value: string) => (value.length > 1 ? value.replace(/\/$/, "") : value);

export function matchPath(route: string, pathname: string): Record<string, string> | undefined {
  const wanted = path(route).split("/");
  const given = path(pathname).split("/");
  if (wanted.length !== given.length) return undefined;
  const params: Record<string, string> = {};
  for (const [index, segment] of wanted.entries()) {
    const value = given[index] as string;
    if (!segment.startsWith(":")) {
      if (segment !== value) return undefined;
      continue;
    }
    if (value === "") return undefined;
    try {
      params[segment.slice(1)] = decodeURIComponent(value.replace(/%(2f|5c)/gi, "%25$1"));
    } catch {
      return undefined;
    }
  }
  return params;
}

export function scoped(host: SessionHost, response: Response): Response {
  if (response.body === null) return response;
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    pull: (controller) =>
      withSessionHost(host, async () => {
        const chunk = await reader.read();
        if (chunk.done) controller.close();
        else controller.enqueue(chunk.value);
      }),
    cancel: (reason) => withSessionHost(host, () => reader.cancel(reason)),
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}
