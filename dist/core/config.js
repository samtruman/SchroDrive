"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.config = void 0;
exports.isProviderReconciliationAutoEnabled = isProviderReconciliationAutoEnabled;
exports.requireEnv = requireEnv;
exports.providersSet = providersSet;
const path_1 = __importDefault(require("path"));
const utils_1 = require("./utils");
const configApi_1 = require("./configApi");
(0, configApi_1.loadPersistedConfigIntoRuntimeEnv)();
const persistedTmdbApiKey = (0, configApi_1.getPersistedEnvValue)("TMDB_API_KEY");
const persistedSeerrUrl = (0, configApi_1.getPersistedEnvValue)("SEERR_URL");
const persistedSeerrApiKey = (0, configApi_1.getPersistedEnvValue)("SEERR_API_KEY");
const persistedSeerrAuth = (0, configApi_1.getPersistedEnvValue)("SEERR_AUTH");
const persistedPlexUrl = (0, configApi_1.getPersistedEnvValue)("PLEX_URL");
const persistedPlexToken = (0, configApi_1.getPersistedEnvValue)("PLEX_TOKEN");
const persistedPlexMountDir = (0, configApi_1.getPersistedEnvValue)("PLEX_MOUNT_DIR");
const persistedJellyfinUrl = (0, configApi_1.getPersistedEnvValue)("JELLYFIN_URL");
const persistedJellyfinApiKey = (0, configApi_1.getPersistedEnvValue)("JELLYFIN_API_KEY");
const persistedJellyfinUserId = (0, configApi_1.getPersistedEnvValue)("JELLYFIN_USER_ID");
const persistedOrganizerGroupVersions = (0, configApi_1.getPersistedEnvValue)("ORGANIZER_GROUP_VERSIONS");
const persistedRdAccessToken = (0, configApi_1.getPersistedEnvValue)("RD_ACCESS_TOKEN");
const persistedRdWebdavUrl = (0, configApi_1.getPersistedEnvValue)("RD_WEBDAV_URL");
const persistedRdWebdavUsername = (0, configApi_1.getPersistedEnvValue)("RD_WEBDAV_USERNAME");
const persistedRdWebdavPassword = (0, configApi_1.getPersistedEnvValue)("RD_WEBDAV_PASSWORD");
const persistedAllDebridApiKey = (0, configApi_1.getPersistedEnvValue)("ALLDEBRID_API_KEY");
const persistedAllDebridWebdavUrl = (0, configApi_1.getPersistedEnvValue)("ALLDEBRID_WEBDAV_URL");
const persistedAllDebridWebdavUsername = (0, configApi_1.getPersistedEnvValue)("ALLDEBRID_WEBDAV_USERNAME");
const persistedAllDebridWebdavPassword = (0, configApi_1.getPersistedEnvValue)("ALLDEBRID_WEBDAV_PASSWORD");
const persistedPremiumizeApiKey = (0, configApi_1.getPersistedEnvValue)("PREMIUMIZE_API_KEY");
const persistedPremiumizeWebdavUrl = (0, configApi_1.getPersistedEnvValue)("PREMIUMIZE_WEBDAV_URL");
const persistedPremiumizeWebdavUsername = (0, configApi_1.getPersistedEnvValue)("PREMIUMIZE_WEBDAV_USERNAME");
const persistedPremiumizeWebdavPassword = (0, configApi_1.getPersistedEnvValue)("PREMIUMIZE_WEBDAV_PASSWORD");
const defaultMountBase = (process.env.MOUNT_BASE || (process.platform === 'darwin' ? "/Volumes/SchroDrive" : "/mnt/schrodrive"));
function isProviderReconciliationAutoEnabled(env = process.env) {
    const hasCompleteArrConfiguration = Boolean(env.PROVIDER_RECONCILIATION_RADARR_URL &&
        env.PROVIDER_RECONCILIATION_RADARR_API_KEY &&
        env.PROVIDER_RECONCILIATION_SONARR_URL &&
        env.PROVIDER_RECONCILIATION_SONARR_API_KEY);
    const explicitValue = env.PROVIDER_RECONCILIATION_ENABLED;
    if (explicitValue !== undefined && explicitValue !== '') {
        return String(explicitValue).toLowerCase() === 'true';
    }
    return hasCompleteArrConfiguration;
}
exports.config = {
    port: (0, utils_1.asNumber)(process.env.PORT, 8978),
    prowlarrUrl: process.env.PROWLARR_URL || "",
    prowlarrApiKey: process.env.PROWLARR_API_KEY || "",
    prowlarrCategories: (0, utils_1.splitCsv)(process.env.PROWLARR_CATEGORIES),
    prowlarrIndexerIds: (0, utils_1.splitCsv)(process.env.PROWLARR_INDEXER_IDS),
    prowlarrSearchLimit: (0, utils_1.asNumber)(process.env.PROWLARR_SEARCH_LIMIT, 100),
    prowlarrTimeoutMs: (0, utils_1.asNumber)(process.env.PROWLARR_TIMEOUT_MS, 120000),
    prowlarrRedirectMaxHops: (0, utils_1.asNumber)(process.env.PROWLARR_REDIRECT_MAX_HOPS, 5),
    // Jackett configuration
    jackettUrl: process.env.JACKETT_URL || "",
    jackettApiKey: process.env.JACKETT_API_KEY || "",
    jackettCategories: (0, utils_1.splitCsv)(process.env.JACKETT_CATEGORIES),
    jackettIndexerIds: (0, utils_1.splitCsv)(process.env.JACKETT_INDEXER_IDS),
    jackettSearchLimit: (0, utils_1.asNumber)(process.env.JACKETT_SEARCH_LIMIT, 100),
    jackettTimeoutMs: (0, utils_1.asNumber)(process.env.JACKETT_TIMEOUT_MS, 120000),
    jackettRedirectMaxHops: (0, utils_1.asNumber)(process.env.JACKETT_REDIRECT_MAX_HOPS, 5),
    // Indexer selection: "prowlarr" | "jackett" | "auto" (auto tries jackett first if configured, then prowlarr)
    indexerProvider: (process.env.INDEXER_PROVIDER || "auto"),
    torboxApiKey: process.env.TORBOX_API_KEY || "",
    torboxBaseUrl: process.env.TORBOX_BASE_URL || "https://api.torbox.app",
    overseerrAuth: (0, configApi_1.resolveRuntimeOrPersistedValue)(process.env.SEERR_AUTH || process.env.OVERSEERR_AUTH || process.env.JELLYSEERR_AUTH, persistedSeerrAuth),
    // Seerr / Overseerr / Jellyseerr API (poller) configuration
    // Seerr is the merged successor to Overseerr + Jellyseerr — all three share the same API.
    // Priority: SEERR_* > OVERSEERR_* > JELLYSEERR_* (all are supported for backward compatibility)
    overseerrUrl: (0, configApi_1.resolveRuntimeOrPersistedValue)(process.env.SEERR_URL || process.env.OVERSEERR_URL || process.env.JELLYSEERR_URL, persistedSeerrUrl),
    overseerrApiKey: (0, configApi_1.resolveRuntimeOrPersistedValue)(process.env.SEERR_API_KEY || process.env.OVERSEERR_API_KEY || process.env.JELLYSEERR_API_KEY, persistedSeerrApiKey),
    // Real requests remain disabled until an explicitly controlled future milestone.
    acquisitionRequestsEnabled: (0, utils_1.asBool)(process.env.ACQUISITION_REQUESTS_ENABLED, false),
    pollIntervalSeconds: (0, utils_1.asNumber)(process.env.POLL_INTERVAL_S, 30),
    // Runtime toggles
    runWebhook: (0, utils_1.asBool)(process.env.RUN_WEBHOOK, true),
    runPoller: (0, utils_1.asBool)(process.env.RUN_POLLER),
    // Auto-update
    autoUpdateEnabled: (0, utils_1.asBool)(process.env.AUTO_UPDATE_ENABLED),
    autoUpdateIntervalSeconds: (0, utils_1.asNumber)(process.env.AUTO_UPDATE_INTERVAL_S, 3600),
    autoUpdateStrategy: (process.env.AUTO_UPDATE_STRATEGY || "exit"),
    repoOwner: process.env.REPO_OWNER || "moderniselife",
    repoName: process.env.REPO_NAME || "SchroDrive",
    // Providers
    providers: (0, utils_1.splitCsv)(process.env.PROVIDERS || "torbox,realdebrid", { lowerCase: true }),
    // Add strategy: 'all' (add to all providers for redundancy), 'failover' (try first, fallback on failure), 'single' (first only)
    addStrategy: (process.env.ADD_STRATEGY || "all"),
    // Real-Debrid API
    rdApiBase: process.env.RD_API_BASE || "https://api.real-debrid.com/rest/1.0",
    rdAccessToken: (0, configApi_1.resolveRuntimeOrPersistedValue)(process.env.RD_ACCESS_TOKEN, persistedRdAccessToken),
    // Real-Debrid WebDAV
    rdWebdavUrl: (0, configApi_1.resolveRuntimeOrPersistedValue)(process.env.RD_WEBDAV_URL, persistedRdWebdavUrl) || "https://dav.real-debrid.com",
    rdWebdavUsername: (0, configApi_1.resolveRuntimeOrPersistedValue)(process.env.RD_WEBDAV_USERNAME, persistedRdWebdavUsername),
    rdWebdavPassword: (0, configApi_1.resolveRuntimeOrPersistedValue)(process.env.RD_WEBDAV_PASSWORD, persistedRdWebdavPassword),
    // TorBox WebDAV
    torboxWebdavUrl: process.env.TORBOX_WEBDAV_URL || "https://webdav.torbox.app",
    torboxWebdavUsername: process.env.TORBOX_WEBDAV_USERNAME || "",
    torboxWebdavPassword: process.env.TORBOX_WEBDAV_PASSWORD || "",
    // AllDebrid API
    alldebridApiKey: (0, configApi_1.resolveRuntimeOrPersistedValue)(process.env.ALLDEBRID_API_KEY || process.env.AD_API_KEY, persistedAllDebridApiKey),
    alldebridApiBase: process.env.ALLDEBRID_API_BASE || "https://api.alldebrid.com/v4",
    alldebridAgent: process.env.ALLDEBRID_AGENT || "schrodrive",
    // Provider reconciliation starts automatically when both Arr integrations
    // are configured. An explicit true/false remains an override.
    providerReconciliationEnabled: isProviderReconciliationAutoEnabled(),
    providerReconciliationRecentIntervalMs: Number(process.env.PROVIDER_RECONCILIATION_RECENT_INTERVAL_MS || 900000),
    providerReconciliationFullIntervalMs: Number(process.env.PROVIDER_RECONCILIATION_FULL_INTERVAL_MS || 21600000),
    providerReconciliationRecentLimit: Number(process.env.PROVIDER_RECONCILIATION_RECENT_LIMIT || 30),
    providerReconciliationRunFullOnStart: String(process.env.PROVIDER_RECONCILIATION_RUN_FULL_ON_START ?? "true").toLowerCase() !== "false",
    providerReconciliationDryRun: String(process.env.PROVIDER_RECONCILIATION_DRY_RUN ?? "false").toLowerCase() === "true",
    providerReconciliationRadarrUrl: process.env.PROVIDER_RECONCILIATION_RADARR_URL || "",
    providerReconciliationRadarrApiKey: process.env.PROVIDER_RECONCILIATION_RADARR_API_KEY || "",
    providerReconciliationSonarrUrl: process.env.PROVIDER_RECONCILIATION_SONARR_URL || "",
    providerReconciliationSonarrApiKey: process.env.PROVIDER_RECONCILIATION_SONARR_API_KEY || "",
    providerReconciliationMountBase: process.env.PROVIDER_RECONCILIATION_MOUNT_BASE || "/mnt/schrodrive",
    providerReconciliationMountReadyPollMs: Number(process.env.PROVIDER_RECONCILIATION_MOUNT_READY_POLL_MS || 500),
    providerReconciliationMountReadyTimeoutMs: Number(process.env.PROVIDER_RECONCILIATION_MOUNT_READY_TIMEOUT_MS || 30000),
    organizerReconciliationDelayMs: Number(process.env.ORGANIZER_RECONCILIATION_DELAY_MS || 1800000),
    providerReconciliationMoviesLibraryPath: process.env.PROVIDER_RECONCILIATION_MOVIES_LIBRARY_PATH || "",
    providerReconciliationShowsLibraryPath: process.env.PROVIDER_RECONCILIATION_SHOWS_LIBRARY_PATH || "",
    // AllDebrid WebDAV (if supported)
    alldebridWebdavUrl: (0, configApi_1.resolveRuntimeOrPersistedValue)(process.env.ALLDEBRID_WEBDAV_URL || process.env.AD_WEBDAV_URL, persistedAllDebridWebdavUrl),
    alldebridWebdavUsername: (0, configApi_1.resolveRuntimeOrPersistedValue)(process.env.ALLDEBRID_WEBDAV_USERNAME || process.env.AD_WEBDAV_USERNAME, persistedAllDebridWebdavUsername),
    alldebridWebdavPassword: (0, configApi_1.resolveRuntimeOrPersistedValue)(process.env.ALLDEBRID_WEBDAV_PASSWORD || process.env.AD_WEBDAV_PASSWORD, persistedAllDebridWebdavPassword),
    // Premiumize API
    premiumizeApiKey: (0, configApi_1.resolveRuntimeOrPersistedValue)(process.env.PREMIUMIZE_API_KEY || process.env.PM_API_KEY, persistedPremiumizeApiKey),
    premiumizeApiBase: process.env.PREMIUMIZE_API_BASE || "https://www.premiumize.me/api",
    // Premiumize WebDAV
    premiumizeWebdavUrl: (0, configApi_1.resolveRuntimeOrPersistedValue)(process.env.PREMIUMIZE_WEBDAV_URL || process.env.PM_WEBDAV_URL, persistedPremiumizeWebdavUrl) || "https://webdav.premiumize.me",
    premiumizeWebdavUsername: (0, configApi_1.resolveRuntimeOrPersistedValue)(process.env.PREMIUMIZE_WEBDAV_USERNAME || process.env.PM_WEBDAV_USERNAME, persistedPremiumizeWebdavUsername),
    premiumizeWebdavPassword: (0, configApi_1.resolveRuntimeOrPersistedValue)(process.env.PREMIUMIZE_WEBDAV_PASSWORD || process.env.PM_WEBDAV_PASSWORD, persistedPremiumizeWebdavPassword),
    // --- Download Token Rotation (Zurg-style 503 bypass) ---
    rdDownloadTokens: (0, utils_1.splitCsv)(process.env.RD_DOWNLOAD_TOKENS),
    torboxDownloadTokens: (0, utils_1.splitCsv)(process.env.TORBOX_DOWNLOAD_TOKENS),
    alldebridDownloadTokens: (0, utils_1.splitCsv)(process.env.AD_DOWNLOAD_TOKENS),
    premiumizeDownloadTokens: (0, utils_1.splitCsv)(process.env.PM_DOWNLOAD_TOKENS),
    // Debrid-Link API
    debridlinkApiKey: process.env.DEBRIDLINK_API_KEY || "",
    debridlinkApiBase: process.env.DEBRIDLINK_API_BASE || "https://debrid-link.com/api/v2",
    // Debrid-Link WebDAV
    debridlinkWebdavUrl: process.env.DEBRIDLINK_WEBDAV_URL || "https://webdav.debrid.link",
    debridlinkWebdavUsername: process.env.DEBRIDLINK_WEBDAV_USERNAME || "",
    debridlinkWebdavPassword: process.env.DEBRIDLINK_WEBDAV_PASSWORD || "",
    debridlinkDownloadTokens: (0, utils_1.splitCsv)(process.env.DL_DOWNLOAD_TOKENS),
    // Deepbrid API
    deepbridApiKey: process.env.DEEPBRID_API_KEY || "",
    deepbridApiBase: process.env.DEEPBRID_API_BASE || "https://www.deepbrid.com/api",
    // Deepbrid WebDAV
    deepbridWebdavUrl: process.env.DEEPBRID_WEBDAV_URL || "",
    deepbridWebdavUsername: process.env.DEEPBRID_WEBDAV_USERNAME || "",
    deepbridWebdavPassword: process.env.DEEPBRID_WEBDAV_PASSWORD || "",
    deepbridDownloadTokens: (0, utils_1.splitCsv)(process.env.DB_DOWNLOAD_TOKENS),
    // Offcloud API
    offcloudApiKey: process.env.OFFCLOUD_API_KEY || "",
    offcloudApiBase: process.env.OFFCLOUD_API_BASE || "https://offcloud.com/api",
    offcloudWebdavUrl: process.env.OFFCLOUD_WEBDAV_URL || "",
    offcloudWebdavUsername: process.env.OFFCLOUD_WEBDAV_USERNAME || "",
    offcloudWebdavPassword: process.env.OFFCLOUD_WEBDAV_PASSWORD || "",
    offcloudDownloadTokens: (0, utils_1.splitCsv)(process.env.OC_DOWNLOAD_TOKENS),
    // Put.io API
    putioOauthToken: process.env.PUTIO_OAUTH_TOKEN || "",
    putioApiBase: process.env.PUTIO_API_BASE || "https://api.put.io/v2",
    putioWebdavUrl: process.env.PUTIO_WEBDAV_URL || "https://webdav.put.io",
    putioWebdavUsername: process.env.PUTIO_WEBDAV_USERNAME || "",
    putioWebdavPassword: process.env.PUTIO_WEBDAV_PASSWORD || "",
    putioDownloadTokens: (0, utils_1.splitCsv)(process.env.PUTIO_DOWNLOAD_TOKENS),
    // Mega-Debrid API
    megadebridApiKey: process.env.MEGADEBRID_API_KEY || "",
    megadebridApiBase: process.env.MEGADEBRID_API_BASE || "https://www.mega-debrid.eu",
    megadebridDownloadTokens: (0, utils_1.splitCsv)(process.env.MD_DOWNLOAD_TOKENS),
    // Seedr API
    seedrApiKey: process.env.SEEDR_API_KEY || "",
    seedrApiBase: process.env.SEEDR_API_BASE || "https://www.seedr.cc/rest",
    seedrWebdavUrl: process.env.SEEDR_WEBDAV_URL || "https://dav.seedr.cc",
    seedrWebdavUsername: process.env.SEEDR_WEBDAV_USERNAME || "",
    seedrWebdavPassword: process.env.SEEDR_WEBDAV_PASSWORD || "",
    seedrDownloadTokens: (0, utils_1.splitCsv)(process.env.SEEDR_DOWNLOAD_TOKENS),
    // PikPak API
    pikpakUsername: process.env.PIKPAK_USERNAME || "",
    pikpakPassword: process.env.PIKPAK_PASSWORD || "",
    pikpakApiBase: process.env.PIKPAK_API_BASE || "https://api-drive.mypikpak.com",
    pikpakWebdavUrl: process.env.PIKPAK_WEBDAV_URL || "",
    pikpakWebdavUsername: process.env.PIKPAK_WEBDAV_USERNAME || "",
    pikpakWebdavPassword: process.env.PIKPAK_WEBDAV_PASSWORD || "",
    pikpakDownloadTokens: (0, utils_1.splitCsv)(process.env.PIKPAK_DOWNLOAD_TOKENS),
    tokenResetTimezone: process.env.TOKEN_RESET_TIMEZONE || 'Australia/Sydney',
    // Mount settings
    mountBase: defaultMountBase,
    // Path prefix visible inside the Arr containers. It may differ from the
    // SchroDrive mount namespace when the containers use a remote path mapping.
    arrMountBase: process.env.ARR_MOUNT_BASE || defaultMountBase,
    rclonePath: process.env.RCLONE_PATH || "rclone",
    // An explicit MOUNT_OPTIONS value is a complete rclone override. When it is
    // absent, mount.ts composes its arguments from the individual MOUNT_* values.
    mountOptions: process.env.MOUNT_OPTIONS || "",
    mountRcloneRcPort: (0, utils_1.asNumber)(process.env.MOUNT_RCLONE_RC_PORT, 0),
    // Mount permissions/ownership
    mountAllowOther: (0, utils_1.asBool)(process.env.MOUNT_ALLOW_OTHER, true),
    mountUid: (() => {
        const v = process.env.MOUNT_UID || process.env.PUID || "";
        return v ? Number(v) : undefined;
    })(),
    mountGid: (() => {
        const v = process.env.MOUNT_GID || process.env.PGID || "";
        return v ? Number(v) : undefined;
    })(),
    mountDirPerms: process.env.MOUNT_DIR_PERMS || "",
    mountFilePerms: process.env.MOUNT_FILE_PERMS || "",
    // Startup readiness gate: do not start organizer/reconciliation until the
    // configured provider mounts are real, readable mountpoints.
    startupMountReadyTimeoutMs: (0, utils_1.asNumber)(process.env.STARTUP_MOUNT_READY_TIMEOUT_MS, 120000),
    startupMountReadyPollMs: (0, utils_1.asNumber)(process.env.STARTUP_MOUNT_READY_POLL_MS, 1000),
    // Mount cache flags (individually configurable)
    mountDirCacheTime: process.env.MOUNT_DIR_CACHE_TIME || "12h",
    mountVfsCacheMode: process.env.MOUNT_VFS_CACHE_MODE || "full",
    mountPollInterval: process.env.MOUNT_POLL_INTERVAL || "0",
    mountBufferSize: process.env.MOUNT_BUFFER_SIZE || "64M",
    mountVfsReadChunkSize: process.env.MOUNT_VFS_READ_CHUNK_SIZE || "",
    mountVfsReadChunkSizeLimit: process.env.MOUNT_VFS_READ_CHUNK_SIZE_LIMIT || "",
    mountVfsCacheMaxAge: process.env.MOUNT_VFS_CACHE_MAX_AGE || "",
    mountVfsCacheMaxSize: process.env.MOUNT_VFS_CACHE_MAX_SIZE || "",
    // Dead scanner
    deadScanIntervalSeconds: (0, utils_1.asNumber)(process.env.DEAD_SCAN_INTERVAL_S, 600),
    deadIdleMinutes: (0, utils_1.asNumber)(process.env.DEAD_IDLE_MIN, 120),
    // Runtime toggles for additional services
    runMount: (0, utils_1.asBool)(process.env.RUN_MOUNT),
    runDeadScanner: (0, utils_1.asBool)(process.env.RUN_DEAD_SCANNER),
    runDeadScannerWatch: (0, utils_1.asBool)(process.env.RUN_DEAD_SCANNER_WATCH),
    // Organiser (symlinked view)
    // The Settings UI persists this value in .env. Docker may still provide an
    // empty TMDB_API_KEY placeholder, so use the persisted value only when the
    // runtime environment does not contain a non-empty value.
    tmdbApiKey: (0, configApi_1.resolveRuntimeOrPersistedValue)(process.env.TMDB_API_KEY, persistedTmdbApiKey),
    organizedBase: process.env.ORGANIZED_BASE || `${defaultMountBase}/organized`,
    organizerMode: (process.env.ORGANIZER_MODE || "symlink"),
    organizerGroupVersions: (0, utils_1.asBool)((0, configApi_1.resolveRuntimeOrPersistedValue)(process.env.ORGANIZER_GROUP_VERSIONS, persistedOrganizerGroupVersions), true),
    runOrganizerWatch: (0, utils_1.asBool)(process.env.RUN_ORGANIZER_WATCH),
    orgScanIntervalSeconds: (0, utils_1.asNumber)(process.env.ORG_SCAN_INTERVAL_S, 300),
    // --- Media Server Integration ---
    // Plex
    plexUrl: (0, configApi_1.resolveRuntimeOrPersistedValue)(process.env.PLEX_URL || process.env.PLEX_ADDRESS, persistedPlexUrl),
    plexToken: (0, configApi_1.resolveRuntimeOrPersistedValue)(process.env.PLEX_TOKEN, persistedPlexToken),
    plexMountDir: (0, configApi_1.resolveRuntimeOrPersistedValue)(process.env.PLEX_MOUNT_DIR, persistedPlexMountDir),
    refreshPlexOnAdd: (0, utils_1.asBool)(process.env.REFRESH_PLEX_ON_ADD, true),
    // Jellyfin
    jellyfinUrl: (0, configApi_1.resolveRuntimeOrPersistedValue)(process.env.JELLYFIN_URL || process.env.JF_ADDRESS, persistedJellyfinUrl),
    jellyfinApiKey: (0, configApi_1.resolveRuntimeOrPersistedValue)(process.env.JELLYFIN_API_KEY || process.env.JF_API_KEY, persistedJellyfinApiKey),
    jellyfinUserId: (0, configApi_1.resolveRuntimeOrPersistedValue)(process.env.JELLYFIN_USER_ID, persistedJellyfinUserId),
    refreshJellyfinOnAdd: (0, utils_1.asBool)(process.env.REFRESH_JELLYFIN_ON_ADD, true),
    // Emby
    embyUrl: process.env.EMBY_URL || "",
    embyApiKey: process.env.EMBY_API_KEY || "",
    embyUserId: process.env.EMBY_USER_ID || "",
    // Watchlist poller
    runWatchlistPoller: (0, utils_1.asBool)(process.env.RUN_WATCHLIST_POLLER),
    watchlistPollIntervalSeconds: (0, utils_1.asNumber)(process.env.WATCHLIST_POLL_INTERVAL_S, 60),
    // Refresh library after adding content
    refreshLibraryOnAdd: (0, utils_1.asBool)(process.env.REFRESH_LIBRARY_ON_ADD, true),
    // --- WebDAV Bridge (API-to-filesystem translation) ---
    webdavBridgeEnabled: (0, utils_1.asBool)(process.env.WEBDAV_BRIDGE_ENABLED, true),
    webdavBridgePortRD: (0, utils_1.asNumber)(process.env.WEBDAV_BRIDGE_PORT_RD, 9115),
    webdavBridgePortTB: (0, utils_1.asNumber)(process.env.WEBDAV_BRIDGE_PORT_TB, 9116),
    webdavBridgePortAD: (0, utils_1.asNumber)(process.env.WEBDAV_BRIDGE_PORT_AD, 9117),
    webdavBridgePortPM: (0, utils_1.asNumber)(process.env.WEBDAV_BRIDGE_PORT_PM, 9118),
    webdavBridgePortDL: (0, utils_1.asNumber)(process.env.WEBDAV_BRIDGE_PORT_DL, 9119),
    webdavBridgePortDB: (0, utils_1.asNumber)(process.env.WEBDAV_BRIDGE_PORT_DB, 9122),
    webdavBridgePortOC: (0, utils_1.asNumber)(process.env.WEBDAV_BRIDGE_PORT_OC, 9123),
    webdavBridgePortPUTIO: (0, utils_1.asNumber)(process.env.WEBDAV_BRIDGE_PORT_PUTIO, 9124),
    webdavBridgePortMD: (0, utils_1.asNumber)(process.env.WEBDAV_BRIDGE_PORT_MD, 9125),
    webdavBridgePortSEEDR: (0, utils_1.asNumber)(process.env.WEBDAV_BRIDGE_PORT_SEEDR, 9126),
    webdavBridgePortPIKPAK: (0, utils_1.asNumber)(process.env.WEBDAV_BRIDGE_PORT_PIKPAK, 9127),
    webdavCacheTtlS: (0, utils_1.asNumber)(process.env.WEBDAV_CACHE_TTL_S, 30),
    webdavDownloadCacheTtlS: (0, utils_1.asNumber)(process.env.WEBDAV_DOWNLOAD_CACHE_TTL_S, 14400),
    // --- Trakt Integration ---
    traktClientId: process.env.TRAKT_CLIENT_ID || "",
    traktClientSecret: process.env.TRAKT_CLIENT_SECRET || "",
    traktAccessToken: process.env.TRAKT_ACCESS_TOKEN || "",
    traktRefreshToken: process.env.TRAKT_REFRESH_TOKEN || "",
    traktUsername: process.env.TRAKT_USERNAME || "",
    // --- Mdblist Integration ---
    mdblistApiKey: process.env.MDBLIST_API_KEY || "",
    mdblistListIds: (process.env.MDBLIST_LIST_IDS || "").split(",").map(s => s.trim()).filter(Boolean),
    // --- Listrr Integration ---
    listrrApiKey: process.env.LISTRR_API_KEY || "",
    // --- Stremio Addon Scrapers ---
    // Scraper mode: 'merge' (combine with indexer results), 'fallback' (only when indexer returns 0)
    scraperMode: (process.env.SCRAPER_MODE || "merge"),
    // Torrentio
    torrentioUrl: process.env.TORRENTIO_URL || "https://torrentio.strem.fun",
    torrentioConfig: process.env.TORRENTIO_CONFIG || "",
    // Auto-enable Torrentio when the Stremio addon is active (free public source)
    torrentioEnabled: process.env.TORRENTIO_ENABLED !== undefined
        ? String(process.env.TORRENTIO_ENABLED).toLowerCase() === "true"
        : String(process.env.STREMIO_ADDON_ENABLED ?? "false").toLowerCase() === "true",
    // Comet
    cometUrl: process.env.COMET_URL || "",
    cometConfig: process.env.COMET_CONFIG || "",
    cometEnabled: String(process.env.COMET_ENABLED ?? "false").toLowerCase() === "true",
    // Zilean (DMM hashlists)
    zileanUrl: process.env.ZILEAN_URL || "https://zilean.elfhosted.com",
    zileanEnabled: String(process.env.ZILEAN_ENABLED ?? "false").toLowerCase() === "true",
    // Mediafusion
    mediafusionUrl: process.env.MEDIAFUSION_URL || "https://mediafusion.elfhosted.com",
    mediafusionConfig: process.env.MEDIAFUSION_CONFIG || "",
    mediafusionEnabled: String(process.env.MEDIAFUSION_ENABLED ?? "false").toLowerCase() === "true",
    // --- *arr Bridge (fake qBittorrent API for Radarr/Sonarr) ---
    arrBridgeEnabled: String(process.env.ARR_BRIDGE_ENABLED ?? "false").toLowerCase() === "true",
    arrBridgePort: Number(process.env.ARR_BRIDGE_PORT || 8282),
    // Optional staging path visible to Radarr/Sonarr. The default preserves the
    // historical path under MOUNT_BASE.
    arrDownloadsPath: process.env.ARR_DOWNLOADS_PATH || "",
    // --- Stremio Addon Server (expose SchröDrive as an addon) ---
    stremioAddonEnabled: String(process.env.STREMIO_ADDON_ENABLED ?? "false").toLowerCase() === "true",
    stremioAddonPort: Number(process.env.STREMIO_ADDON_PORT || 7000),
    // --- Torrent Repair ---
    enableRepair: String(process.env.ENABLE_REPAIR ?? "true").toLowerCase() !== "false",
    repairMaxAttempts: Number(process.env.REPAIR_MAX_ATTEMPTS || 3),
    // Pre-emptive repair: detect stalling torrents before they die
    preemptiveRepairEnabled: String(process.env.PREEMPTIVE_REPAIR ?? "true").toLowerCase() !== "false",
    preemptiveRepairStallMinutes: Number(process.env.PREEMPTIVE_REPAIR_STALL_MIN || 30),
    // --- Data Directory & Database ---
    dataDir: process.env.DATA_DIR || './data',
    magnetBackupEnabled: (0, utils_1.asBool)(process.env.MAGNET_BACKUP_ENABLED, false),
    magnetBackupSchedule: process.env.MAGNET_BACKUP_SCHEDULE || "0 3 * * *",
    magnetBackupTimezone: process.env.MAGNET_BACKUP_TIMEZONE || "Europe/Rome",
    magnetBackupDailyRetention: (0, utils_1.asNumber)(process.env.MAGNET_BACKUP_DAILY_RETENTION, 90),
    magnetBackupMonthlyRetention: (0, utils_1.asNumber)(process.env.MAGNET_BACKUP_MONTHLY_RETENTION, 24),
    dbPath: process.env.DB_PATH || path_1.default.join(process.env.DATA_DIR || './data', 'schrodrive.db'),
    // =========================================================================
    // Cloud Storage Mounts
    // =========================================================================
    /** Enable cloud storage mounting via rclone (Mega, Dropbox, GDrive, OneDrive). */
    cloudMountsEnabled: String(process.env.CLOUD_MOUNTS_ENABLED ?? 'false').toLowerCase() === 'true',
    /** Mount cloud storage as read-only (default: true — safer). */
    cloudMountReadOnly: String(process.env.CLOUD_MOUNT_READ_ONLY ?? 'true').toLowerCase() !== 'false',
    // MEGA (fully headless — email + password, no OAuth)
    megaEmail: process.env.MEGA_EMAIL || '',
    megaPassword: process.env.MEGA_PASSWORD || '',
    // Dropbox (OAuth — needs pre-generated token via `rclone authorize "dropbox"`)
    dropboxToken: process.env.DROPBOX_TOKEN || '',
    dropboxClientId: process.env.DROPBOX_CLIENT_ID || '',
    dropboxClientSecret: process.env.DROPBOX_CLIENT_SECRET || '',
    // Google Drive (service account recommended for headless)
    gdriveServiceAccountFile: process.env.GDRIVE_SERVICE_ACCOUNT_FILE || '',
    gdriveToken: process.env.GDRIVE_TOKEN || '',
    gdriveRootFolderId: process.env.GDRIVE_ROOT_FOLDER_ID || '',
    // OneDrive (OAuth — needs pre-generated token via `rclone authorize "onedrive"`)
    onedriveToken: process.env.ONEDRIVE_TOKEN || '',
    onedriveDriveId: process.env.ONEDRIVE_DRIVE_ID || '',
    onedriveDriveType: process.env.ONEDRIVE_DRIVE_TYPE || 'personal',
    // =========================================================================
    // Cloud Link Manager — Public Shared Folder Mounting
    // =========================================================================
    /** Enable the Cloud Link Manager (mounts public shared folder links). */
    cloudLinksEnabled: String(process.env.CLOUD_LINKS_ENABLED ?? 'false').toLowerCase() === 'true',
    /** Path to JSON file containing cloud link configurations. */
    cloudLinksFile: process.env.CLOUD_LINKS_FILE || '/config/cloud_links.json',
    /** Inline JSON array of cloud link configs (fallback if file not found). */
    cloudLinksJson: process.env.CLOUD_LINKS || '',
    /** Google Drive API key (for public folder access — no OAuth needed). */
    gdriveApiKey: process.env.GDRIVE_API_KEY || '',
    /** Port for the Cloud Links WebDAV bridge. */
    cloudLinksBridgePort: Number(process.env.CLOUD_LINKS_PORT || 9121),
    // =========================================================================
    // External WebDAV Mounts — Mount third-party WebDAV servers
    // =========================================================================
    /** Enable external WebDAV mounting via rclone. */
    webdavMountsEnabled: String(process.env.WEBDAV_MOUNTS_ENABLED ?? 'false').toLowerCase() === 'true',
    /** Path to JSON file containing WebDAV mount configurations. */
    webdavMountsFile: process.env.WEBDAV_MOUNTS_FILE || '/config/webdav.json',
    /** Inline JSON array of WebDAV mount configs (fallback if file not found). */
    webdavMountsJson: process.env.WEBDAV_MOUNTS || '',
};
function requireEnv(...keys) {
    const missing = keys.filter((k) => !String(exports.config[k] || "").trim());
    if (missing.length) {
        throw new Error(`Missing required configuration: ${missing.join(", ")}. Set environment variables accordingly.`);
    }
}
function providersSet() {
    return new Set((exports.config.providers || []).map((s) => s.toLowerCase()));
}
