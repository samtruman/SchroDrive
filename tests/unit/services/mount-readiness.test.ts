import fs from "fs";
import os from "os";
import path from "path";
import { config } from "../../../src/core/config";
import { evaluateMountReadiness, refreshProviderMountCache } from "../../../src/services/mount";
import { organizeOnce } from "../../../src/services/organizer";

const mountInfoFor = (mountPath: string) => `42 24 0:42 / ${mountPath.replace(/ /g, "\\\\040")} rw,relatime - fuse.rclone rclone rw`;

describe("shared mount readiness guard", () => {
  test("refreshes only the provider VFS directories used by post-add materialization", async () => {
    const originalPort = config.mountRcloneRcPort;
    const originalProviders = config.providers;
    const originalFetch = globalThis.fetch;
    const requests: Array<{ url: string; body: any }> = [];

    try {
      config.mountRcloneRcPort = 9200;
      config.providers = ["alldebrid"];
      globalThis.fetch = (async (input, init) => {
        requests.push({ url: String(input), body: JSON.parse(String(init?.body || "{}")) });
        return new Response("{}", { status: 200 });
      }) as typeof fetch;

      await refreshProviderMountCache();

      expect(requests).toHaveLength(4);
      expect(requests.map((request) => request.url)).toEqual([
        "http://127.0.0.1:9200/vfs/refresh",
        "http://127.0.0.1:9200/vfs/refresh",
        "http://127.0.0.1:9200/vfs/refresh",
        "http://127.0.0.1:9200/vfs/refresh",
      ]);
      expect(requests.map((request) => request.body.dir)).toEqual(["/", "/__all__", "/movies", "/shows"]);
      expect(requests.every((request) => request.body.fs === "alldebrid:" && request.body.recursive === "false")).toBe(true);
    } finally {
      config.mountRcloneRcPort = originalPort;
      config.providers = originalProviders;
      globalThis.fetch = originalFetch;
    }
  });

  test("supports a one-shot startup-equivalent recursive refresh", async () => {
    const originalPort = config.mountRcloneRcPort;
    const originalProviders = config.providers;
    const originalFetch = globalThis.fetch;
    const requests: Array<{ url: string; body: any }> = [];

    try {
      config.mountRcloneRcPort = 9200;
      config.providers = ["alldebrid"];
      globalThis.fetch = (async (input, init) => {
        requests.push({ url: String(input), body: JSON.parse(String(init?.body || "{}")) });
        return new Response("{}", { status: 200 });
      }) as typeof fetch;

      await refreshProviderMountCache(undefined, undefined, { recursive: true });

      expect(requests).toHaveLength(1);
      expect(requests[0].body).toEqual({ fs: "alldebrid:", dir: "/", recursive: "true" });
    } finally {
      config.mountRcloneRcPort = originalPort;
      config.providers = originalProviders;
      globalThis.fetch = originalFetch;
    }
  });

  test("invalidates each provider view for targeted materialization", async () => {
    const originalPort = config.mountRcloneRcPort;
    const originalProviders = config.providers;
    const originalFetch = globalThis.fetch;
    const requests: Array<{ body: any }> = [];

    try {
      config.mountRcloneRcPort = 9200;
      config.providers = ["alldebrid"];
      globalThis.fetch = (async (_input, init) => {
        requests.push({ body: JSON.parse(String(init?.body || "{}")) });
        return new Response("{}", { status: 200 });
      }) as typeof fetch;

      await refreshProviderMountCache(["alldebrid"], [
        "/",
        "/__all__",
        "/shows",
        "/movies",
        "/__all__/Dark.Matter.S01E09",
      ]);

      expect(requests.map((request) => request.body.dir)).toEqual([
        "/",
        "/__all__",
        "/shows",
        "/movies",
        "/__all__/Dark.Matter.S01E09",
      ]);
      expect(requests.every((request) => request.body.recursive === "false")).toBe(true);
    } finally {
      config.mountRcloneRcPort = originalPort;
      config.providers = originalProviders;
      globalThis.fetch = originalFetch;
    }
  });

  test("ready mountpoint with a responding non-empty filesystem is ready", async () => {
    const result = await evaluateMountReadiness(["/mnt/media"], {
      platform: "linux",
      mountInfo: mountInfoFor("/mnt/media"),
      readDir: async () => ["provider"],
    });
    expect(result).toEqual({ ready: true, reason: "ready" });
  });

  test("existing directory without a mount entry is not ready", async () => {
    const result = await evaluateMountReadiness(["/mnt/media"], {
      platform: "linux",
      mountInfo: "42 24 0:42 / /mnt rw,relatime - ext4 /dev/sda rw",
      readDir: async () => ["provider"],
    });
    expect(result.reason).toBe("not-mounted");
  });

  test("empty observed mount is ready, while unavailable mount is fail-closed", async () => {
    const empty = await evaluateMountReadiness(["/mnt/media"], {
      platform: "linux",
      mountInfo: mountInfoFor("/mnt/media"),
      readDir: async () => [],
    });
    const unavailable = await evaluateMountReadiness(["/mnt/media"], {
      platform: "linux",
      mountInfo: mountInfoFor("/mnt/media"),
      readDir: async () => { throw new Error("EIO"); },
    });
    expect(empty).toEqual({ ready: true, reason: "ready" });
    expect(unavailable.reason).toBe("unavailable");
  });

  test("a later successful probe becomes ready and no longer fails closed", async () => {
    let available = false;
    const probe = {
      platform: "linux" as const,
      mountInfo: mountInfoFor("/mnt/media"),
      readDir: async () => available ? ["provider"] : [],
    };
    expect((await evaluateMountReadiness(["/mnt/media"], probe)).ready).toBe(true);
    available = true;
    expect((await evaluateMountReadiness(["/mnt/media"], probe)).ready).toBe(true);
  });

  test("organizer does not prune when the configured provider mount is not ready", async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "schrodrive-mount-guard-"));
    const organized = path.join(temp, "organized");
    const provider = path.join(temp, "provider");
    fs.mkdirSync(path.join(organized, "Movies"), { recursive: true });
    fs.mkdirSync(provider, { recursive: true });
    const stale = path.join(organized, "Movies", "stale.mkv");
    fs.symlinkSync(path.join(provider, "missing.mkv"), stale);

    const original = {
      organizedBase: config.organizedBase,
      mountBase: config.mountBase,
      providers: config.providers,
      runMount: config.runMount,
    };
    try {
      config.organizedBase = organized;
      config.mountBase = temp;
      config.providers = ["provider"];
      config.runMount = true;
      await organizeOnce();
      expect(fs.lstatSync(stale).isSymbolicLink()).toBe(true);
    } finally {
      config.organizedBase = original.organizedBase;
      config.mountBase = original.mountBase;
      config.providers = original.providers;
      config.runMount = original.runMount;
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  test("non-mount-dependent empty input has no mount guard failure", async () => {
    await expect(evaluateMountReadiness([])).resolves.toEqual({ ready: true, reason: "ready" });
  });

  test("ready and unavailable provider mounts are evaluated independently", async () => {
    const statuses = await Promise.all([
      evaluateMountReadiness(["/mnt/ready"], {
        platform: "linux",
        mountInfo: mountInfoFor("/mnt/ready"),
        readDir: async () => [],
      }),
      evaluateMountReadiness(["/mnt/unavailable"], {
        platform: "linux",
        mountInfo: mountInfoFor("/mnt/unavailable"),
        readDir: async () => { throw new Error("EIO"); },
      }),
    ]);
    expect(statuses[0].ready).toBe(true);
    expect(statuses[1].ready).toBe(false);
  });
});
