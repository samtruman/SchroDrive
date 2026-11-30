import { expect, test } from 'bun:test';
import { mountRefreshDirectories } from '../../../src/services/arrBridge';

test('refreshes mount parent listings before release-specific paths', () => {
  expect(mountRefreshDirectories('Dark.Matter.S01E03.mkv')).toEqual([
    '/',
    '/__all__',
    '/shows',
    '/movies',
    '/__all__/Dark.Matter.S01E03.mkv',
    '/shows/Dark.Matter.S01E03.mkv',
    '/movies/Dark.Matter.S01E03.mkv',
    '/Dark.Matter.S01E03.mkv',
  ]);
});

test('sanitises separators in the release path segment', () => {
  expect(mountRefreshDirectories('folder/name.mkv')).toContain('/__all__/folder_name.mkv');
});
