import { config } from "../core/config";
import { base32ToHex } from "../core/utils";
import { enqueueDirectArrTorrent } from "./arrBridge";

export type ArrMediaType = "movie" | "tv";

export type ArrReleaseInput = {
  guid?: string;
  title?: string;
  size?: number;
  indexerId?: number | string;
  indexer?: string;
  publishDate?: string;
  downloadUrl?: string;
  infoUrl?: string;
  magnetUrl?: string;
  infoHash?: string;
  seeders?: number;
  leechers?: number;
};

export type ArrIdentityInput = {
  tmdbId?: number | string;
  title?: string;
  year?: number;
};

export type ArrReleasePushResult = {
  mediaType: ArrMediaType;
  endpoint: string;
  searchEndpoint: string;
  arrEntityCreated: boolean;
  handoff: "arr-release" | "direct-bridge";
  response: unknown;
};

type ArrRoute = { baseUrl: string; apiKey: string; name: string };

function routeFor(mediaType: ArrMediaType): ArrRoute {
  if (mediaType === "movie") {
    return {
      baseUrl: config.providerReconciliationRadarrUrl,
      apiKey: config.providerReconciliationRadarrApiKey,
      name: "Radarr",
    };
  }
  return {
    baseUrl: config.providerReconciliationSonarrUrl,
    apiKey: config.providerReconciliationSonarrApiKey,
    name: "Sonarr",
  };
}

/** Whether the ARR target for this media type is configured. */
export function isArrConfigured(mediaType: ArrMediaType): boolean {
  const route = routeFor(mediaType);
  return Boolean(route.baseUrl && route.apiKey);
}

function normaliseBaseUrl(url: string): string {
  return url.replace(/\/$/, "");
}

function apiHeaders(apiKey: string): Record<string, string> {
  return {
    "X-Api-Key": apiKey,
    Accept: "application/json",
    "Content-Type": "application/json",
  };
}

async function readJson(response: Response, context: string): Promise<any> {
  const text = await response.text();
  let body: any = undefined;
  if (text.trim()) {
    try { body = JSON.parse(text); } catch { body = text.slice(0, 500); }
  }
  if (!response.ok) {
    const detail = typeof body === "string" ? `: ${body}` : "";
    throw new Error(`${context} failed: HTTP ${response.status}${detail}`);
  }
  return body;
}

async function arrGet(route: ArrRoute, path: string): Promise<any> {
  const endpoint = `${normaliseBaseUrl(route.baseUrl)}${path}`;
  const response = await fetch(endpoint, { headers: apiHeaders(route.apiKey) });
  return readJson(response, `${route.name} GET ${path}`);
}

async function arrPost(route: ArrRoute, path: string, body: unknown): Promise<any> {
  const endpoint = `${normaliseBaseUrl(route.baseUrl)}${path}`;
  const response = await fetch(endpoint, {
    method: "POST",
    headers: apiHeaders(route.apiKey),
    body: JSON.stringify(body),
  });
  return readJson(response, `${route.name} POST ${path}`);
}

function normaliseHash(value: unknown): string {
  return String(value || "").replace(/[^a-f0-9]/gi, "").toLowerCase();
}

function hashFromMagnet(magnet: string): string {
  try {
    const values = new URL(magnet).searchParams.getAll("xt");
    const value = values.find((xt) => /^urn:btih:/i.test(xt) || /^urn:btmh:/i.test(xt)) || "";
    const btih = value.match(/^urn:btih:(.+)$/i)?.[1];
    if (btih) {
      if (/^[a-f0-9]{40}$/i.test(btih)) return btih.toLowerCase();
      if (/^[a-z2-7]{32}$/i.test(btih)) return (base32ToHex(btih) || "").toLowerCase();
    }
    const btmh = value.match(/^urn:btmh:(.+)$/i)?.[1] || "";
    if (/^1220[a-f0-9]{40}$/i.test(btmh)) return btmh.slice(4).toLowerCase();
    return "";
  } catch {
    return "";
  }
}

