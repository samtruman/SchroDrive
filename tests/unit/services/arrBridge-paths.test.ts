import { afterEach, describe, expect, test } from 'bun:test';
import { config } from '../../../src/core/config';
import { getArrVisibleMountPath } from '../../../src/services/arrBridge';

const originalMountBase = config.mountBase;
const originalArrMountBase = config.arrMountBase;

afterEach(() => {
  config.mountBase = originalMountBase;
  config.arrMountBase = originalArrMountBase;
});

describe('getArrVisibleMountPath', () => {
  test('preserves the existing target when Arr uses the same mount path', () => {
    config.mountBase = '/mnt/schrodrive';
    config.arrMountBase = '/mnt/schrodrive';

    expect(getArrVisibleMountPath('/mnt/schrodrive/alldebrid/__all__/Movie/file.mkv'))
      .toBe('/mnt/schrodrive/alldebrid/__all__/Movie/file.mkv');
  });

  test('maps nested provider paths to the Arr-visible mount prefix', () => {
    config.mountBase = '/mnt/schrodrive';
    config.arrMountBase = '/data/debrid';

    expect(getArrVisibleMountPath('/mnt/schrodrive/alldebrid/__all__/Season 01/Episode.mkv'))
      .toBe('/data/debrid/alldebrid/__all__/Season 01/Episode.mkv');
  });

  test('does not remap a path outside the provider mount', () => {
    config.mountBase = '/mnt/schrodrive';
    config.arrMountBase = '/data/debrid';

    expect(getArrVisibleMountPath('/other-mount/file.mkv')).toBe('/other-mount/file.mkv');
  });
});
