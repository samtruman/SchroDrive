"use strict";
/**
 * SchroDrive — *arr Bridge (Fake qBittorrent API)
 *
 * Implements a subset of the qBittorrent Web API v2 so that Radarr/Sonarr
 * can use SchroDrive as a "download client". When Radarr/Sonarr send a
 * magnet link, we submit it to the configured debrid providers and create
 * symlinks when the files appear on the rclone FUSE mount.
 *
 * This replaces the need for external bridge tools like Decypharr or
 * RDT-Client — everything stays in the SchroDrive container.
 *
 * qBittorrent API v2 docs: https://github.com/qbittorrent/qBittorrent/wiki/WebUI-API-(qBittorrent-4.1)
 *
 * @module services/arrBridge
 */
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getDownloadsPath = getDownloadsPath;
exports.getArrVisibleMountPath = getArrVisibleMountPath;
exports.createStableSymlink = createStableSymlink;
exports.pollDebridStatus = pollDebridStatus;
exports.scanMountsForCompleted = scanMountsForCompleted;
exports.findBestMountMatch = findBestMountMatch;
exports.scanDirRecursive = scanDirRecursive;
exports.clearTrackedForTests = clearTrackedForTests;
exports.startArrBridge = startArrBridge;
exports.stopArrBridge = stopArrBridge;
const express_1 = __importDefault(require("express"));
const busboy_1 = __importDefault(require("busboy"));
const promises_1 = __importDefault(require("fs/promises"));
const path_1 = __importDefault(require("path"));
const config_1 = require("../core/config");
const db_1 = require("../core/db");
const providers_1 = require("../providers");
const utils_1 = require("../core/utils");
const arrBridgeStatus_1 = require("./arrBridgeStatus");
const arrImportNotifier_1 = require("./arrImportNotifier");
// ===========================================================================
// Constants
// ===========================================================================
const LOG_PREFIX = '[arr-bridge]';
const FAKE_QBIT_VERSION = '4.6.7';
const FAKE_WEBAPI_VERSION = '2.9.3';
/** How often to scan mount paths for completed files (ms). */
const MOUNT_SCAN_INTERVAL_MS = 10000;
/**
 * Bounded, per-submission provider reconciliation. This is intentionally not
 * a provider-wide inventory poll: only the provider IDs returned by the add
 * request are queried, and only for a finite window.
 */
const PROVIDER_STATUS_BACKOFF_MS = [30000, 60000, 120000, 300000, 600000];
// ===========================================================================
// State
// ===========================================================================
/** All tracked torrents, keyed by uppercase info hash. */
const tracked = new Map();
let trackedStateLoaded = false;
function persistTrackedTorrent(torrent) {
    try {
        (0, db_1.getDb)().prepare(`INSERT INTO arr_tracked_torrents (hash, state_json, updated_at)
      VALUES (?, ?, ?) ON CONFLICT(hash) DO UPDATE SET state_json=excluded.state_json, updated_at=excluded.updated_at`)
            .run(torrent.hash, JSON.stringify(torrent), Date.now());
    }
    catch (err) {
        console.warn(`${LOG_PREFIX} Could not persist tracked torrent ${torrent.hash.slice(0, 8)}: ${err?.message || String(err)}`);
    }
}
function removePersistedTorrent(hash) {
    try {
        (0, db_1.getDb)().prepare('DELETE FROM arr_tracked_torrents WHERE hash = ?').run(hash);
    }
    catch (err) {
        console.warn(`${LOG_PREFIX} Could not remove persisted torrent: ${err?.message || String(err)}`);
    }
}
function loadTrackedTorrents() {
    if (trackedStateLoaded)
        return;
    trackedStateLoaded = true;
    try {
        const rows = (0, db_1.getDb)().prepare('SELECT state_json FROM arr_tracked_torrents').all();
        for (const row of rows) {
            try {
                const torrent = JSON.parse(row.state_json);
                if (torrent?.hash && torrent?.magnet && torrent?.name)
                    tracked.set(torrent.hash.toUpperCase(), torrent);
            }
            catch { /* Ignore one malformed record and restore the rest. */ }
        }
        if (rows.length)
            console.log(`${LOG_PREFIX} Restored ${tracked.size} tracked torrent(s) from SQLite`);
    }
    catch (err) {
        console.warn(`${LOG_PREFIX} Could not restore tracked torrents: ${err?.message || String(err)}`);
    }
}
function stateFingerprint(torrent) {
    return `${torrent.state}|${torrent.progress}|${torrent.size}|${torrent.completionOn}|${torrent.mountScanned}|${torrent.mountDiscoveryEligible}|${torrent.contentPath}|${torrent.name}|${torrent.pollAttempts}|${torrent.providerStatusAttempts}|${torrent.providerStatusNextAttemptAt}|${torrent.providerStatusError}`;
}
/**
 * Notify the Arr client only after the provider-backed staging links exist.
 * This is an Arr API call, not a provider poll, and therefore does not add
 * traffic to AllDebrid. Failed notifications are retried with backoff.
 */