function releaseMatches(candidate: any, input: ArrReleaseInput | undefined, magnet: string): boolean {
  const magnetHash = hashFromMagnet(magnet);
  const selectedHash = normaliseHash(input?.infoHash);
  if (selectedHash && magnetHash && selectedHash !== magnetHash) {
    throw new Error("release hash does not match magnet hash");
  }
  const expectedHash = magnetHash || selectedHash;
  const candidateHash = normaliseHash(candidate?.infoHash || candidate?.releaseHash);
  // Titles and sizes are metadata, not release identity. Never grab a
  // different release when ARR has not returned the exact selected hash.
  return Boolean(expectedHash && candidateHash) && expectedHash === candidateHash;
}

function releasePolicyRejection(candidate: any): string | undefined {
  const rejected = candidate?.rejected === true
    || candidate?.temporarilyRejected === true
    || candidate?.approved === false
    || candidate?.downloadAllowed === false;
  if (!rejected) return undefined;

  const reasons = Array.isArray(candidate?.rejections)
    ? candidate.rejections.filter((reason: unknown) => typeof reason === "string" && reason.trim())
    : [];
  return reasons.length > 0 ? reasons.join("; ") : "la release non è approvata dal profilo ARR";
}

function acceptedRelease(candidate: any): boolean {
  return !releasePolicyRejection(candidate);
}

function findByTmdbId(items: any[], tmdbId: string): any | undefined {
  return (Array.isArray(items) ? items : []).find((item) => String(item?.tmdbId || "") === tmdbId);
}

function firstConfiguredId(items: any[], label: string): number {
  const match = (Array.isArray(items) ? items : []).find((item) => Number(item?.id) > 0);
  if (!match) throw new Error(`${label} non ha un profilo configurato`);
  return Number(match.id);
}

function firstAccessibleRootFolder(items: any[], label: string): string {
  const match = (Array.isArray(items) ? items : []).find((item) => item?.path && item?.accessible !== false);
  if (!match) throw new Error(`${label} non ha una root folder accessibile`);
  return String(match.path);
}

async function lookupArrEntity(route: ArrRoute, mediaType: ArrMediaType, identity: ArrIdentityInput): Promise<any> {
  const tmdbId = String(identity.tmdbId || "").trim();
  const title = String(identity.title || "").trim();
  const endpoint = mediaType === "movie" ? "/api/v3/movie/lookup" : "/api/v3/series/lookup";
  const terms = [`tmdb:${tmdbId}`, title].filter(Boolean);
  for (const term of terms) {
    try {
      const results = await arrGet(route, `${endpoint}?term=${encodeURIComponent(term)}`);
      const exact = (Array.isArray(results) ? results : []).find((item) => String(item?.tmdbId || "") === tmdbId);
      if (exact) return exact;
    } catch {
      // Some ARR versions do not accept the tmdb:<id> lookup syntax. The
      // title fallback below keeps creation compatible with those versions.
    }
  }
  throw new Error(`${route.name} non riesce a risolvere il titolo TMDB ${tmdbId} per la creazione automatica`);
}

