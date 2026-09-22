# Production baseline

This branch records the backend source overlay executed by the deployed
SchroDrive runtime on 2026-09-22.

## Composition

- upstream base: `7eb405db26f087e86258e52111b08149e55d0820`
- runtime image: `schrodrive:cinecircle-arr-categories`
- backend: the complete mounted TypeScript overlay, verified file-for-file
  against the running deployment
- package manifest: verified equal to the mounted runtime manifest

## Scope and limitation

This is a backend deployment baseline, not a claim that the checked-in web
source exactly recreates the frontend currently compiled into the runtime
image. The deployed frontend must be reconstructed separately from an audited
source revision before publishing a new reproducible full image.

Runtime scripts, compose files, data, databases, backups, credentials, and
host-specific paths are intentionally excluded from this source branch.

## Validation

The backend source and package manifest were verified file-for-file against
the mounted runtime overlay. A local TypeScript typecheck was not completed:
the host kernel terminated it for out-of-memory pressure. This branch must be
typechecked in CI or on a host with sufficient available memory before it is
used as a build source.