async function requestTargetedArrImport(torrent) {
    if (!torrent.arrImportEligible || !torrent.mountScanned || !torrent.contentPath || torrent.arrImportRequested)
        return;
    if (arrImportInFlight.has(torrent.hash))
        return;
    if (torrent.arrImportNextAttemptAt && Date.now() < torrent.arrImportNextAttemptAt)
        return;
    const target = (0, arrImportNotifier_1.arrImportTargetForCategory)(torrent.category);
    if (!target)
        return;
    arrImportInFlight.add(torrent.hash);
    torrent.arrImportAttempts = (torrent.arrImportAttempts || 0) + 1;
    persistTrackedTorrent(torrent);
    try {
        const command = await (0, arrImportNotifier_1.requestArrDownloadedScan)(target, torrent.contentPath);
        torrent.arrImportRequested = true;
        torrent.arrImportCommandId = command.commandId;
        torrent.arrImportError = undefined;
        torrent.arrImportNextAttemptAt = undefined;
        persistTrackedTorrent(torrent);
        console.log(`${LOG_PREFIX} ✅ ${target} targeted import queued for "${torrent.name}" (${command.commandId})`);
    }
    catch (error) {
        const attempts = torrent.arrImportAttempts || 1;
        torrent.arrImportError = error?.message || String(error);
        torrent.arrImportNextAttemptAt = Date.now() + Math.min(60000, 5000 * (2 ** Math.min(attempts - 1, 4)));
        persistTrackedTorrent(torrent);
        console.warn(`${LOG_PREFIX} Arr targeted import deferred for "${torrent.name}": ${torrent.arrImportError}`);
    }
    finally {
        arrImportInFlight.delete(torrent.hash);
    }
}
async function notifyPendingArrImports() {
    for (const torrent of tracked.values()) {
        await requestTargetedArrImport(torrent);
    }
}
/** Express server instance (last started, for backwards compat). */
let server = null;
/** All active servers keyed by port — supports parallel test runs that share module state. */
const servers = new Map();
/** Mount scanning interval handle. */
let mountScanner = null;
let arrImportNotifier = null;
const arrImportInFlight = new Set();
const providerStatusTimers = new Map();
function providerStatusKey(hash, provider) {
    return `${hash}:${provider}`;
}
function clearProviderStatusTimers() {
    for (const timer of providerStatusTimers.values())
        clearTimeout(timer);
    providerStatusTimers.clear();
}
// ===========================================================================
// Helpers
// ===========================================================================
/** Extracts the info hash from a magnet URI. */
function extractInfoHash(magnet) {
    const match = magnet.match(/urn:btih:([a-fA-F0-9]{40}|[a-zA-Z2-7]{32})/i);
    if (!match)
        return null;
    const raw = match[1];
    // Convert base32 to hex if needed — magnet spec allows 32-char base32
    if (raw.length === 32) {
        const hex = (0, utils_1.base32ToHex)(raw);
        return hex ?? raw.toUpperCase();
    }
    return raw.toUpperCase();
}
/** Extracts the display name from a magnet URI. */
function extractMagnetName(magnet) {
    const match = magnet.match(/[?&]dn=([^&]+)/i);
    if (match) {
        try {
            return decodeURIComponent(match[1].replace(/\+/g, ' '));
        }
        catch {
            return match[1];
        }
    }
    const hash = extractInfoHash(magnet);
    return hash ? `torrent-${hash.slice(0, 8)}` : 'unknown-torrent';
}
/** Returns the base download path for symlinks. */
function getDownloadsPath() {
    return config_1.config.arrDownloadsPath || path_1.default.join(config_1.config.mountBase, 'downloads');
}
/**
 * Maps a provider path from SchroDrive's mount namespace to the path visible
 * inside Radarr/Sonarr. When both containers use the same mount prefix the
 * original absolute path is retained.
 */
function getArrVisibleMountPath(filePath) {
    const relativePath = path_1.default.relative(config_1.config.mountBase, filePath);
    if (relativePath === '' || relativePath === '..' || relativePath.startsWith(`..${path_1.default.sep}`) || path_1.default.isAbsolute(relativePath)) {
        return filePath;
    }
    return path_1.default.join(config_1.config.arrMountBase, relativePath);
}
/** Ensures the downloads staging directory exists. */
async function ensureDownloadsDir() {
    const dir = getDownloadsPath();
    try {
        await promises_1.default.mkdir(dir, { recursive: true });
    }
    catch {
        // Already exists
    }
}
/**
 * Create a symlink whose target remains valid if *arr moves the link out of
 * the staging directory. The target is deliberately absolute: the existing
 * bridge contract requires SchroDrive and *arr to expose the shared mount at
 * the same path inside their containers.
 */
async function createStableSymlink(sourcePath, symlinkPath) {
    await promises_1.default.mkdir(path_1.default.dirname(symlinkPath), { recursive: true });
    try {
        await promises_1.default.unlink(symlinkPath);
    }
    catch { /* does not exist */ }
    await promises_1.default.symlink(path_1.default.resolve(sourcePath), symlinkPath);
}
function applyProviderStatus(torrent, info) {
    torrent.pollAttempts = 0;
    torrent.progress = info.progress / 100;
    torrent.size = info.bytes || torrent.size;
    torrent.name = info.name || torrent.name;
    const status = info.status.toLowerCase();
    const readyStatus = ['downloaded', 'seeding', 'finished', 'cached', 'completed'].includes(status);
    const finalising = ['processing', 'downloading', 'compressing', 'uploading'].includes(status);
    const ready = readyStatus || (info.progress >= 100 && !finalising);
    if (!ready && finalising && info.progress >= 100)
        torrent.progress = 0.99;
    if (ready) {
        torrent.progress = 1.0;
        if (!torrent.mountScanned)
            torrent.state = 'stalledDL';
    }
    else if (['error', 'dead', 'failed'].includes(status)) {
        torrent.state = 'error';
    }
    else if (['queued', 'waiting'].includes(status)) {
        torrent.state = 'queuedDL';
    }
    else {
        torrent.state = 'downloading';
    }
    return ready;
}
function scheduleProviderStatusCheck(torrent, provider, providerTorrentId, attempt = 0) {
    const key = providerStatusKey(torrent.hash, provider);
    if (providerStatusTimers.has(key))
        return;
    if (attempt >= PROVIDER_STATUS_BACKOFF_MS.length) {
        torrent.providerStatusNextAttemptAt = undefined;
        persistTrackedTorrent(torrent);
        console.warn(`${LOG_PREFIX} provider-ID reconciliation exhausted for ${torrent.hash.slice(0, 8)}... (${provider}); no further provider calls scheduled`);
        return;
    }
    const delay = PROVIDER_STATUS_BACKOFF_MS[attempt];
    torrent.providerStatusAttempts = attempt;
    torrent.providerStatusNextAttemptAt = Date.now() + delay;
    persistTrackedTorrent(torrent);
    const timer = setTimeout(() => {
        providerStatusTimers.delete(key);
        reconcileSubmittedTorrent(torrent.hash, provider, providerTorrentId, attempt).catch((error) => {
            console.warn(`${LOG_PREFIX} provider-ID reconciliation failed for ${torrent.hash.slice(0, 8)}... (${provider}): ${error?.message || String(error)}`);
            const current = tracked.get(torrent.hash);
            if (current)
                scheduleProviderStatusCheck(current, provider, providerTorrentId, attempt + 1);
        });
    }, delay);
    providerStatusTimers.set(key, timer);
}
async function reconcileSubmittedTorrent(hash, provider, providerTorrentId, attempt) {
    const torrent = tracked.get(hash);
    const providerImpl = providers_1.registry.get(provider);
    if (!torrent || torrent.mountScanned || !providerImpl?.getTorrentStatus)
        return;
    if (!providerImpl.isConfigured()) {
        torrent.providerStatusError = 'provider unavailable';
        persistTrackedTorrent(torrent);
        return;
    }
    torrent.providerStatusNextAttemptAt = undefined;
    try {
        const result = await providerImpl.getTorrentStatus(providerTorrentId);
        if (result.status === 'missing') {
            torrent.state = 'error';
            torrent.providerStatusError = 'provider item missing';
            persistTrackedTorrent(torrent);
            console.warn(`${LOG_PREFIX} provider-ID reconciliation found no provider item for ${hash.slice(0, 8)}... (${provider})`);
            return;
        }
        if (result.status === 'unknown') {
            torrent.providerStatusError = result.reason || 'provider status unavailable';
            persistTrackedTorrent(torrent);
            scheduleProviderStatusCheck(torrent, provider, providerTorrentId, attempt + 1);
            return;
        }
        torrent.providerStatusError = undefined;
        const ready = applyProviderStatus(torrent, result.torrent);
        persistTrackedTorrent(torrent);
        if (ready) {
            // From this point on only the local mount scanner runs. It reads the
            // already-mounted filesystem and never calls the provider API.
            await scanMountsForCompleted();
            return;
        }
        scheduleProviderStatusCheck(torrent, provider, providerTorrentId, attempt + 1);
    }
    catch (error) {
        torrent.providerStatusError = error?.message || String(error);
        persistTrackedTorrent(torrent);
        scheduleProviderStatusCheck(torrent, provider, providerTorrentId, attempt + 1);
    }
}
// ===========================================================================
// Debrid Status Polling
// ===========================================================================
/**
 * Explicit operator reconciliation. It is intentionally provider-ID scoped;
 * it never requests a provider-wide inventory. Automatic reconciliation is
 * scheduled only from the add response by scheduleProviderStatusCheck().
 */
