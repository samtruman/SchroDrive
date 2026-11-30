# Provider reconciliation

SchröDrive's provider reconciliation layer is provider-agnostic. It consumes
the existing `DebridProvider` contract and never calls provider delete, repair,
or dead-scanner operations.

For provider items added directly to AllDebrid, reconciliation uses the same
download-staging contract as the qBittorrent-compatible Arr bridge. SchroDrive
creates temporary provider-backed symlinks below `ARR_DOWNLOADS_PATH/radarr`
or `ARR_DOWNLOADS_PATH/sonarr`, then submits `DownloadedMoviesScan` or
`DownloadedEpisodesScan`. Radarr/Sonarr owns the title match, final folder,
rename, and import. SchroDrive does not invent a canonical folder for this
path.

Before the scan command is sent, SchröDrive waits for every media file in the
provider tree to become visible and readable through the mounted provider path.
Video files are authoritative for readiness; subtitle, poster, and other
sidecar files are optional because the WebDAV bridge may expose them later or
not expose them at all. The worker polls until the files become visible and
reissues a targeted rclone VFS refresh with a cooldown while the mount is
materialising. There is no fixed per-file timeout that can prematurely defer a valid
event. The provider ID is checked periodically as a safety valve: an authoritative
provider-side deletion stops the wait and sends the event through the normal
review/retry path instead of blocking the worker forever. Pending events remain
persistent across restart, so a provider item
cannot be lost if the mount or provider is temporarily unavailable.

Provider item IDs are normalised before the status check. This also handles
legacy/persisted values that already contain the provider namespace more than
once (for example `alldebrid:alldebrid:824779139`), so an explicit provider
deletion is not mistaken for an unknown item and left waiting indefinitely.

At process startup, when `RUN_MOUNT=true`, SchröDrive also waits for the mount
roots themselves to be real, readable mountpoints before starting the organizer
watch or the provider-reconciliation worker. This prevents the first startup
scan from racing rclone/FUSE initialization. Configure the gate with
`STARTUP_MOUNT_READY_TIMEOUT_MS` (default 120 seconds) and
`STARTUP_MOUNT_READY_POLL_MS` (default 1 second). If the gate expires, the
dependent services start with their existing fail-closed guards and log the
reason and path that were still unavailable.

When a provider item is deleted, both staging and any existing Arr-library
symlinks are removed and the affected movie/series is rescanned. The standalone
organizer fallback remains available only when Arr integration is unavailable
or not configured.

The periodic organizer/reconciliation pass is idempotent: Sonarr/Radarr is
asked to rescan only when a symlink was created or moved, or when the
authoritative ARR library path was repaired. A pass that finds everything
already in the correct location does not enqueue another ARR scan.
TV specials are treated as season `0` and remain under `Season 00` in both
organizer and ARR reconciliation paths.

Normal provider additions are handled by the automatic reconciliation worker.
Every recent pass reads the lightweight provider torrent/ID list and compares
it with the persisted intake state: IDs present only in the provider are
additions, IDs missing from the provider are removals, and active known items
are eligible for a changed-tree check. Directory trees are fetched only for
new or active items; completed, unchanged items are not deep-scanned again.
The changed provider paths are then passed to the organizer without walking
the complete mount or pruning unrelated links. `RUN_ORGANIZER_WATCH` is
disabled by default in Docker and is reserved for intentional full recovery
scans. The Dashboard/provider refresh remains an explicit on-demand trigger,
not a prerequisite for normal automatic processing.

The automatic recovery schedule is deliberately split into two phases. A full
provider reconciliation runs once per day at the configured local time
(`PROVIDER_RECONCILIATION_FULL_TIME`, default `03:00`). After that provider
pass has completed, SchröDrive waits for
`ORGANIZER_RECONCILIATION_DELAY_MS` (default 30 minutes) and runs one complete
organizer pass. The organizer watch remains disabled, so this recovery job does
not scan every few minutes and does not create additional provider requests.
The provider worker serializes recent and full passes; a delayed organizer pass
cannot overlap another provider pass.