async function ensureArrEntity(route: ArrRoute, mediaType: ArrMediaType, identity: ArrIdentityInput): Promise<{ entity: any; created: boolean }> {
  const tmdbId = String(identity.tmdbId || "").trim();
  if (!tmdbId) throw new Error(`Identità TMDB mancante per ${route.name}`);

  const collectionEndpoint = mediaType === "movie" ? "/api/v3/movie" : "/api/v3/series";
  const existing = findByTmdbId(await arrGet(route, collectionEndpoint), tmdbId);
  if (existing) return { entity: existing, created: false };

  const metadata = await lookupArrEntity(route, mediaType, identity);
  const [qualityProfiles, rootFolders] = await Promise.all([
    arrGet(route, "/api/v3/qualityprofile"),
    arrGet(route, "/api/v3/rootfolder"),
  ]);
  const qualityProfileId = firstConfiguredId(qualityProfiles, route.name);
  const rootFolderPath = firstAccessibleRootFolder(rootFolders, route.name);
  const payload = {
    ...metadata,
    tmdbId: Number(tmdbId),
    title: metadata.title || identity.title,
    year: metadata.year || identity.year,
    qualityProfileId,
    rootFolderPath,
    monitored: true,
    ...(mediaType === "movie"
      ? { addOptions: { searchForMovie: false } }
      : { seasonFolder: true, addOptions: { searchForMissingEpisodes: false } }),
  };
  try {
    const created = await arrPost(route, collectionEndpoint, payload);
    return { entity: created, created: true };
  } catch (error: any) {
    // Two manual requests can race between the collection GET and POST. A
    // 409 is safe only when the entity that won the race has the same TMDB ID.
    if (/HTTP 409\b/.test(error?.message || "")) {
      const raced = findByTmdbId(await arrGet(route, collectionEndpoint), tmdbId);
      if (raced) return { entity: raced, created: false };
    }
    throw error;
  }
}

function seasonFromTitle(title: string): number | undefined {
  const match = title.match(/\bS0*(\d{1,3})(?:E\d{1,3})*\b/i)
    || title.match(/\bSeason\s*0*(\d{1,3})\b/i);
  return match ? Number(match[1]) : undefined;
}

function episodeFromTitle(title: string): { season: number; episode: number } | undefined {
  const match = title.match(/\bS0*(\d{1,3})E0*(\d{1,3})\b/i);
  return match ? { season: Number(match[1]), episode: Number(match[2]) } : undefined;
}

async function lookupArrEpisodeId(route: ArrRoute, seriesId: string, season: number, episode: number): Promise<number | undefined> {
  const episodes = await arrGet(route, `/api/v3/episode?seriesId=${encodeURIComponent(seriesId)}`);
  const match = (Array.isArray(episodes) ? episodes : []).find((item) =>
    Number(item?.seasonNumber) === season && Number(item?.episodeNumber) === episode,
  );
  return Number(match?.id) > 0 ? Number(match.id) : undefined;
}

async function findArrRelease(
  route: ArrRoute,
  mediaType: ArrMediaType,
  identity: ArrIdentityInput,
  input: ArrReleaseInput | undefined,
  magnet: string,
): Promise<{ candidate: any; searchEndpoint: string; created: boolean }> {
  const tmdbId = String(identity.tmdbId || "").trim();
  const title = String(input?.title || identity.title || "").trim();
  if (!tmdbId) throw new Error(`Identità TMDB mancante per ${route.name}`);

  if (mediaType === "movie") {
    const { entity: movie, created } = await ensureArrEntity(route, mediaType, identity);
    const searchEndpoint = `/api/v3/release?movieId=${encodeURIComponent(String(movie.id))}`;
    const releases = await arrGet(route, searchEndpoint);
    const matching = (Array.isArray(releases) ? releases : []).find((release) => releaseMatches(release, input, magnet));
    if (!matching) {
      throw new Error(`Radarr non ha restituito la release selezionata per "${title || identity.title}"; ripeti la ricerca manuale in Radarr`);
    }
    const rejection = releasePolicyRejection(matching);
    if (rejection || !acceptedRelease(matching)) {
      throw new Error(`Radarr ha rifiutato la release selezionata per "${title || identity.title}": ${rejection}`);
    }
    const candidate = matching;
    return { candidate, searchEndpoint, created };
  }

  const { entity: series, created } = await ensureArrEntity(route, mediaType, identity);
  const season = seasonFromTitle(title);
  if (!season) {
    throw new Error("Sonarr richiede stagione/episodio nel titolo della release per eseguire il grab manuale");
  }

  const episode = episodeFromTitle(title);
  let searchEndpoint = `/api/v3/release?seriesId=${encodeURIComponent(String(series.id))}&seasonNumber=${encodeURIComponent(String(season))}`;
  let releases: any[] = [];
  if (episode && episode.season === season) {
    const episodeId = await lookupArrEpisodeId(route, String(series.id), episode.season, episode.episode);
    if (episodeId) {
      searchEndpoint = `/api/v3/release?episodeId=${encodeURIComponent(String(episodeId))}`;
      releases = await arrGet(route, searchEndpoint);
    }
  }
  // Older Arr versions or indexers may not support episode-scoped search;
  // retain the season search as a compatibility fallback.
  if (!Array.isArray(releases) || !releases.some((release) => releaseMatches(release, input, magnet))) {
    const seasonEndpoint = `/api/v3/release?seriesId=${encodeURIComponent(String(series.id))}&seasonNumber=${encodeURIComponent(String(season))}`;
    searchEndpoint = seasonEndpoint;
    releases = await arrGet(route, seasonEndpoint);
  }
  const matching = (Array.isArray(releases) ? releases : []).find((release) => releaseMatches(release, input, magnet));
  if (!matching) {
    throw new Error(`Sonarr non ha restituito la release selezionata per "${title || identity.title}"; ripeti la ricerca manuale in Sonarr`);
  }
  const rejection = releasePolicyRejection(matching);
  if (rejection || !acceptedRelease(matching)) {
    throw new Error(`Sonarr ha rifiutato la release selezionata per "${title || identity.title}": ${rejection}`);
  }
  const candidate = matching;
  return { candidate, searchEndpoint, created };
}

