# ADR-0020: MIND is licensed under Apache-2.0

Status: accepted (2026-12-02)

## Context

M7 publishes MIND's generic extensions to ClawHub. Every package was marked `UNLICENSED`, which blocks reuse and makes a public package pointless. OpenClaw is MIT-licensed. The owner chose the licence.

## Decision

All of MIND is Apache-2.0: the repository, every workspace package and the published extensions. The root `LICENSE` holds the canonical text and `NOTICE` names the copyright holder. Each `package.json` says `"license": "Apache-2.0"`. The root package stays `"private": true`. Plugin manifests (`openclaw.plugin.json`) carry no licence field.

## Consequences

Anyone may use, modify and redistribute MIND, including commercially, if they keep the licence and notices. Apache-2.0 adds an express patent grant that MIT lacks, and it is compatible with OpenClaw's MIT licence. Contributions are licensed under the same terms unless a contributor says otherwise. A published extension carries `LICENSE` and `NOTICE` in its archive; `scripts/release-dry-run.sh` copies them in. Dependencies keep their own licences.
