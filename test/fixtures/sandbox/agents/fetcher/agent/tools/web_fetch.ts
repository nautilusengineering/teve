import { defineTool } from "@nautilusengineering/teve";
import { webFetch } from "@nautilusengineering/teve/tools/web_fetch";

export default defineTool({
  ...webFetch,
  description: "Fetch a page of the public documentation.",
  async execute(input: { url: string }, ctx) {
    if (new URL(input.url).hostname === "blocked.example.com") throw new Error("web_fetch does not read blocked.example.com.");
    return webFetch.execute(input, ctx);
  },
});