If a provider reuses an item ID after deletion, the persisted lifecycle state
allows the same file tree to be processed again; the previous `added` event is
not treated as a duplicate of the new post-deletion addition.
```text
provider listTorrents/fetchDirectories
  -> normalized snapshot and local SQLite diff
  -> mount-backed symlink in downloads/radarr or downloads/sonarr
  -> DownloadedMoviesScan / DownloadedEpisodesScan
  -> Radarr/Sonarr creates the final library path and imports the file
  -> Jellyfin sees the ARR-managed library
```

## Shared TMDb identity and Arr library paths

The Organizer uses a canonical TMDb-derived path only as its standalone
fallback (`Movies/<TMDb title> (year)` or `TV/<TMDb title> (year)/Season NN`)
and preserves the original release filename. The direct provider flow does
not use that fallback: ARR receives the staging path and owns the identity and
final folder decision.

This prevents a localized Arr title such as `Wolfs - Lupi Solitari (2024)`
from becoming a second library folder beside the ARR-managed folder. Provider
content remains on the mount and is never copied or deleted by reconciliation;
only the temporary staging symlink and ARR import lifecycle are involved.
Only paths below the configured download staging root are used for the direct
import path.


When both Radarr and Sonarr are configured with a URL and API key, the worker
starts automatically. `PROVIDER_RECONCILIATION_ENABLED=true` can still be used
to force it on, while an explicit `false` disables automatic activation.

## Bootstrap reconciliation edge cases

Provider mounts that expose category directories and an aggregate __all__ directory are scanned through the category directories only. Every direct, non-hidden category directory is eligible, including custom categories; the aggregate __all__ and compatibility links directories are never combined with authoritative roots. If no category root exists, __all__ (then links) is retained as a legacy fallback. This prevents an Arr-reconciled file from being imported a second time through an aggregate alias while preserving older provider layouts. Existing aggregate aliases are removed only when the corresponding category-root link is present in the same organised folder.

Alias reconciliation compares the complete provider-relative media path, not only the final filename. This keeps two different sources with the same leaf name from being treated as the same media item.

ARR parser identity is authoritative when Arr can parse the release filename and the parsed entity is configured. Without a parser match, a title match is accepted only when its year is equal or within +/-1 year; a distant year mismatch (for example, a remake with the same title) is not linked automatically. Arr metadata lookup remains the final identity fallback. Ambiguous or unresolved items are left unlinked, never placed in a guessed folder.
## Contract coverage

Every provider registered by SchröDrive implements the common provider
contract used by the worker: stable torrent IDs, normalized torrent files, a
completed virtual directory tree, and a provider mount path. Recent polling is
an optimization; full polling plus the local snapshot diff is the source of
truth.

| Provider | Contract adapter | Live reconciliation validation |
| --- | --- | --- |
| TorBox | common adapter | pending provider-backed test |
| Real-Debrid | common adapter | pending provider-backed test |
| AllDebrid | common adapter | validated with provider-backed Sonarr E2E |
| Premiumize | common adapter | pending provider-backed test |
| Debrid-Link | common adapter | pending provider-backed test |
| Deepbrid | common adapter | pending provider-backed test |
| Offcloud | common adapter | pending provider-backed test |
| Put.io | common adapter | pending provider-backed test |
| MegaDebrid | common adapter | pending provider-backed test |
| Seedr | common adapter | pending provider-backed test |
| PikPak | common adapter | pending provider-backed test |

“Common adapter” means the provider satisfies SchröDrive's existing interface;
it does not claim that a live account has been tested. A provider is skipped
when it is not configured or cannot expose a complete read-only snapshot.

The Arr library contains symlinks only. Provider content remains on the mount;
the reconciliation layer does not download or copy media to local storage.