async function pollDebridStatus() {
    const pending = [...tracked.values()].filter(arrBridgeStatus_1.shouldPollTorrent);
    if (pending.length === 0)
        return;
    for (const torrent of pending) {
        for (const result of torrent.providerResults) {
            if (!result.success || !result.id)
                continue;
            await reconcileSubmittedTorrent(torrent.hash, result.provider, String(result.id), 0);
        }
    }
}
// ===========================================================================
// Mount Scanning + Symlink Creation
// ===========================================================================
/**
 * Scans rclone mount paths for files belonging to tracked torrents
 * that are ready (progress = 1.0) but haven't been symlinked yet.
 */
async function scanMountsForCompleted() {
    const ready = [...tracked.values()].filter((t) => (t.progress >= 1.0 || t.mountDiscoveryEligible === true) && !t.mountScanned && t.state !== 'error');
    if (ready.length === 0)
        return;
    await ensureDownloadsDir();
    for (const torrent of ready) {
        try {
            // Search across all provider mount dirs for matching torrent folder
            const providers = config_1.config.providers;
            let foundPath = null;
            let foundFiles = [];
            const releaseName = torrent.requestedName || torrent.name;
            for (const providerId of providers) {
                const providerRoot = path_1.default.join(config_1.config.mountBase, providerId);
                const allDir = path_1.default.join(providerRoot, '__all__');
                // Check __all__ directory first (Zurg-style layout)
                const searchDirs = [allDir, providerRoot];
                for (const searchDir of searchDirs) {
                    try {
                        // ARR downloads must never be satisfied by a merely similar
                        // release already visible in __all__. A fuzzy match can make a
                        // new release import the old release for the same episode.
                        const match = await findBestMountMatch(searchDir, releaseName, { exactRelease: true });
                        if (match) {
                            foundPath = match.path;
                            foundFiles = match.files;
                        }
                        if (foundPath)
                            break;
                    }
                    catch {
                        // Directory doesn't exist or isn't accessible — skip
                    }
                }
                if (foundPath)
                    break;
            }
            if (foundPath && foundFiles.length > 0) {
                // Create symlinks in the downloads staging directory
                const torrentDir = path_1.default.join(getDownloadsPath(), torrent.category || '', (0, utils_1.sanitiseName)(releaseName));
                await promises_1.default.mkdir(torrentDir, { recursive: true });
                for (const file of foundFiles) {
                    const symlinkPath = path_1.default.join(torrentDir, file.name);
                    try {
                        await createStableSymlink(getArrVisibleMountPath(file.path), symlinkPath);
                    }
                    catch (err) {
                        console.error(`${LOG_PREFIX} Failed to create symlink for ${file.name}: ${err?.message}`);
                    }
                }
                torrent.mountPath = foundPath;
                torrent.symlinkPath = torrentDir;
                torrent.files = foundFiles;
                torrent.mountScanned = true;
                torrent.state = 'pausedUP'; // Completed — *arr will import from here
                torrent.completionOn = Math.floor(Date.now() / 1000);
                torrent.savePath = path_1.default.join(getDownloadsPath(), torrent.category || '');
                torrent.contentPath = torrentDir;
                torrent.size = foundFiles.reduce((sum, f) => sum + f.size, 0);
                torrent.arrImportEligible = true;
                persistTrackedTorrent(torrent);
                console.log(`${LOG_PREFIX} ✅ Torrent "${torrent.name}" completed — ${foundFiles.length} file(s) symlinked to ${torrentDir}`);
                await requestTargetedArrImport(torrent);
            }
        }
        catch (err) {
            console.error(`${LOG_PREFIX} Mount scan error for "${torrent.name}": ${err?.message}`);
        }
    }
    // Arr polls qBittorrent-compatible state and imports from contentPath. Do
    // not invoke SchroDrive's standalone organizer here: Radarr/Sonarr own the
    // final library folder and must decide its canonical path first.
}
function normaliseMountName(value) {
    return value
        .replace(/[.](mkv|mp4|avi|mov|wmv|m4v|ts|m2ts|webm)$/i, '')
        .toLowerCase()
        .replace(/[._-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}
const MIN_FUZZY_MOUNT_NAME_LENGTH = 20;
const MOUNT_TECHNICAL_TOKENS = new Set([
    'ita', 'eng', 'spa', 'fre', 'ger', 'multi', 'dual',
    'bluray', 'brrip', 'webrip', 'webdl', 'web', 'uhd', 'remux',
    'hdr', 'hdr10', 'dv', 'dolby', 'vision', '2160p', '1080p', '720p', '480p',
    'hevc', 'h265', 'x265', 'h264', 'x264', 'av1', 'aac', 'ac3', 'ddp', 'dts',
    'atmos', 'truehd', 'eac3', 'mp3', '10bit', '8bit', 'proper', 'repack',
    'cyber', 'mircrew', 'mirc', 'webmux', 'complete', 'series', 'pack',
]);
/**
 * Extract title-bearing tokens for fuzzy matching.
 *
 * Release metadata (year, language, source, codec, HDR and release group)
 * is deliberately excluded. Those tokens are shared by many unrelated
 * releases and must never be enough to select a mount entry.
 */
function mountIdentityTokens(value) {
    return new Set(value
        .split(' ')
        .filter((token) => {
        if (token.length < 4)
            return false;
        if (/^(19|20)\d{2}$/.test(token))
            return false;
        if (/^\d{3,4}p$/.test(token))
            return false;
        return !MOUNT_TECHNICAL_TOKENS.has(token);
    }));
}
function episodeKeys(value) {
    const keys = new Set();
    const normalized = value.toLowerCase().replace(/[._-]+/g, ' ');
    for (const match of normalized.matchAll(/\bs(\d{1,2})e(\d{1,2})(?:\s*e?(\d{1,2}))?\b/g)) {
        const season = Number(match[1]);
        const first = Number(match[2]);
        const last = match[3] ? Number(match[3]) : first;
        for (let episode = first; episode <= last; episode += 1) {
            keys.add(`s${season}e${episode}`);
        }
    }
    return keys;
}
function mountNameScore(target, candidate) {
    if (!target || !candidate)
        return -1;
    if (target === candidate)
        return 100000;
    if (candidate.length < MIN_FUZZY_MOUNT_NAME_LENGTH)
        return -1;
    // Never use a neighbouring episode as a fuzzy match. This is especially
    // important while a newly added item is still propagating to the mount:
    // E08 must not be satisfied by the already visible E07 file.
    const targetEpisodes = episodeKeys(target);
    const candidateEpisodes = episodeKeys(candidate);
    if (targetEpisodes.size > 0 && candidateEpisodes.size > 0 &&
        ![...targetEpisodes].some((episode) => candidateEpisodes.has(episode)))
        return -1;
    const targetIdentity = mountIdentityTokens(target);
    const candidateIdentity = mountIdentityTokens(candidate);
    const sharedIdentityTokens = [...candidateIdentity].filter((token) => targetIdentity.has(token));
    if (sharedIdentityTokens.length === 0)
        return -1;
    const shorter = Math.min(target.length, candidate.length);
    const longer = Math.max(target.length, candidate.length);
    const overlap = Math.round((shorter / longer) * 1000);
    if (target.includes(candidate) || candidate.includes(target))
        return 5000 + overlap;
    const targetTokens = new Set(target.split(' '));
    const sharedTokens = candidate.split(' ').filter(token => targetTokens.has(token)).length;
    return sharedTokens >= 3 ? 1000 + sharedTokens * 100 + overlap : -1;
}
/** Resolve a completed torrent to its best mount entry. */
async function findBestMountMatch(searchDir, torrentName, options = {}) {
    const entries = await promises_1.default.readdir(searchDir, { withFileTypes: true });
    const target = normaliseMountName(torrentName);
    if (!target)
        return null;
    const directories = [];
    const files = [];
    for (const entry of entries) {
        const fullPath = path_1.default.join(searchDir, entry.name);
        const candidate = normaliseMountName(entry.name);
        if (entry.isDirectory()) {
            const discovered = await scanDirRecursive(fullPath);
            if (!discovered.length)
                continue;
            const exactDirectory = target === candidate;
            const exactFile = discovered.some(file => target === normaliseMountName(file.name));
            if (options.exactRelease && !exactDirectory && !exactFile)
                continue;
            const directoryScore = mountNameScore(target, candidate);
            const fileScore = Math.max(...discovered.map(file => mountNameScore(target, normaliseMountName(file.name))));
            const score = Math.max(directoryScore, fileScore);
            if (score >= 0)
                directories.push({ path: fullPath, files: discovered, score });
        }
        else if (entry.isFile() && isVideoFile(entry.name)) {
            const stat = await promises_1.default.stat(fullPath);
            const score = mountNameScore(target, candidate);
            if (score >= 0 && (!options.exactRelease || target === candidate)) {
                files.push({ path: searchDir, files: [{ name: entry.name, size: stat.size, path: fullPath }], score });
            }
        }
    }
    return [...directories, ...files].sort((a, b) => b.score - a.score)[0] || null;
}
/** Recursively scans a directory for video files. */
async function scanDirRecursive(dir, rootDir = dir) {
    const results = [];
    try {
        const entries = await promises_1.default.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
            const full = path_1.default.join(dir, entry.name);
            if (entry.isDirectory()) {
                results.push(...await scanDirRecursive(full, rootDir));
            }
            else if (entry.isFile() && isMediaFile(entry.name)) {
                const stat = await promises_1.default.stat(full);
                results.push({ name: path_1.default.relative(rootDir, full), size: stat.size, path: full });
            }
        }
    }
    catch {
        // Permission denied or mount not ready
    }
    return results;
}
/** Checks if a filename is a video file. */
function isVideoFile(name) {
    const ext = path_1.default.extname(name).toLowerCase();
    return ['.mkv', '.mp4', '.avi', '.mov', '.wmv', '.flv', '.ts', '.m4v', '.webm'].includes(ext);
}
/** Checks if a filename is any media file (*arr cares about). */
function isMediaFile(name) {
    const ext = path_1.default.extname(name).toLowerCase();
    return [
        '.mkv', '.mp4', '.avi', '.mov', '.wmv', '.flv', '.ts', '.m4v', '.webm',
        '.srt', '.ass', '.sub', '.idx', '.ssa', '.vtt',
        '.nfo', '.jpg', '.jpeg', '.png',
    ].includes(ext);
}
// ===========================================================================
// qBittorrent API v2 — Route Handlers
// ===========================================================================
/** POST /api/v2/auth/login */
function handleLogin(_req, res) {
    // Always accept — no real auth needed (internal network)
    res.setHeader('Set-Cookie', 'SID=schrodrive; Path=/');
    res.send('Ok.');
}
/**
 * Parse qBittorrent's multipart form requests without buffering file uploads.
 *
 * Radarr and Sonarr switch from urlencoded data to multipart when the magnet
 * URI is larger than their form-data threshold.  The qBittorrent endpoint is
 * field-oriented for the URL path, so PR0 only collects fields and drains any
 * file stream; it deliberately does not claim to support `.torrent` uploads.
 */
function parseMultipartForm(req, res, next) {
    if (!req.is('multipart/form-data')) {
        next();
        return;
    }
    let parser;
    try {
        parser = (0, busboy_1.default)({
            headers: req.headers,
            limits: {
                fields: 64,
                fieldSize: 5 * 1024 * 1024,
                files: 1,
                fileSize: 10 * 1024 * 1024,
                parts: 128,
            },
        });
    }
    catch (err) {
        next(err);
        return;
    }
    const body = {};
    const addField = (name, value) => {
        const previous = body[name];
        if (previous === undefined)
            body[name] = value;
        else if (Array.isArray(previous))
            previous.push(value);
        else
            body[name] = [previous, value];
    };
    let completed = false;
    const done = (err) => {
        if (completed)
            return;
        completed = true;
        if (err)
            return next(err);
        req.body = body;
        next();
    };
    parser.on('field', (name, value) => addField(name, value));
    // Drain unexpected file parts so the request can complete without creating
    // temporary files. Binary `.torrent` upload remains intentionally unsupported.
    parser.on('file', (_name, file) => file.resume());
    // Busboy can emit limit events instead of error for exceeded limits — ensure we still continue.
    parser.on('fieldsLimit', () => console.warn(`${LOG_PREFIX} multipart fields limit exceeded`));
    parser.on('filesLimit', () => console.warn(`${LOG_PREFIX} multipart files limit exceeded`));
    parser.on('partsLimit', () => console.warn(`${LOG_PREFIX} multipart parts limit exceeded`));
    parser.once('error', done);
    parser.once('close', () => done());
    parser.once('finish', () => done());
    req.pipe(parser);
}
/** GET /api/v2/auth/logout */
function handleLogout(_req, res) {
    res.send('Ok.');
}
/** GET /api/v2/app/version */
function handleAppVersion(_req, res) {
    res.send(FAKE_QBIT_VERSION);
}
/** GET /api/v2/app/webapiVersion */
function handleWebApiVersion(_req, res) {
    res.send(FAKE_WEBAPI_VERSION);
}
/** GET /api/v2/app/preferences */
function handlePreferences(_req, res) {
    res.json({
        save_path: getDownloadsPath(),
        temp_path_enabled: false,
        temp_path: '',
        max_active_downloads: 100,
        max_active_torrents: 100,
        max_active_uploads: 100,
        queueing_enabled: false,
        locale: 'en',
    });
}
/** GET /api/v2/app/buildInfo */
function handleBuildInfo(_req, res) {
    res.json({
        qt: '6.7.0',
        libtorrent: '2.0.10.0',
        boost: '1.85.0',
        openssl: '3.3.0',
        bitness: 64,
    });
}
/** POST /api/v2/torrents/add — The main endpoint *arr uses to add magnets. */
async function handleAddTorrent(req, res) {
    try {
        const urls = req.body?.urls;
        const category = req.body?.category || '';
        const tags = req.body?.tags || '';
        const savePath = req.body?.savepath || getDownloadsPath();
        if (!urls) {
            res.status(400).send('No URLs provided');
            return;
        }
        // Split by newline — Radarr sends one magnet per request usually
        const magnets = urls.split('\n').map((s) => s.trim()).filter(Boolean);
        for (const magnet of magnets) {
            const hash = extractInfoHash(magnet);
            if (!hash) {
                console.warn(`${LOG_PREFIX} Could not extract info hash from magnet — skipping`);
                continue;
            }
            // Skip if already tracked
            if (tracked.has(hash)) {
                console.log(`${LOG_PREFIX} Torrent ${hash.slice(0, 8)}... already tracked — skipping`);
                continue;
            }
            const name = extractMagnetName(magnet);
            console.log(`${LOG_PREFIX} Adding torrent: "${name}" (${hash.slice(0, 8)}...) [category: ${category}]`);
            // Create tracking entry
            const torrent = {
                hash,
                name,
                requestedName: name,
                magnet,
                state: 'downloading',
                progress: 0,
                size: 0,
                addedOn: Math.floor(Date.now() / 1000),
                completionOn: -1,
                category,
                tags,
                savePath: path_1.default.join(savePath, category),
                contentPath: '',
                providerResults: [],
                files: [],
                pollAttempts: 0,
                mountScanned: false,
                mountDiscoveryEligible: false,
            };
            tracked.set(hash, torrent);
            persistTrackedTorrent(torrent);
            // Submit to debrid providers in background (don't block the response)
            const addStrategy = config_1.config.addStrategy || 'all';
            providers_1.registry.addMagnetWithStrategy(magnet, name, addStrategy)
                .then(({ results }) => {
                torrent.providerResults = results.map((r) => ({
                    provider: r.provider,
                    id: r.result?.id || '',
                    success: r.success,
                }));
                const successCount = results.filter((r) => r.success).length;
                if (successCount === 0) {
                    torrent.state = 'error';
                    console.error(`${LOG_PREFIX} ❌ All providers failed for "${name}"`);
                }
                else {
                    torrent.mountDiscoveryEligible = true;
                    console.log(`${LOG_PREFIX} ✅ Submitted "${name}" to ${successCount} provider(s)`);
                    for (const result of results) {
                        if (result.success && result.result?.id) {
                            scheduleProviderStatusCheck(torrent, result.provider, String(result.result.id));
                        }
                    }
                }
                persistTrackedTorrent(torrent);
            })
                .catch((err) => {
                torrent.state = 'error';
                persistTrackedTorrent(torrent);
                console.error(`${LOG_PREFIX} ❌ Failed to submit "${name}": ${err?.message}`);
            });
        }
        res.send('Ok.');
    }
    catch (err) {
        console.error(`${LOG_PREFIX} Add torrent error: ${err?.message}`);
        res.status(500).send('Internal server error');
    }
}
/** GET /api/v2/torrents/info — Returns the list of all tracked torrents. */
function handleTorrentInfo(req, res) {
    const filter = req.query.filter;
    const category = req.query.category;
    const hashes = req.query.hashes;
    let torrents = [...tracked.values()];
    // Filter by category
    if (category) {
        torrents = torrents.filter((t) => t.category === category);
    }
    // Filter by specific hashes
    if (hashes) {
        const hashSet = new Set(hashes.split('|').map((h) => h.toUpperCase()));
        torrents = torrents.filter((t) => hashSet.has(t.hash));
    }
    // Filter by state
    if (filter) {
        switch (filter) {
            case 'downloading':
                torrents = torrents.filter((t) => ['downloading', 'stalledDL', 'queuedDL'].includes(t.state));
                break;
            case 'completed':
                torrents = torrents.filter((t) => ['uploading', 'stalledUP', 'pausedUP'].includes(t.state));
                break;
            case 'active':
                torrents = torrents.filter((t) => ['downloading', 'uploading'].includes(t.state));
                break;
        }
    }
    // Map to qBittorrent API format
    const response = torrents.map((t) => ({
        added_on: t.addedOn,
        amount_left: Math.round(t.size * (1 - t.progress)),
        auto_tmm: false,
        availability: t.progress,
        category: t.category,
        completed: Math.round(t.size * t.progress),
        completion_on: t.completionOn,
        content_path: t.contentPath || t.savePath,
        dl_limit: -1,
        dlspeed: t.state === 'downloading' ? 10000000 : 0, // Fake 10MB/s
        download_path: '',
        downloaded: Math.round(t.size * t.progress),
        downloaded_session: Math.round(t.size * t.progress),
        eta: t.state === 'downloading' ? 300 : 0,
        f_l_piece_prio: false,
        force_start: false,
        hash: t.hash.toLowerCase(),
        infohash_v1: t.hash.toLowerCase(),
        infohash_v2: '',
        last_activity: Math.floor(Date.now() / 1000),
        magnet_uri: t.magnet,
        max_ratio: -1,
        max_seeding_time: -1,
        name: t.name,
        num_complete: 100,
        num_incomplete: 0,
        num_leechs: 0,
        num_seeds: 100,
        priority: 0,
        progress: t.progress,
        ratio: 0,
        ratio_limit: -1,
        save_path: t.savePath,
        seeding_time: 0,
        seeding_time_limit: -1,
        seen_complete: t.completionOn,
        seq_dl: false,
        size: t.size,
        state: t.state,
        super_seeding: false,
        tags: t.tags,
        time_active: Math.floor(Date.now() / 1000) - t.addedOn,
        total_size: t.size,
        tracker: '',
        trackers_count: 0,
        up_limit: -1,
        uploaded: 0,
        uploaded_session: 0,
        upspeed: 0,
    }));
    res.json(response);
}
/** GET /api/v2/torrents/properties — Detailed info for a single torrent. */
function handleTorrentProperties(req, res) {
    const hash = (req.query.hash || '').toUpperCase();
    const torrent = tracked.get(hash);
    if (!torrent) {
        res.status(404).send('Not found');
        return;
    }
    res.json({
        save_path: torrent.savePath,
        creation_date: torrent.addedOn,
        piece_size: 4194304,
        comment: `SchroDrive *arr bridge — providers: ${torrent.providerResults.map((r) => r.provider).join(', ')}`,
        total_wasted: 0,
        total_uploaded: 0,
        total_uploaded_session: 0,
        total_downloaded: Math.round(torrent.size * torrent.progress),
        total_downloaded_session: Math.round(torrent.size * torrent.progress),
        up_limit: -1,
        dl_limit: -1,
        time_elapsed: Math.floor(Date.now() / 1000) - torrent.addedOn,
        seeding_time: 0,
        nb_connections: 0,
        nb_connections_limit: 100,
        share_ratio: 0,
        addition_date: torrent.addedOn,
        completion_date: torrent.completionOn,
        created_by: 'SchroDrive',
        dl_speed_avg: 0,
        dl_speed: torrent.state === 'downloading' ? 10000000 : 0,
        eta: torrent.state === 'downloading' ? 300 : 0,
        last_seen: Math.floor(Date.now() / 1000),
        peers: 0,
        peers_total: 0,
        pieces_have: torrent.progress >= 1 ? 100 : Math.round(torrent.progress * 100),
        pieces_num: 100,
        reannounce: 0,
        seeds: 100,
        seeds_total: 100,
        total_size: torrent.size,
        up_speed: 0,
        up_speed_avg: 0,
    });
}
/** GET /api/v2/torrents/files — Files within a torrent. */
function handleTorrentFiles(req, res) {
    const hash = (req.query.hash || '').toUpperCase();
    const torrent = tracked.get(hash);
    if (!torrent) {
        res.status(404).send('Not found');
        return;
    }
    const files = torrent.files.map((f, i) => ({
        index: i,
        name: f.name,
        size: f.size,
        progress: torrent.progress,
        priority: 1,
        is_seed: torrent.progress >= 1,
        piece_range: [0, 100],
        availability: torrent.progress,
    }));
    res.json(files);
}
/** POST /api/v2/torrents/delete — Remove tracked torrent. */
function handleDeleteTorrent(req, res) {
    const hashes = (req.body?.hashes || '').toUpperCase();
    const deleteFiles = req.body?.deleteFiles === 'true' || req.body?.deleteFiles === true;
    const hashList = hashes.split('|').filter(Boolean);
    for (const hash of hashList) {
        const torrent = tracked.get(hash);
        if (torrent) {
            console.log(`${LOG_PREFIX} Removing tracked torrent: "${torrent.name}" (deleteFiles: ${deleteFiles})`);
            // Clean up symlinks if requested
            if (deleteFiles && torrent.symlinkPath) {
                promises_1.default.rm(torrent.symlinkPath, { recursive: true, force: true }).catch(() => { });
            }
            tracked.delete(hash);
            removePersistedTorrent(hash);
        }
    }
    res.send('Ok.');
}
/** POST /api/v2/torrents/pause — Pause torrent (no-op for debrid). */
function handlePause(_req, res) {
    res.send('Ok.');
}
/** POST /api/v2/torrents/resume — Resume torrent (no-op for debrid). */
function handleResume(_req, res) {
    res.send('Ok.');
}
/** POST /api/v2/torrents/setCategory — Update torrent category. */
function handleSetCategory(req, res) {
    const hashes = (req.body?.hashes || '').toUpperCase();
    const category = req.body?.category || '';
    for (const hash of hashes.split('|').filter(Boolean)) {
        const torrent = tracked.get(hash);
        if (torrent) {
            torrent.category = category;
            torrent.savePath = path_1.default.join(getDownloadsPath(), category);
            persistTrackedTorrent(torrent);
        }
    }
    res.send('Ok.');
}
/** GET /api/v2/torrents/categories — Return known categories. */
function handleCategories(_req, res) {
    const cats = {};
    // qBittorrent categories survive restarts. Restore categories created by
    // Radarr/Sonarr before adding categories inferred from tracked torrents.
    try {
        const rows = (0, db_1.getDb)().prepare('SELECT name, save_path FROM arr_categories').all();
        for (const row of rows) {
            if (row.name)
                cats[row.name] = { name: row.name, savePath: row.save_path };
        }
    }
    catch (err) {
        console.warn(`${LOG_PREFIX} Could not restore qBittorrent categories: ${err?.message || String(err)}`);
    }
    // Collect categories from tracked torrents
    for (const t of tracked.values()) {
        if (t.category && !cats[t.category]) {
            cats[t.category] = {
                name: t.category,
                savePath: path_1.default.join(getDownloadsPath(), t.category),
            };
        }
    }
    // Always include radarr and sonarr
    if (!cats['radarr']) {
        cats['radarr'] = { name: 'radarr', savePath: path_1.default.join(getDownloadsPath(), 'radarr') };
    }
    if (!cats['sonarr']) {
        cats['sonarr'] = { name: 'sonarr', savePath: path_1.default.join(getDownloadsPath(), 'sonarr') };
    }
    res.json(cats);
}
/** POST /api/v2/torrents/createCategory — Create a category. */
function handleCreateCategory(req, res) {
    const name = String(req.body?.category || req.body?.name || '').trim();
    if (!name) {
        res.status(400).send('Missing category');
        return;
    }
    const savePath = String(req.body?.savePath || req.body?.save_path || path_1.default.join(getDownloadsPath(), name));
    try {
        (0, db_1.getDb)().prepare(`INSERT INTO arr_categories (name, save_path, updated_at)
      VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET save_path=excluded.save_path, updated_at=excluded.updated_at`)
            .run(name, savePath, Date.now());
    }
    catch (err) {
        console.warn(`${LOG_PREFIX} Could not persist qBittorrent category ${name}: ${err?.message || String(err)}`);
        res.status(500).send('Could not persist category');
        return;
    }
    res.send('Ok.');
}
/** POST /api/v2/torrents/editCategory — Edit a category. */
function handleEditCategory(req, res) {
    const name = String(req.body?.category || req.body?.name || '').trim();
    if (!name) {
        res.status(400).send('Missing category');
        return;
    }
    const savePath = String(req.body?.savePath || req.body?.save_path || path_1.default.join(getDownloadsPath(), name));
    try {
        (0, db_1.getDb)().prepare(`INSERT INTO arr_categories (name, save_path, updated_at)
      VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET save_path=excluded.save_path, updated_at=excluded.updated_at`)
            .run(name, savePath, Date.now());
    }
    catch (err) {
        console.warn(`${LOG_PREFIX} Could not persist qBittorrent category ${name}: ${err?.message || String(err)}`);
        res.status(500).send('Could not persist category');
        return;
    }
    res.send('Ok.');
}
/** GET /api/v2/transfer/info — Transfer speed info. */
function handleTransferInfo(_req, res) {
    const downloading = [...tracked.values()].filter((t) => t.state === 'downloading');
    res.json({
        dl_info_speed: downloading.length * 10000000, // Fake 10MB/s per active
        dl_info_data: 0,
        up_info_speed: 0,
        up_info_data: 0,
        dl_rate_limit: 0,
        up_rate_limit: 0,
        dht_nodes: 0,
        connection_status: 'connected',
    });
}
/** GET /api/v2/sync/maindata — Sync endpoint (used by some *arr versions). */
function handleSyncMaindata(req, res) {
    const rid = Number(req.query.rid || 0);
    const torrents = {};
    for (const t of tracked.values()) {
        torrents[t.hash.toLowerCase()] = {
            added_on: t.addedOn,
            category: t.category,
            completion_on: t.completionOn,
            content_path: t.contentPath || t.savePath,
            hash: t.hash.toLowerCase(),
            name: t.name,
            progress: t.progress,
            save_path: t.savePath,
            size: t.size,
            state: t.state,
            tags: t.tags,
        };
    }
    res.json({
        rid: rid + 1,
        full_update: true,
        torrents,
        categories: {},
        server_state: {
            dl_info_speed: 0,
            up_info_speed: 0,
            connection_status: 'connected',
        },
    });
}
// ===========================================================================
// Public API
// ===========================================================================
/** Clears all tracked torrents — used by tests to ensure isolation between runs. */
function clearTrackedForTests() {
    clearProviderStatusTimers();
    tracked.clear();
}
/**
 * Starts the *arr bridge (fake qBittorrent API) server.
 */
async function startArrBridge() {
    const port = config_1.config.arrBridgePort || 8282;
    // If a bridge is already listening on this port, reuse it (idempotent for shared-state parallel tests).
    if (servers.has(port)) {
        console.log(`${LOG_PREFIX} *arr bridge already listening on port ${port} — reusing`);
        return;
    }
    console.log(`${LOG_PREFIX} Starting *arr bridge (fake qBittorrent v${FAKE_QBIT_VERSION}) on port ${port}...`);
    await ensureDownloadsDir();
    loadTrackedTorrents();
    const app = (0, express_1.default)();
    // Parse URL-encoded bodies (qBit API uses form data)
    app.use(express_1.default.urlencoded({ extended: true }));
    app.use(express_1.default.json());
    // --- Auth ---
    app.post('/api/v2/auth/login', handleLogin);
    app.get('/api/v2/auth/logout', handleLogout);
    // --- App ---
    app.get('/api/v2/app/version', handleAppVersion);
    app.get('/api/v2/app/webapiVersion', handleWebApiVersion);
    app.get('/api/v2/app/preferences', handlePreferences);
    app.get('/api/v2/app/buildInfo', handleBuildInfo);
    // --- Torrents ---
    app.post('/api/v2/torrents/add', parseMultipartForm, handleAddTorrent);
    app.get('/api/v2/torrents/info', handleTorrentInfo);
    app.get('/api/v2/torrents/properties', handleTorrentProperties);
    app.get('/api/v2/torrents/files', handleTorrentFiles);
    app.post('/api/v2/torrents/delete', handleDeleteTorrent);
    app.post('/api/v2/torrents/pause', handlePause);
    app.post('/api/v2/torrents/resume', handleResume);
    app.post('/api/v2/torrents/setCategory', handleSetCategory);
    app.get('/api/v2/torrents/categories', handleCategories);
    app.post('/api/v2/torrents/createCategory', handleCreateCategory);
    app.post('/api/v2/torrents/editCategory', handleEditCategory);
    // --- Transfer ---
    app.get('/api/v2/transfer/info', handleTransferInfo);
    // --- Sync ---
    app.get('/api/v2/sync/maindata', handleSyncMaindata);
    // --- Health ---
    app.get('/health', (_req, res) => {
        res.json({
            status: 'ok',
            service: 'arr-bridge',
            tracked: tracked.size,
            downloading: [...tracked.values()].filter((t) => t.state === 'downloading').length,
            completed: [...tracked.values()].filter((t) => ['uploading', 'stalledUP', 'pausedUP'].includes(t.state)).length,
        });
    });
    // --- Catch-all for unimplemented endpoints ---
    app.all('/api/v2/{*splat}', (req, res) => {
        console.log(`${LOG_PREFIX} Unimplemented endpoint: ${req.method} ${req.path}`);
        res.json({});
    });
    console.log(`${LOG_PREFIX} provider status polling disabled (scoped post-add checks only)`);
    if (!mountScanner) {
        mountScanner = setInterval(() => {
            scanMountsForCompleted().catch((err) => {
                console.error(`${LOG_PREFIX} Mount scan error: ${err?.message}`);
            });
        }, MOUNT_SCAN_INTERVAL_MS);
    }
    if (!arrImportNotifier) {
        arrImportNotifier = setInterval(() => {
            notifyPendingArrImports().catch((err) => {
                console.error(`${LOG_PREFIX} Arr import notification error: ${err?.message}`);
            });
        }, MOUNT_SCAN_INTERVAL_MS);
    }
    return new Promise((resolve, reject) => {
        const s = app.listen(port, () => {
            console.log(`${LOG_PREFIX} ✅ *arr bridge listening on port ${port} (add as qBittorrent in Radarr/Sonarr)`);
            console.log(`${LOG_PREFIX}    Host: schrodrive (or container IP)`);
            console.log(`${LOG_PREFIX}    Port: ${port}`);
            console.log(`${LOG_PREFIX}    No username/password required`);
            resolve();
        });
        s.on('error', (err) => {
            console.error(`${LOG_PREFIX} Failed to start: ${err?.message}`);
            reject(err);
        });
        server = s;
        servers.set(port, s);
        // Ensure pollers are started only once (first bridge)
        if (servers.size === 1) {
            // already started above; if this is first port, pollers are active
        }
    });
}
/**
 * Stops the *arr bridge server(s) gracefully.
 * When config.arrBridgePort points to a known server, closes just that one;
 * otherwise closes all active servers. Pollers are stopped only when the last
 * server is gone so parallel test suites don't kill each other's timers mid-run.
 */
async function stopArrBridge() {
    // Clear in-memory tracking so a subsequent test run starts empty.
    tracked.clear();
    trackedStateLoaded = false;
    const currentPort = config_1.config.arrBridgePort;
    const targets = [];
    if (servers.has(currentPort)) {
        const s = servers.get(currentPort);
        targets.push([currentPort, s]);
    }
    else if (servers.size > 0 && !server) {
        // No current port mapping but servers map has entries (legacy)
        for (const entry of servers.entries())
            targets.push(entry);
    }
    else if (server) {
        // Fallback to legacy singleton
        // Try to find its port in the map, otherwise close it directly
        let found = false;
        for (const [p, s] of servers.entries()) {
            if (s === server) {
                targets.push([p, s]);
                found = true;
                break;
            }
        }
        if (!found)
            targets.push([currentPort || 0, server]);
    }
    // Remove from map and clear legacy ref
    for (const [p] of targets)
        servers.delete(p);
    if (targets.some(([, s]) => s === server))
        server = null;
    if (servers.size === 0)
        server = null;
    // Only stop pollers when last server is gone
    if (servers.size === 0) {
        clearProviderStatusTimers();
        if (mountScanner) {
            clearInterval(mountScanner);
            mountScanner = null;
        }
        if (arrImportNotifier) {
            clearInterval(arrImportNotifier);
            arrImportNotifier = null;
        }
        arrImportInFlight.clear();
    }
    if (targets.length === 0)
        return;
    await Promise.all(targets.map(([port, s]) => new Promise((resolve) => {
        s.close(() => {
            console.log(`${LOG_PREFIX} *arr bridge stopped (port ${port})`);
            resolve();
        });
        setTimeout(() => {
            try {
                s.closeAllConnections?.();
            }
            catch { }
        }, 500).unref?.();
        // Safety: resolve even if close never fires (e.g. already closed)
        setTimeout(() => resolve(), 1500).unref?.();
    })));
}
