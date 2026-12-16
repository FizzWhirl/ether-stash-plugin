# Triage Labels

The skills speak in terms of five canonical triage roles. This file maps those roles to the actual label strings used in this repo's issue tracker.

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | -------------------- | ---------------------------------------- |
| `needs-triage`             | `needs-triage`       | Maintainer needs to evaluate this issue  |
| `needs-info`               | `needs-info`         | Waiting on reporter for more information |
| `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
| `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
| `wontfix`                  | `wontfix`            | Will not be actioned                     |

When a skill mentions a role (e.g. "apply the AFK-ready triage label"), use the corresponding label string from this table.

Edit the "Label in our tracker" column to match whatever vocabulary you actually use.

## Labels that are not triage

| Label          | On            | Meaning                                                                                                                                                                                                                                             |
| -------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `no-changelog` | a pull request | It changes `src/`, `manifest.json` or `settings.schema.json` and no Owner or Viewer sees the change, so CHANGELOG.md gets no line. CI's CHANGELOG step passes on it (`.github/workflows/ci.yml`); `scripts/land-branch.sh <branch> --no-changelog` sets it. |

`ether-release`, `ether-breaks`, `client-release` and `client-breaks` are set by the workflows that
open those issues and pull requests (CONTRIBUTING.md, "Ether version" and "Stash and StashFlow
versions").