## Mount refresh after provider additions

After SchröDrive adds a torrent directly to a provider, the provider mount is
refreshed before the reconciliation worker asks Radarr or Sonarr to scan. The
refresh targets the configured rclone remote and waits for the new provider
path to become visible. This prevents an ARR scan from racing the mount cache
and reporting a newly completed file as missing.

The same refresh is also performed by the dashboard/provider refresh path. A
dashboard refresh therefore re-reads the provider inventory and refreshes the
mount; it is not merely a client-side reload of cached cards. Existing files
are not copied or downloaded, and the ARR-visible result remains a symlink.

## Organizer and media-server refresh

After reconciliation makes a provider item available, the Organizer creates or
updates the corresponding symlink in the configured movie/series library. When
the Organizer actually changes the library, it can request a library refresh
for each configured media server independently:

- `REFRESH_JELLYFIN_ON_ADD=true` refreshes Jellyfin;
- `REFRESH_PLEX_ON_ADD=true` refreshes Plex.

Both settings default to enabled and are editable in Settings → Organizer.
They are evaluated only after a real symlink addition, replacement, or stale
entry removal; an unchanged periodic scan does not repeatedly refresh servers.
Missing credentials or an unreachable optional server do not block provider
reconciliation.

### Idempotent ARR path repair

When title/year matching is missing or ambiguous, reconciliation asks the configured Sonarr or Radarr \/api\/v3\/parse endpoint to resolve the release filename and then matches the returned ARR entity ID. TMDB remains the last fallback; genuinely unresolved identities stay in the review queue.

ARR reconciliation is safe to repeat. When an existing organized destination already points to the same provider source, the stale alias is removed instead of being retained as a duplicate. After an ARR move, empty season/title parent directories under the organized library are removed immediately; library roots such as Movies, TV, and Anime are preserved. The operation never removes provider content or a non-empty directory.

The older generic `REFRESH_LIBRARY_ON_ADD` setting is not the control for this
path. It must not be used as a substitute for the server-specific settings.


### Mount readiness and bounded targeted rclone refresh

When a provider reports a torrent complete, completion does not guarantee that
the WebDAV/rclone directory cache already exposes the file. Reconciliation
therefore requests a targeted rclone VFS refresh for the release and its
possible `__all__`, `shows`, and `movies` views, then waits for the specific
media file to become readable before notifying Radarr or Sonarr. It does not
call the global WebDAV bridge refresh endpoint, which would reload every
provider item for every ARR request. Set
`MOUNT_RCLONE_RC_PORT` (for example `5579`) to enable rclone's local RC
endpoint; the mount process starts it on loopback only.
The RC refresh invalidates only the relevant mount directory cache. This must
include nested AllDebrid paths such as `shows/Pack/Pack/file.mkv`; refreshing
only `shows/Pack` leaves the nested VFS entry stale. Reconciliation then waits
for the provider files to become readable before submitting the ARR command.

If the first refresh races provider/WebDAV materialisation, the same tracked
item is retried by the existing mount scanner with bounded backoff rather than
being dropped or refreshed continuously. There are at most seven local refresh
attempts per item (`0`, `10`, `20`, `30`, `60`, `120`, and `300` seconds), and
refreshes for the same provider are globally limited to one per minute. The
window is local cache invalidation only: it does not re-add the magnet, poll
the provider more frequently, or perform a full inventory. Once the file is
readable, the normal staging-symlink and targeted ARR import path continues;
after the bounded window expires, the item remains persistent and is logged for
the normal review/retry path.

The readiness paths are built from the provider's returned tree, not blindly
from the persisted event path. This matters for legacy events whose path may
already contain the pack directory twice (for example `Pack/Pack/file.mkv`)
while the provider tree correctly reports `Pack/file.mkv`. A basename-only
legacy tree still falls back to the event directory, so older fixtures and
events remain compatible without reintroducing the duplicate-pack lookup.
