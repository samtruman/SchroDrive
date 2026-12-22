import { afterAll, beforeAll, expect, test } from 'bun:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { config } from '../../../src/core/config';
import { closeDb, getDb } from '../../../src/core/db';
import { registry } from '../../../src/providers';
import { pollDebridStatus, scanMountsForCompleted, startArrBridge, stopArrBridge } from '../../../src/services/arrBridge';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sam7-status-'));
const saved = { dbPath: config.dbPath, mountBase: config.mountBase, arrMountBase: config.arrMountBase, arrBridgePort: config.arrBridgePort, providers: config.providers, arrDownloadsPath: config.arrDownloadsPath };
const hash = '7777777777777777777777777777777777777777';
let mode: 'unknown' | 'present' | 'missing' = 'unknown';
let statusCalls = 0;
let inventoryCalls = 0;

const fixtureProvider = {
  id: 'fixture-provider',
  displayName: 'Fixture provider',
  isConfigured: () => true,
  async getTorrentStatus() {
    statusCalls += 1;
    if (mode === 'unknown') return { status: 'unknown' as const, reason: 'fixture outage' };
    if (mode === 'missing') return { status: 'missing' as const };
    return { status: 'present' as const, torrent: { id: '123', name: 'Renamed.release.mkv', status: 'downloaded', progress: 100, bytes: 15450000000 } };
  },
  async listTorrentsWithStatus() {
    inventoryCalls += 1;
    throw new Error('provider-wide inventory must not be used');
  },
};

const record = (mountScanned = false) => ({
  hash,
  magnet: `magnet:?xt=urn:btih:${hash}`,
  name: 'Original release',
  state: mountScanned ? 'uploading' : 'error',
  progress: mountScanned ? 1 : 0,
  size: 0,
  addedOn: 1,
  completionOn: -1,
  category: 'radarr',
  tags: '',
  savePath: root,
  contentPath: root,
  providerResults: [{ provider: fixtureProvider.id, id: '123', success: true }],
  files: [],
  pollAttempts: 61,
  mountScanned,
});

function stored() {
  return JSON.parse((getDb().prepare('SELECT state_json FROM arr_tracked_torrents WHERE hash = ?').get(hash) as { state_json: string }).state_json);
}

async function seed(value: ReturnType<typeof record>) {
  await stopArrBridge();
  getDb().prepare('INSERT OR REPLACE INTO arr_tracked_torrents(hash,state_json,updated_at) VALUES(?,?,?)').run(hash, JSON.stringify(value), Date.now());
  await startArrBridge();
}

beforeAll(async () => {
  closeDb();
  config.dbPath = path.join(root, 'state.db');
  config.mountBase = path.join(root, 'mount');
  config.arrMountBase = config.mountBase;
  config.arrDownloadsPath = path.join(root, 'custom-staging');
  config.arrBridgePort = 18287;
  config.providers = [fixtureProvider.id];
  registry.register(fixtureProvider as any);
  await seed(record());
});

afterAll(async () => {
  await stopArrBridge();
  closeDb();
  Object.assign(config, saved);
  fs.rmSync(root, { recursive: true, force: true });
});

test('provider outage is checked by ID and does not use inventory polling', async () => {
  mode = 'unknown';
  statusCalls = 0;
  inventoryCalls = 0;
  await pollDebridStatus();
  expect(stored()).toMatchObject({ state: 'error', pollAttempts: 61, providerStatusError: 'fixture outage' });
  expect(statusCalls).toBe(1);
  expect(inventoryCalls).toBe(0);
});

test('present provider ID recovers the tracked torrent even when its name changed', async () => {
  mode = 'present';
  await seed({ ...record(), state: 'downloading' });
  await pollDebridStatus();
  expect(stored()).toMatchObject({ state: 'stalledDL', progress: 1, name: 'Renamed.release.mkv', size: 15450000000 });
  expect(inventoryCalls).toBe(0);
});

test('missing provider ID is terminal, while no provider-wide listing is requested', async () => {
  mode = 'missing';
  await seed({ ...record(), state: 'downloading' });
  await pollDebridStatus();
  expect(stored()).toMatchObject({ state: 'error', providerStatusError: 'provider item missing' });
  expect(inventoryCalls).toBe(0);
});

test('completed provider item is discovered locally and symlinked', async () => {
  mode = 'present';
  const source = path.join(config.mountBase, fixtureProvider.id, '__all__', 'Renamed.release.mkv');
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, 'fixture video');
  await seed({ ...record(), state: 'downloading' });
  await pollDebridStatus();
  await scanMountsForCompleted();
  const complete = stored();
  expect(complete).toMatchObject({ state: 'pausedUP', progress: 1, mountScanned: true, category: 'radarr' });
  const link = path.join(complete.contentPath, 'Renamed.release.mkv');
  expect(fs.readlinkSync(link)).toBe(source);
  expect(path.isAbsolute(fs.readlinkSync(link))).toBe(true);
});
