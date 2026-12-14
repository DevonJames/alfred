/**
 * Home/work commute via TomTom Geocoding + Routing.
 * Free tier covers this: about 20,000 geocodes and 20,000 routes a month.
 * https://docs.tomtom.com/routing-api/documentation/tomtom-maps/v1/calculate-route
 */

export type CommuteDirection = "to-work" | "from-work";

export interface CommuteSnapshot {
  direction: CommuteDirection;
  travelMinutes: number;
  delayMinutes: number;
  distanceMiles: number;
}

export interface CommuteQuery {
  homeAddress: string;
  workAddress: string;
  direction: CommuteDirection;
  apiKey?: string;
  fetchImpl?: typeof fetch;
}

interface TomTomGeocode {
  results?: Array<{ position?: { lat?: number; lon?: number } }>;
}

interface TomTomRoute {
  routes?: Array<{
    summary?: {
      lengthInMeters?: number;
      travelTimeInSeconds?: number;
      trafficDelayInSeconds?: number;
    };
  }>;
}

export function normalizeSwitchTime(raw: string | undefined, fallback = "15:00"): string {
  const v = (raw ?? "").trim();
  const match = /^(\d{1,2}):(\d{2})$/.exec(v);
  if (!match) return fallback;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return fallback;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** Local wall clock as HH:MM in the briefing timezone. */
export function localClock(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const hour = parts.find((part) => part.type === "hour")?.value ?? "00";
  const minute = parts.find((part) => part.type === "minute")?.value ?? "00";
  return `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
}

/**
 * Before the switch time the brief is the drive to work.
 * At that time and after, it is the drive home.
 */
export function commuteDirection(
  now: Date,
  timeZone: string,
  switchTime: string,
): CommuteDirection {
  const clock = localClock(now, timeZone);
  const boundary = normalizeSwitchTime(switchTime);
  return clock < boundary ? "to-work" : "from-work";
}

export function formatCommuteSpeech(commute: CommuteSnapshot): string {
  const way = commute.direction === "to-work" ? "to work" : "home";
  const minutes = commute.travelMinutes === 1 ? "1 minute" : `${commute.travelMinutes} minutes`;
  let line = `The drive ${way} is about ${minutes}.`;
  if (commute.delayMinutes >= 2) {
    const delay =
      commute.delayMinutes === 1 ? "1 minute" : `${commute.delayMinutes} minutes`;
    line += ` Traffic is adding about ${delay}.`;
  }
  return line;
}

export function formatCommuteLine(commute: CommuteSnapshot): string {
  const way = commute.direction === "to-work" ? "To work" : "Home";
  const traffic =
    commute.delayMinutes >= 2 ? ` · ${commute.delayMinutes} min of traffic` : "";
  return `${way} · ${commute.travelMinutes} min · ${commute.distanceMiles} mi${traffic}`;
}

async function geocodeAddress(
  query: string,
  apiKey: string,
  fetchImpl: typeof fetch,
): Promise<{ lat: number; lon: number } | null> {
  const url = `https://api.tomtom.com/search/2/geocode/${encodeURIComponent(query)}.json?key=${encodeURIComponent(apiKey)}&limit=1`;
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) return null;
  const data = (await res.json()) as TomTomGeocode;
  const position = data.results?.[0]?.position;
  if (position?.lat == null || position.lon == null) return null;
  return { lat: position.lat, lon: position.lon };
}

export async function fetchCommute(query: CommuteQuery): Promise<CommuteSnapshot | null> {
  const home = query.homeAddress.trim();
  const work = query.workAddress.trim();
  const apiKey = (query.apiKey ?? process.env.TOMTOM_API_KEY ?? "").trim();
  if (!home || !work || !apiKey) return null;
  const fetchImpl = query.fetchImpl ?? fetch;
  const [homePoint, workPoint] = await Promise.all([
    geocodeAddress(home, apiKey, fetchImpl),
    geocodeAddress(work, apiKey, fetchImpl),
  ]);
  if (!homePoint || !workPoint) return null;
  const origin = query.direction === "to-work" ? homePoint : workPoint;
  const destination = query.direction === "to-work" ? workPoint : homePoint;
  const routeUrl =
    `https://api.tomtom.com/routing/1/calculateRoute/` +
    `${origin.lat},${origin.lon}:${destination.lat},${destination.lon}/json` +
    `?key=${encodeURIComponent(apiKey)}&traffic=true&routeType=fastest&travelMode=car`;
  const res = await fetchImpl(routeUrl, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) return null;
  const data = (await res.json()) as TomTomRoute;
  const summary = data.routes?.[0]?.summary;
  if (summary?.travelTimeInSeconds == null) return null;
  const travelMinutes = Math.max(1, Math.round(summary.travelTimeInSeconds / 60));
  const delayMinutes = Math.max(0, Math.round((summary.trafficDelayInSeconds ?? 0) / 60));
  const distanceMiles = Math.max(
    1,
    Math.round(((summary.lengthInMeters ?? 0) / 1609.344) * 10) / 10,
  );
  return {
    direction: query.direction,
    travelMinutes,
    delayMinutes,
    distanceMiles,
  };
}
