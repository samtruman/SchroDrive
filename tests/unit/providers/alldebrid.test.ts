import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { axiosIPv4 } from '../../../src/core/httpClient';
import { config } from '../../../src/core/config';
import { rateLimiter } from '../../../src/core/rateLimiter';
import { AllDebridProvider } from '../../../src/providers/alldebrid';
import { createHash } from 'node:crypto';

const originalPost = axiosIPv4.post;

function response(data: unknown) {
  return { data: { status: 'success', data } } as any;
}

describe('AllDebrid current magnet API', () => {
  let calls: Array<{ url: string; body: any }>;

  beforeEach(() => {
    calls = [];
    config.alldebridApiKey = 'unit-test-key';
    rateLimiter.clearCache(`alldebrid_torrents:${createHash('sha256').update('unit-test-key').digest('hex').slice(0, 16)}`);
    rateLimiter.setThrottleDelay('alldebrid', 0);
  });

afterEach(() => {
  axiosIPv4.post = originalPost;
  config.alldebridApiKey = '';
  rateLimiter.clearCache(`alldebrid_torrents:${createHash('sha256').update('unit-test-key').digest('hex').slice(0, 16)}`);
});

  test('adds a magnet without calling the obsolete selectFiles endpoint', async () => {
    axiosIPv4.post = async (url: string, body: any) => {
      calls.push({ url, body });
      return response({ magnets: [{ id: 123, ready: false }] });
    };

    const result = await new AllDebridProvider().addMagnet('magnet:?xt=urn:btih:abc');

    expect(result).toEqual({ id: '123' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('/v4/magnet/upload');
    expect(calls[0].url).not.toContain('selectFiles');
  });

  test('reports the provider response when upload returns no magnet ID', async () => {
    axiosIPv4.post = async (url: string, body: any) => {
      calls.push({ url, body });
      return response({ magnets: [{ magnet: 'magnet:?xt=urn:btih:no-id', error: { code: 'MAGNET_TOO_MANY_ACTIVE', message: 'Already have maximum allowed active magnets' } }] });
    };

    await expect(new AllDebridProvider().addMagnet('magnet:?xt=urn:btih:no-id'))
      .rejects.toThrow(
        'AllDebrid upload returned no magnet ID (status=success error=none itemError=Already have maximum allowed active magnets magnets=1 dataKeys=magnets)',
      );
  });

  test('uses the current upload/file-tree lifecycle for torrent uploads', async () => {
    axiosIPv4.post = async (url: string, body: any) => {
      calls.push({ url, body });
      return response({ files: [{ id: 456, ready: false }] });
    };

    const result = await new AllDebridProvider().addTorrentFile(Buffer.from('torrent'), 'fixture.torrent');

    expect(result).toEqual({ id: '456' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('/v4/magnet/upload/file');
    expect(calls[0].url).not.toContain('selectFiles');
  });

  test('flattens the current recursive file tree and preserves relative paths', async () => {
    axiosIPv4.post = async (url: string, body: any) => {
      calls.push({ url, body });
      if (url.includes('/magnet/status')) {
        return response({ magnets: [{ id: 789, filename: 'Release', statusCode: 4 }] });
      }
      return response({ magnets: [{
        id: 789,
        files: [
          { n: 'Movie.mkv', s: 100, l: 'https://alldebrid.test/file-mkv' },
          { n: 'Subs', e: [{ n: 'Movie.srt', s: 20, l: 'https://alldebrid.test/file-srt' }] },
        ],
      }] });
    };

    const dirs = await new AllDebridProvider().fetchDirectories();

    expect(dirs).toHaveLength(1);
    expect(dirs[0].files).toEqual([
      { id: 'Movie.mkv', name: 'Movie.mkv', size: 100 },
      { id: 'Subs/Movie.srt', name: 'Subs/Movie.srt', size: 20 },
    ]);
    expect(calls.map((call) => call.url)).toEqual([
      expect.stringContaining('/v4.1/magnet/status'),
      expect.stringContaining('/v4/magnet/files'),
    ]);
    expect(String(calls[1].body)).toContain('id%5B%5D=789');
  });

  test('exposes a file tree already ready while AllDebrid status is still finalising', async () => {
    axiosIPv4.post = async (url: string, body: any) => {
      calls.push({ url, body });
      if (url.includes('/magnet/status')) {
        return response({ magnets: [{ id: 790, filename: 'Dog.Stars.2160p.mkv', statusCode: 1 }] });
      }
      return response({ magnets: [{
        id: 790,
        files: [{ n: 'Dog.Stars.2160p.mkv', s: 2160, l: 'https://alldebrid.test/dog-stars-2160' }],
      }] });
    };

    const dirs = await new AllDebridProvider().fetchDirectories();

    expect(dirs).toHaveLength(1);
    expect(dirs[0].name).toBe('Dog.Stars.2160p.mkv');
    expect(dirs[0].files).toEqual([{ id: 'Dog.Stars.2160p.mkv', name: 'Dog.Stars.2160p.mkv', size: 2160 }]);
  });

  test('coalesces concurrent list and directory status requests', async () => {
    let statusCalls = 0;
    let fileTreeCalls = 0;
    axiosIPv4.post = async (url: string) => {
      calls.push({ url, body: null });
      if (url.includes('/magnet/status')) {
        statusCalls++;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return response({ magnets: [{ id: 789, filename: 'Release', statusCode: 4 }] });
      }
      fileTreeCalls++;
      return response({ magnets: [{ id: 789, files: [{ n: 'Movie.mkv', s: 10 }] }] });
    };

    const provider = new AllDebridProvider();
    await Promise.all([provider.listTorrents(), provider.fetchDirectories()]);
    expect(statusCalls).toBe(1);
    expect(fileTreeCalls).toBe(1);
  });

  test('cleans the in-flight status request after a timeout', async () => {
    let statusCalls = 0;
    axiosIPv4.post = async (url: string) => {
      if (url.includes('/magnet/status')) {
        statusCalls++;
        throw new Error('fixture timeout');
      }
      return response({ magnets: [] });
    };
    const provider = new AllDebridProvider();
    await provider.listTorrents();
    expect((provider as any).magnetStatusInFlight).toBeNull();
    expect(statusCalls).toBe(1);
  });

  test('permits a new status request after a non-rate-limit error', async () => {
    let statusCalls = 0;
    axiosIPv4.post = async (url: string) => {
      if (url.includes('/magnet/status')) {
        statusCalls++;
        if (statusCalls === 1) throw new Error('fixture failure');
        return response({ magnets: [] });
      }
      return response({ magnets: [] });
    };
    const provider = new AllDebridProvider();
    await provider.listTorrents();
    await provider.listTorrents();
    expect(statusCalls).toBe(2);
  });

  test('exposes the provider file tree for migration manifests', async () => {
    axiosIPv4.post = async (url: string, body: any) => {
      calls.push({ url, body });
      return response({ magnets: [{
        id: 789,
        files: [{ n: 'Fixture.Movie.2025.mkv', s: 100, l: 'https://alldebrid.test/file-mkv' }],
      }] });
    };

    const files = await new AllDebridProvider().getTorrentFileTree('789');

    expect(files).toEqual([{
      id: 'Fixture.Movie.2025.mkv',
      name: 'Fixture.Movie.2025.mkv',
      path: 'Fixture.Movie.2025.mkv',
      size: 100,
      selected: true,
    }]);
    expect(calls[0].url).toContain('/v4/magnet/files');
    expect(String(calls[0].body)).toContain('id%5B%5D=789');
  });

  test('resolves a file link from magnet/files rather than status.links', async () => {
    axiosIPv4.post = async (url: string, body: any) => {
      calls.push({ url, body });
      if (url.includes('/magnet/files')) {
        return response({ magnets: [{
          id: 789,
          files: [{ n: 'Movie.mkv', s: 100, l: 'https://alldebrid.test/file-mkv' }],
        }] });
      }
      if (url.includes('/link/unlock')) {
        return response({ link: 'https://cdn.alldebrid.test/movie' });
      }
      throw new Error(`Unexpected endpoint: ${url}`);
    };

    const url = await new AllDebridProvider().resolveDownloadUrl('789', 'Movie.mkv');

    expect(url).toBe('https://cdn.alldebrid.test/movie');
    expect(calls.map((call) => call.url)).toEqual([
      expect.stringContaining('/v4/magnet/files'),
      expect.stringContaining('/v4/link/unlock'),
    ]);
  });
  test('fresh inventory propagates outages instead of returning an empty list', async () => {
    axiosIPv4.post = async () => { throw new Error('fixture unavailable'); };
    await expect(new AllDebridProvider().listTorrents(true)).rejects.toThrow('fixture unavailable');
  });

  test('fresh inventory rejects stale cache while default callers retain fallback', async () => {
    const key = `alldebrid_torrents:${createHash('sha256').update('unit-test-key').digest('hex').slice(0, 16)}`;
    rateLimiter.setCache(key, [{ id: 123, filename: 'Cached.mkv', status: 'Ready', statusCode: 4 }]);
    axiosIPv4.post = async () => { throw new Error('fixture unavailable'); };
    const provider = new AllDebridProvider();
    await expect(provider.listTorrents(true)).rejects.toThrow('fixture unavailable');
    expect((await provider.listTorrents()).length).toBe(1);
  });

  test('does not classify a transport ENOTFOUND error as missing', async () => {
    axiosIPv4.post = async () => {
      const error = new Error('getaddrinfo ENOTFOUND api.alldebrid.com') as Error & { code?: string };
      error.code = 'ENOTFOUND';
      throw error;
    };

    const result = await new AllDebridProvider().getTorrentStatus('789');

    expect(result).toEqual({
      status: 'unknown',
      reason: 'getaddrinfo ENOTFOUND api.alldebrid.com',
    });
  });

  test('classifies AllDebrid 200 error payload for a deleted magnet as missing', async () => {
    axiosIPv4.post = async () => ({
      data: {
        status: 'error',
        error: { message: 'This magnet ID does not exists or is invalid' },
      },
    }) as any;

    expect(await new AllDebridProvider().getTorrentStatus('824779139')).toEqual({ status: 'missing' });
  });
});