/**
 * Grab a release through the same cached manual-search path used by ARR UI.
 *
 * `/api/v3/release/push` is the RSS path and can silently reject a release
 * (notably when the movie/series is unmonitored). The manual path must first
 * search the ARR indexers, then POST the exact cached ReleaseResource returned
 * by that search to `/api/v3/release`.
 */
export async function pushReleaseToArr(
  mediaType: ArrMediaType,
  input: { magnet: string; name?: string; release?: ArrReleaseInput; identity: ArrIdentityInput },
): Promise<ArrReleasePushResult> {
  const route = routeFor(mediaType);
  if (!route.baseUrl || !route.apiKey) {
    throw new Error(`${route.name} API is not configured for manual ARR grab`);
  }

  let found: { candidate: any; searchEndpoint: string; created: boolean };
  try {
    found = await findArrRelease(route, mediaType, input.identity, input.release, input.magnet);
  } catch (error: any) {
    // ARR's release search is eventually consistent. If the GUI supplied a
    // validated magnet, preserve that exact release instead of substituting
    // another result with the same title or size.
    if (!/non ha restituito la release selezionata/.test(error?.message || "")) throw error;
    const ensured = await ensureArrEntity(route, mediaType, input.identity);
    const direct = await enqueueDirectArrTorrent({
      magnet: input.magnet,
      name: input.release?.title || input.name || input.identity.title || "manual-arr-intake",
      category: mediaType === "tv" ? "sonarr" : "radarr",
      mediaType,
      tmdbId: String(input.identity.tmdbId || ""),
    });
    return {
      mediaType,
      endpoint: "arr-bridge:/api/v2/torrents/add",
      searchEndpoint: "",
      arrEntityCreated: ensured.created,
      handoff: "direct-bridge",
      response: direct,
    };
  }
  const { candidate, searchEndpoint, created } = found;
  const endpoint = `${normaliseBaseUrl(route.baseUrl)}/api/v3/release`;
  const response = await fetch(endpoint, {
    method: "POST",
    headers: apiHeaders(route.apiKey),
    body: JSON.stringify(candidate),
  });
  const body = await readJson(response, `${route.name} manual grab`);
  return { mediaType, endpoint, searchEndpoint, arrEntityCreated: created, handoff: "arr-release", response: body };
}
