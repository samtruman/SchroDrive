import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { config } from '../../../src/core/config';
import { createStableSymlink, findBestMountMatch, getDownloadsPath, getProviderSourceSearchDirs } from '../../../src/services/arrBridge';

describe('ARR bridge symlink paths', () => {
  const originalMountBase = config.mountBase;
  const originalArrDownloadsPath = config.arrDownloadsPath;

  afterEach(() => {
    config.mountBase = originalMountBase;
    config.arrDownloadsPath = originalArrDownloadsPath;
  });

  test('uses the configured staging path and keeps the default fallback', () => {
    const mountBase = fs.mkdtempSync(path.join(os.tmpdir(), 'schrodrive-arr-path-'));
    config.mountBase = mountBase;
    config.arrDownloadsPath = '';
    expect(getDownloadsPath()).toBe(path.join(mountBase, 'downloads'));

    const customPath = path.join(mountBase, 'shared-downloads');
    config.arrDownloadsPath = customPath;
    expect(getDownloadsPath()).toBe(customPath);
  });

  test('uses only __all__ as the provider source for ARR discovery', () => {
    expect(getProviderSourceSearchDirs('/mnt/schrodrive/alldebrid')).toEqual([
      '/mnt/schrodrive/alldebrid/__all__',
    ]);
  });

  test('keeps the source valid after *arr moves the link and removes staging', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schrodrive-arr-link-'));
    const sourcePath = path.join(root, 'mount', 'provider', 'episode.mkv');
    const stagingPath = path.join(root, 'downloads', 'sonarr', 'release', 'episode.mkv');
    const importedPath = path.join(root, 'library', 'Show', 'Season 01', 'Show - S01E01.mkv');

    fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
    fs.writeFileSync(sourcePath, 'media');
    await createStableSymlink(sourcePath, stagingPath);

    expect(fs.readlinkSync(stagingPath)).toBe(sourcePath);
    fs.mkdirSync(path.dirname(importedPath), { recursive: true });
    fs.renameSync(stagingPath, importedPath);
    fs.rmSync(path.dirname(path.dirname(path.dirname(stagingPath))), { recursive: true, force: true });

    expect(fs.readlinkSync(importedPath)).toBe(sourcePath);
    expect(fs.readFileSync(importedPath, 'utf8')).toBe('media');
  });

  test('makes the shared staging parent writable for the *arr user', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schrodrive-arr-permissions-'));
    const sourcePath = path.join(root, 'mount', 'provider', 'episode.mkv');
    const stagingPath = path.join(root, 'downloads', 'sonarr', 'release', 'episode.mkv');

    fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
    fs.writeFileSync(sourcePath, 'media');
    await createStableSymlink(sourcePath, stagingPath);

    const mode = fs.statSync(path.dirname(stagingPath)).mode & 0o777;
    expect(mode).toBe(0o777);
  });

  test('prefers the exact season-pack directory over a matching episode file', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schrodrive-arr-pack-'));
    const mount = path.join(root, 'mount', 'alldebrid', '__all__');
    const pack = path.join(mount, 'Operazione.Speciale.Lioness.S03.ITA.ENG.2160p');
    fs.mkdirSync(pack, { recursive: true });
    fs.writeFileSync(path.join(pack, 'Lioness.S03E01.mkv'), 'episode 1');
    fs.writeFileSync(path.join(pack, 'Lioness.S03E02.mkv'), 'episode 2');
    fs.writeFileSync(path.join(mount, 'Operazione.Speciale.Lioness.S03E01.mkv'), 'single episode');

    const match = await findBestMountMatch(mount, 'Operazione.Speciale.Lioness.S03.ITA.ENG.2160p');
    expect(match?.path).toBe(pack);
    expect(match?.files.map(file => file.name).sort()).toEqual(['Lioness.S03E01.mkv', 'Lioness.S03E02.mkv']);
  });

  test('prefers an exact single file over a merely similar directory', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schrodrive-arr-file-'));
    const mount = path.join(root, 'mount');
    const similar = path.join(mount, 'Movie.2026.Extras');
    fs.mkdirSync(similar, { recursive: true });
    fs.writeFileSync(path.join(similar, 'bonus.mkv'), 'bonus');
    fs.writeFileSync(path.join(mount, 'Movie.2026.mkv'), 'feature');
    const match = await findBestMountMatch(mount, 'Movie.2026.mkv');
    expect(match?.files.map(file => file.name)).toEqual(['Movie.2026.mkv']);
  });

  test('matches an exact release file nested below a media category root', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schrodrive-arr-category-root-'));
    const mount = path.join(root, 'mount');
    const release = 'Dark.Matter.2024.S01E05.Senza.Mondo.ITA.ENG.1080p.ATVP.WEB-DL.DDP5.1.Atmos.H.264-MeM.GP.mkv';
    const source = path.join(mount, 'shows', release, release);
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, 'episode 5');

    const match = await findBestMountMatch(mount, release);
    expect(match?.path).toBe(path.join(mount, 'shows', release));
    expect(match?.files.map(file => file.name)).toEqual([release]);
  });

  test('does not use a media category root when the exact release directory exists below it', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schrodrive-arr-category-release-'));
    const mount = path.join(root, 'mount');
    const shows = path.join(mount, 'shows');
    const release = 'Dark.Matter.2024.S01E08.Giove.ITA.ENG.1080p.ATVP.WEB-DL.DDP5.1.Atmos.H.264-MeM.GP.mkv';
    fs.mkdirSync(path.join(shows, release), { recursive: true });
    fs.writeFileSync(path.join(shows, release, release), 'episode 8');
    fs.mkdirSync(path.join(shows, 'Unrelated.release'), { recursive: true });
    fs.writeFileSync(path.join(shows, 'Unrelated.release', 'other.mkv'), 'other');

    const match = await findBestMountMatch(mount, release);

    expect(match?.path).toBe(path.join(shows, release));
    expect(match?.files.map(file => file.name)).toEqual([release]);
  });

  test('does not let a broader pack win because it contains more files', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schrodrive-arr-specific-'));
    const mount = path.join(root, 'mount');
    const broadPack = path.join(mount, 'Example.Show.Complete.Series.Pack.ITA.ENG.2160p');
    const specificSeason = path.join(mount, 'Example.Show.S01.ITA.ENG.2160p');
    fs.mkdirSync(broadPack, { recursive: true });
    fs.mkdirSync(specificSeason, { recursive: true });
    for (let episode = 1; episode <= 4; episode += 1) {
      fs.writeFileSync(path.join(broadPack, `Example.Show.S01E0${episode}.mkv`), `pack ${episode}`);
    }
    fs.writeFileSync(path.join(specificSeason, 'Example.Show.S01E01.mkv'), 'specific');

    const match = await findBestMountMatch(mount, 'Example.Show.S01.ITA.ENG.2160p');
    expect(match?.path).toBe(specificSeason);
  });

  test('does not match an unrelated release that only shares technical tokens', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schrodrive-arr-unrelated-'));
    const mount = path.join(root, 'mount');
    const unrelated = path.join(mount, 'Backrooms.2026.iTA-ENG.Bluray.2160p.HEVC.HDR.x265-CYBER.mkv');
    fs.mkdirSync(unrelated, { recursive: true });
    fs.writeFileSync(path.join(unrelated, 'Backrooms.2026.iTA-ENG.Bluray.2160p.HEVC.HDR.x265-CYBER.mkv'), 'unrelated');

    const match = await findBestMountMatch(
      mount,
      'Odissea 2026 iTA ENG Bluray 2160p HEVC HDR x265 CYBER',
    );
    expect(match).toBeNull();
  });

  test('does not match a different title that shares a parenthesized year and release metadata', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schrodrive-arr-parenthesized-year-'));
    const mount = path.join(root, 'mount');
    const unrelated = path.join(mount, 'Matchbox the Movie (2026) 2160p H265 HDR DV iTA EnG AC3 Sub iTA EnG-MIRCrew.mkv');
    fs.mkdirSync(unrelated, { recursive: true });
    fs.writeFileSync(path.join(unrelated, path.basename(unrelated)), 'unrelated');

    const match = await findBestMountMatch(
      mount,
      'One Last Shot (2026) 2160p H265 HDR DV iTA EnG AC3 Sub iTA EnG-MIRCrew.mkv',
    );
    expect(match).toBeNull();
  });

  test('does not match an empty torrent name', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schrodrive-arr-empty-'));
    fs.writeFileSync(path.join(root, 'unrelated.mkv'), 'media');
    expect(await findBestMountMatch(root, '')).toBeNull();
  });
});
