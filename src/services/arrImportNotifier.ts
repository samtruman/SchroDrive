import { config } from "../core/config";
import { HttpArrClient, type ArrRoute, type DirectFileEvent } from "./providerReconciliation";

export type ArrImportTarget = "radarr" | "sonarr";

export type ArrImportCommand = {
  commandId: string;
  status: string;
  result?: string;
};

/**
 * Resolve the Arr instance from the qBittorrent category assigned by Arr.
 * Custom categories are deliberately not guessed: sending a movie to Sonarr
 * (or a series to Radarr) is worse than deferring the notification.
 */
export function arrImportTargetForCategory(category: string): ArrImportTarget | undefined {
  const value = category.trim().toLowerCase();
  if (["radarr", "radarr-movies", "movies", "movie"].includes(value)) return "radarr";
  if (["sonarr", "sonarr-tv", "shows", "series", "tv"].includes(value)) return "sonarr";
  return undefined;
}

function routeFor(target: ArrImportTarget): ArrRoute {
  if (target === "radarr") {
    return {
      kind: "radarr",
      baseUrl: config.providerReconciliationRadarrUrl,
      apiKey: config.providerReconciliationRadarrApiKey,
    };
  }
  return {
    kind: "sonarr",
    baseUrl: config.providerReconciliationSonarrUrl,
    apiKey: config.providerReconciliationSonarrApiKey,
  };
}

const arrClient = new HttpArrClient();

function eventFor(target: ArrImportTarget, contentPath: string): DirectFileEvent {
  return {
    provider: "arr-bridge",
    providerItemId: contentPath,
    action: "added",
    path: contentPath,
    tree: [],
    sourceCategory: target === "radarr" ? "Movies" : "Shows",
    observedAt: new Date().toISOString(),
    stableDedupeKey: `arr-bridge:${target}:${contentPath}`,
  };
}

/** Read the lifecycle state of a command previously submitted to Arr. */
export async function getArrCommand(
  target: ArrImportTarget,
  commandId: string,
): Promise<ArrImportCommand> {
  return arrClient.getCommand(routeFor(target), commandId);
}

/** Ask Arr to scan/import one completed qBittorrent content path. */
export async function requestArrDownloadedScan(
  target: ArrImportTarget,
  contentPath: string,
): Promise<ArrImportCommand> {
  const route = routeFor(target);
  if (!route.baseUrl || !route.apiKey) {
    throw new Error(`${target} API is not configured for targeted import`);
  }
  if (!contentPath || !contentPath.startsWith("/")) {
    throw new Error("Arr targeted import requires an absolute content path");
  }

  return arrClient.submitScan(route, eventFor(target, contentPath));
}
