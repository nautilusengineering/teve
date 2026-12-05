import { defineTool } from "@nautilusengineering/teve";
import { z } from "zod";

interface Place {
  name: string;
  country: string;
  latitude: number;
  longitude: number;
}

interface Forecast {
  current: { temperature_2m: number; wind_speed_10m: number };
}

const getJson = async <T>(url: string, signal: AbortSignal): Promise<T> => {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}.`);
  return (await response.json()) as T;
};

export default defineTool({
  description: "Get the current temperature and wind for a city.",
  inputSchema: z.object({ city: z.string().min(1).describe("City name, such as Paris") }),
  // Reading the weather twice is harmless, so let Temporal retry a failed attempt.
  retries: 2,
  async execute(input, ctx) {
    const search = await getJson<{ results?: Place[] }>(
      `https://geocoding-api.open-meteo.com/v1/search?count=1&name=${encodeURIComponent(input.city)}`,
      ctx.abortSignal
    );
    const place = search.results?.[0];
    if (!place) throw new Error(`No city named "${input.city}" was found.`);

    const forecast = await getJson<Forecast>(
      `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,wind_speed_10m`,
      ctx.abortSignal
    );
    return {
      city: `${place.name}, ${place.country}`,
      temperatureC: forecast.current.temperature_2m,
      windKmh: forecast.current.wind_speed_10m,
    };
  },
});
