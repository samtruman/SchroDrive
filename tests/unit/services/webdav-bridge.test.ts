import { describe, expect, test } from "bun:test";
import { registry } from "../../../src/providers";
import { WebDAVBridge } from "../../../src/services/webdavBridge";

describe("WebDAV bridge refresh coalescing", () => {
  test("ten concurrent directory requests perform one provider refresh", async () => {
    let calls = 0;
    const provider = {
      id: "fixture-webdav-coalescing",
      displayName: "Fixture WebDAV",
      isConfigured: () => true,
      isRateLimited: () => false,
      getWaitTime: () => 0,
      listTorrents: async () => [],
      fetchDirectories: async () => {
        calls++;
        await new Promise((resolve) => setTimeout(resolve, 15));
        return [{ id: "fixture", name: "Fixture", originalName: "Fixture", files: [] }];
      },
      addMagnet: async () => ({ id: "fixture" }),
      checkExisting: async () => false,
      isTorrentDead: () => false,
      deleteTorrent: async () => {},
      resolveDownloadUrl: async () => null,
    } as any;
    registry.register(provider);
    const bridge = new WebDAVBridge({ provider: provider.id, port: 0 });
    await Promise.all(Array.from({ length: 10 }, () => (bridge as any).getDirectories()));
    expect(calls).toBe(1);
  });

  test("restores the last directory inventory and refreshes in the background", async () => {
    const providerId = `fixture-webdav-persistent-${Date.now()}`;
    let calls = 0;
    const provider = {
      id: providerId,
      displayName: "Fixture Persistent WebDAV",
      isConfigured: () => true,
      isRateLimited: () => false,
      getWaitTime: () => 0,
      listTorrents: async () => [],
      fetchDirectories: async () => {
        calls++;
        await new Promise((resolve) => setTimeout(resolve, 15));
        return [{ id: "fixture", name: "Fixture", originalName: "Fixture", files: [] }];
      },
      addMagnet: async () => ({ id: "fixture" }),
      checkExisting: async () => false,
      isTorrentDead: () => false,
      deleteTorrent: async () => {},
      resolveDownloadUrl: async () => null,
    } as any;
    registry.register(provider);

    const first = new WebDAVBridge({ provider: providerId, port: 0 });
    await (first as any).getDirectories();
    expect(calls).toBe(1);

    const second = new WebDAVBridge({ provider: providerId, port: 0 });
    const started = Date.now();
    const restored = await (second as any).getDirectories();
    expect(Date.now() - started).toBeLessThan(100);
    expect(restored).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(calls).toBe(2);
  });

  test("forced refresh waits for a fresh provider inventory before returning", async () => {
    const providerId = `fixture-webdav-forced-${Date.now()}`;
    let listing = "old";
    let calls = 0;
    const provider = {
      id: providerId,
      displayName: "Fixture Forced WebDAV",
      isConfigured: () => true,
      isRateLimited: () => false,
      getWaitTime: () => 0,
      listTorrents: async () => [],
      fetchDirectories: async () => {
        calls++;
        await new Promise((resolve) => setTimeout(resolve, 15));
        return [{ id: listing, name: listing, originalName: listing, files: [] }];
      },
      addMagnet: async () => ({ id: "fixture" }),
      checkExisting: async () => false,
      isTorrentDead: () => false,
      deleteTorrent: async () => {},
      resolveDownloadUrl: async () => null,
    } as any;
    registry.register(provider);

    const bridge = new WebDAVBridge({ provider: providerId, port: 0 });
    await (bridge as any).getDirectories();
    listing = "new";

    const started = Date.now();
    await bridge.refresh();
    const refreshed = await (bridge as any).getDirectories();

    expect(Date.now() - started).toBeGreaterThanOrEqual(15);
    expect(calls).toBe(2);
    expect(refreshed[0].name).toBe("new");
  });

  test("targeted refresh preserves a ready torrent omitted from the full provider listing", async () => {
    const providerId = `fixture-webdav-targeted-${Date.now()}`;
    const provider = {
      id: providerId,
      displayName: "Fixture Targeted WebDAV",
      isConfigured: () => true,
      isRateLimited: () => false,
      getWaitTime: () => 0,
      listTorrents: async () => [],
      fetchDirectories: async () => [{ id: "old", name: "Old", originalName: "Old", files: [] }],
      addMagnet: async () => ({ id: "new" }),
      checkExisting: async () => false,
      isTorrentDead: () => false,
      deleteTorrent: async () => {},
      resolveDownloadUrl: async () => null,
    } as any;
    registry.register(provider);

    const bridge = new WebDAVBridge({ provider: providerId, port: 0 });
    await bridge.refresh();
    const refreshed = await bridge.refreshTorrent(
      { id: "new", name: "New.release.mkv", filename: "New.release.mkv" },
      [{ id: "file-1", name: "New.release.mkv", path: "New.release.mkv", size: 100, selected: true }],
    );

    expect(refreshed).toBe(true);
    const directories = await (bridge as any).getDirectories();
    expect(directories.map((directory: { id: string }) => directory.id)).toEqual(["old", "new"]);
  });
});
