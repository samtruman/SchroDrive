"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.arrImportTargetForCategory = arrImportTargetForCategory;
exports.getArrCommand = getArrCommand;
exports.requestArrDownloadedScan = requestArrDownloadedScan;
const config_1 = require("../core/config");
const providerReconciliation_1 = require("./providerReconciliation");
/**
 * Resolve the Arr instance from the qBittorrent category assigned by Arr.
 * Custom categories are deliberately not guessed: sending a movie to Sonarr
 * (or a series to Radarr) is worse than deferring the notification.
 */
function arrImportTargetForCategory(category) {
    const value = category.trim().toLowerCase();
    if (["radarr", "radarr-movies", "movies", "movie"].includes(value))
        return "radarr";
    if (["sonarr", "sonarr-tv", "shows", "series", "tv"].includes(value))
        return "sonarr";
    return undefined;
}
function routeFor(target) {
    if (target === "radarr") {
        return {
            kind: "radarr",
            baseUrl: config_1.config.providerReconciliationRadarrUrl,
            apiKey: config_1.config.providerReconciliationRadarrApiKey,
        };
    }
    return {
        kind: "sonarr",
        baseUrl: config_1.config.providerReconciliationSonarrUrl,
        apiKey: config_1.config.providerReconciliationSonarrApiKey,
    };
}
const arrClient = new providerReconciliation_1.HttpArrClient();
function eventFor(target, contentPath) {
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
async function getArrCommand(target, commandId) {
    return arrClient.getCommand(routeFor(target), commandId);
}
/** Ask Arr to scan/import one completed qBittorrent content path. */
async function requestArrDownloadedScan(target, contentPath) {
    const route = routeFor(target);
    if (!route.baseUrl || !route.apiKey) {
        throw new Error(`${target} API is not configured for targeted import`);
    }
    if (!contentPath || !contentPath.startsWith("/")) {
        throw new Error("Arr targeted import requires an absolute content path");
    }
    return arrClient.submitScan(route, eventFor(target, contentPath));
}
