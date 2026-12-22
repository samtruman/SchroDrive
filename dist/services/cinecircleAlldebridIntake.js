"use strict";
/**
 * CineCircle fork-only AllDebrid direct-file intake.
 *
 * AllDebrid has no push change feed in the integration used by SchröDrive, so
 * this adapter reconciles read-only magnet status plus completed file trees,
 * emits stable direct-file events, and hands added/changed files to Arr.
 * It is deliberately not wired into the generic provider lifecycle.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.CineCircleAllDebridReconciliationWorker = exports.CineCircleAllDebridIntake = exports.AllDebridProviderSource = exports.HttpArrClient = exports.SqliteIntakeStateStore = exports.InMemoryIntakeStateStore = void 0;
exports.isMediaFile = isMediaFile;
const node_crypto_1 = require("node:crypto");
const db_1 = require("../core/db");
const mediaClassifier_1 = require("../core/mediaClassifier");
class InMemoryIntakeStateStore {
    constructor() {
        this.items = new Map();
        this.events = new Map();
        this.cursor = {};
    }
    getItem(id) { return this.items.get(id); }
    listItems() { return [...this.items.values()]; }
    saveItem(state) { this.items.set(state.providerItemId, state); }
    hasEvent(key) { return this.events.has(key); }
    saveEvent(event) { this.events.set(event.stableDedupeKey, event); }
    getCursor() { return { ...this.cursor }; }
    saveCursor(mode, observedAt) { this.cursor[mode === 'recent' ? 'recentAt' : 'fullAt'] = observedAt; }
}
exports.InMemoryIntakeStateStore = InMemoryIntakeStateStore;
/** Persistent fork state; creates only its own table in the configured test DB. */
class SqliteIntakeStateStore {
    constructor() {
        (0, db_1.getDb)().exec(`CREATE TABLE IF NOT EXISTS cinecircle_alldebrid_intake (
      provider_item_id TEXT PRIMARY KEY,
      state_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )`);
        (0, db_1.getDb)().exec(`CREATE TABLE IF NOT EXISTS cinecircle_alldebrid_events (
      dedupe_key TEXT PRIMARY KEY,
      event_json TEXT NOT NULL,
      arr_json TEXT,
      created_at INTEGER NOT NULL
    )`);
        (0, db_1.getDb)().exec(`CREATE TABLE IF NOT EXISTS cinecircle_alldebrid_cursor (
      name TEXT PRIMARY KEY,
      observed_at TEXT NOT NULL
    )`);
    }
    getItem(id) {
        const row = (0, db_1.getDb)().prepare('SELECT state_json FROM cinecircle_alldebrid_intake WHERE provider_item_id = ?').get(id);
        return row?.state_json ? JSON.parse(row.state_json) : undefined;
    }
    listItems() {
        return (0, db_1.getDb)().prepare('SELECT state_json FROM cinecircle_alldebrid_intake').all()
            .flatMap((row) => { try {
            return [JSON.parse(row.state_json)];
        }
        catch {
            return [];
        } });
    }
    saveItem(state) {
        (0, db_1.getDb)().prepare(`INSERT INTO cinecircle_alldebrid_intake(provider_item_id,state_json,updated_at)
      VALUES (?,?,?) ON CONFLICT(provider_item_id) DO UPDATE SET state_json=excluded.state_json,updated_at=excluded.updated_at`)
            .run(state.providerItemId, JSON.stringify(state), Date.parse(state.updatedAt));
    }
    hasEvent(key) {
        return !!(0, db_1.getDb)().prepare('SELECT 1 FROM cinecircle_alldebrid_events WHERE dedupe_key = ?').get(key);
    }
    saveEvent(event, arr) {
        (0, db_1.getDb)().prepare(`INSERT OR IGNORE INTO cinecircle_alldebrid_events(dedupe_key,event_json,arr_json,created_at)
      VALUES (?,?,?,?)`).run(event.stableDedupeKey, JSON.stringify(event), arr ? JSON.stringify(arr) : null, Date.parse(event.observedAt));
    }
    getCursor() {
        const rows = (0, db_1.getDb)().prepare('SELECT name, observed_at FROM cinecircle_alldebrid_cursor').all();
        return Object.fromEntries(rows.map((row) => [row.name === 'recent' ? 'recentAt' : 'fullAt', row.observed_at]));
    }
    saveCursor(mode, observedAt) {
        (0, db_1.getDb)().prepare(`INSERT INTO cinecircle_alldebrid_cursor(name,observed_at) VALUES (?,?)
      ON CONFLICT(name) DO UPDATE SET observed_at=excluded.observed_at`).run(mode, observedAt);
    }
}
exports.SqliteIntakeStateStore = SqliteIntakeStateStore;
class HttpArrClient {
    async submitScan(route, event) {
        const commandName = route.kind === 'radarr' ? 'DownloadedMoviesScan' : 'DownloadedEpisodesScan';
        const response = await fetch(`${route.baseUrl.replace(/\/$/, '')}/api/v3/command`, {
            method: 'POST',
            headers: { 'X-Api-Key': route.apiKey, 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: commandName, path: event.path, importMode: 'Move' }),
        });
        if (!response.ok)
            throw new Error(`Arr command submission failed: HTTP ${response.status}`);
        const body = await response.json();
        if (!body.id)
            throw new Error('Arr command response did not include an id');
        return { commandId: String(body.id), status: body.status || 'queued', result: body.result };
    }
    async getCommand(route, commandId) {
        const response = await fetch(`${route.baseUrl.replace(/\/$/, '')}/api/v3/command/${encodeURIComponent(commandId)}`, {
            headers: { 'X-Api-Key': route.apiKey },
        });
        if (!response.ok)
            throw new Error(`Arr command status failed: HTTP ${response.status}`);
        const body = await response.json();
        return { commandId, status: body.status || 'unknown', result: body.result };
    }
}
exports.HttpArrClient = HttpArrClient;
/** Uses only the existing provider's status and completed-directory methods. */
class AllDebridProviderSource {
    constructor(provider) {
        this.provider = provider;
    }
    async listSnapshot() {
        const observedAt = new Date().toISOString();
        const torrents = await this.provider.listTorrents();
        const directories = await this.provider.fetchDirectories();
        const trees = new Map(directories.map((directory) => [String(directory.id), directory]));
        return this.toSnapshots(torrents, trees, observedAt);
    }
    async listRecentSnapshot(limit) {
        const observedAt = new Date().toISOString();
        const torrents = (await this.provider.listTorrents())
            .sort((a, b) => (b.addedAt?.getTime() || 0) - (a.addedAt?.getTime() || 0))
            .slice(0, Math.max(0, limit));
        const directories = await this.provider.fetchDirectoriesForIds(torrents);
        return this.toSnapshots(torrents, new Map(directories.map((directory) => [String(directory.id), directory])), observedAt);
    }
    toSnapshots(torrents, trees, observedAt) {
        return torrents.map((torrent) => {
            const directory = trees.get(String(torrent.id));
            return { providerItemId: String(torrent.id), name: torrent.name, status: torrent.status,
                files: (directory?.files || []).map((file) => ({ path: file.name, size: file.size })), observedAt };
        });
    }
}
exports.AllDebridProviderSource = AllDebridProviderSource;
const VIDEO_EXTENSIONS = new Set(['3g2', '3gp', 'avi', 'flv', 'mkv', 'mk3d', 'm4v', 'mov', 'mp2', 'mp4', 'mpe', 'mpeg', 'mpg', 'mpv', 'ts', 'm2ts', 'webm', 'wmv', 'ogm']);
// Keep subtitles and sidecar subtitle attachments with the video tree.
const SUBTITLE_EXTENSIONS = new Set(['ass', 'idx', 'mpsub', 'sbv', 'smi', 'srt', 'ssa', 'sub', 'sup', 'vtt']);
function isMediaFile(filePath) {
    const extension = filePath.split('.').pop()?.toLowerCase() || '';
    return VIDEO_EXTENSIONS.has(extension) || SUBTITLE_EXTENSIONS.has(extension);
}
function categoryFor(snapshot) {
    return (0, mediaClassifier_1.classifyTorrent)(snapshot.name, snapshot.files.map((file) => file.path)) === 'shows' ? 'Shows' : 'Movies';
}
function fingerprint(snapshot) {
    return (0, node_crypto_1.createHash)('sha256').update(JSON.stringify({ id: snapshot.providerItemId, status: snapshot.status, files: snapshot.files })).digest('hex');
}
function eventKey(id, action, fp) {
    return `alldebrid:${id}:${action}:${fp}`;
}
class CineCircleAllDebridIntake {
    constructor(source, arr, store, options) {
        this.source = source;
        this.arr = arr;
        this.store = store;
        this.options = options;
    }
    async reconcile(mode = 'full', recentLimit = 30) {
        await this.pollPendingCommands();
        const current = mode === 'recent' && this.source.listRecentSnapshot
            ? await this.source.listRecentSnapshot(recentLimit)
            : await this.source.listSnapshot();
        const seen = new Set(current.map((item) => item.providerItemId));
        const events = [];
        for (const item of current) {
            if (item.status !== 'finished' || item.files.length === 0)
                continue;
            item.files = item.files.filter((file) => isMediaFile(file.path));
            if (item.files.length === 0)
                continue;
            const prior = this.store.getItem(item.providerItemId);
            const nextFingerprint = fingerprint(item);
            const action = !prior || prior.lastAction === 'deleted'
                ? 'added' : prior.fingerprint === nextFingerprint ? undefined : 'changed';
            if (!action)
                continue;
            const event = this.makeEvent(item, action, nextFingerprint);
            await this.dispatch(event, item, nextFingerprint);
            events.push(event);
        }
        // A missing status-list item is a removal, but an item still processing is not.
        for (const previous of mode === 'full' ? this.store.listItems().filter((item) => item.lastAction !== 'deleted') : []) {
            if (seen.has(previous.providerItemId))
                continue;
            const event = {
                provider: 'alldebrid', providerItemId: previous.providerItemId, action: 'deleted',
                path: previous.path, tree: [], sourceCategory: previous.sourceCategory,
                observedAt: new Date().toISOString(), stableDedupeKey: eventKey(previous.providerItemId, 'deleted', previous.fingerprint),
            };
            if (!this.store.hasEvent(event.stableDedupeKey)) {
                await this.options.onEvent?.(event);
                this.store.saveEvent(event);
                this.store.saveItem({ ...previous, tree: previous.tree || [], lastAction: 'deleted', updatedAt: event.observedAt });
                events.push(event);
            }
        }
        this.store.saveCursor(mode, new Date().toISOString());
        return events;
    }
    /** Reconciles Arr command state after a crash or an interrupted poll. */
    async pollPendingCommands() {
        for (const item of this.store.listItems()) {
            if (!item.commandId || item.terminalStatus === 'completed' || item.terminalStatus === 'failed')
                continue;
            try {
                const command = await this.arr.getCommand(this.options.routeFor(item.sourceCategory), item.commandId);
                this.store.saveItem({ ...item, terminalStatus: command.status, updatedAt: new Date().toISOString() });
                if (command.status === 'failed') {
                    await this.options.onReview?.({
                        provider: 'alldebrid', providerItemId: item.providerItemId, action: item.lastAction,
                        path: item.path, tree: item.tree || [], sourceCategory: item.sourceCategory,
                        observedAt: new Date().toISOString(),
                        stableDedupeKey: eventKey(item.providerItemId, item.lastAction, item.fingerprint),
                    }, new Error(`Arr command ${item.commandId} failed`));
                }
            }
            catch {
                // A transient status failure is retried on the next reconciliation.
            }
        }
    }
    makeEvent(item, action, fp) {
        const category = categoryFor(item);
        return {
            provider: 'alldebrid', providerItemId: item.providerItemId, action,
            path: item.files[0].path, tree: item.files, sourceCategory: category,
            observedAt: item.observedAt, stableDedupeKey: eventKey(item.providerItemId, action, fp),
        };
    }
    async dispatch(event, item, fp) {
        if (this.store.hasEvent(event.stableDedupeKey))
            return;
        await this.options.onEvent?.(event);
        if (this.options.dryRun) {
            this.store.saveEvent(event);
            this.store.saveItem({ providerItemId: item.providerItemId, fingerprint: fp, path: event.path, tree: event.tree, sourceCategory: event.sourceCategory, lastAction: event.action, updatedAt: event.observedAt });
            return;
        }
        const route = this.options.routeFor(event.sourceCategory);
        let lastError;
        for (let attempt = 1; attempt <= (this.options.maxAttempts || 3); attempt++) {
            try {
                const command = await this.arr.submitScan(route, event);
                this.store.saveEvent(event, command);
                this.store.saveItem({ providerItemId: item.providerItemId, fingerprint: fp, path: event.path, tree: event.tree, sourceCategory: event.sourceCategory, lastAction: event.action, commandId: command.commandId, terminalStatus: command.status, updatedAt: event.observedAt });
                return;
            }
            catch (error) {
                lastError = error;
            }
        }
        const error = lastError instanceof Error ? lastError : new Error(String(lastError));
        await this.options.onReview?.(event, error);
        throw error;
    }
}
exports.CineCircleAllDebridIntake = CineCircleAllDebridIntake;
/**
 * Testable scheduler for the fork worker. It is intentionally not started by
 * the application entry point; CineCircle wiring must explicitly opt in.
 */
class CineCircleAllDebridReconciliationWorker {
    constructor(intake, intervals) {
        this.intake = intake;
        this.intervals = intervals;
    }
    runRecent() { return this.intake.reconcile('recent', this.intervals.recentLimit || 30); }
    runFull() { return this.intake.reconcile('full'); }
    start() {
        if (this.recentTimer || this.fullTimer)
            return;
        this.runRecent().catch(() => undefined);
        this.runFull().catch(() => undefined);
        this.recentTimer = setInterval(() => { this.runRecent().catch(() => undefined); }, this.intervals.recentMs);
        this.fullTimer = setInterval(() => { this.runFull().catch(() => undefined); }, this.intervals.fullMs);
    }
    stop() {
        if (this.recentTimer)
            clearInterval(this.recentTimer);
        if (this.fullTimer)
            clearInterval(this.fullTimer);
        this.recentTimer = undefined;
        this.fullTimer = undefined;
    }
}
exports.CineCircleAllDebridReconciliationWorker = CineCircleAllDebridReconciliationWorker;
