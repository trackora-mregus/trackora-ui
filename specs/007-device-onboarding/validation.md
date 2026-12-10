# Angular onboarding validation

Base: `ea55747ce7436a0b9ef9496e9cec809b54c5f7c5`. Validation was local for the `feature/23-device-onboarding` candidate. No deployment, customer records, real devices, alerts, runtime upgrades, new dependencies or WebSockets.

## Behavior and compatibility

The existing vehicle-detail Telematics tab contains a standalone onboarding panel, excluded from pilot mode. It reads the frozen onboarding contract, shows separate first/last GPS fix and report evidence, and admits serial entry only on an authoritative assignable response. Each explicit assignment rechecks permission, then calls the existing Geometris POST without externalDeviceId. Backend enforcement remains required for entitlement, tenant boundaries, claim locking and duplicate/conflicting claims.

Reads poll every 30 seconds, time out at 20 seconds, and clear permission on any failure or malformed response. Assignment is never retried automatically. An uncertain write clears permission and requires a deliberate status refresh before another submission. Serial input clears on submission, denial and scope change. Epoch and current vehicle/fleet checks reject late responses even before Angular's scope cleanup effect executes. Logout/destruction cancel pending HTTP and polling.

Existing fleet tracking cadence, sharing, access rechecks, map authorization and history separation are unchanged. Legacy recordedAt remains a last-known marker record clock. List/detail/map never use it for GPS freshness. Optional lastValidFixAt/lastReportAt fields are consumed conservatively; older responses that omit them display unknown GPS age and neutral markers. The separate onboarding response is never used to declare an old marker fresh. No backend fleet DTO expansion is required for this conservative behavior. A known first fix with an unattributable/null last-fix clock displays GPS age unknown; a recent report alone does not assert no new GPS fix. No-new-fix language requires known awaiting-first-fix evidence or a report strictly newer than a proven authoritative fix.

## Focused evidence

Broad focused selection before the final attribution review: **76 passed, 0 failed, 0 skipped, 8 spec files**. After that review, only the affected model spec was rerun: **16 passed, 0 failed, 0 skipped**. This adds one case, for 77 distinct validated cases across the current focused selection; the complete 77-case selection was not rerun. Both runs had empty stderr. Native cached Node v22.15.0, Angular CLI/build 21.2.10, compiler 21.2.12, TypeScript 5.9.3, Vitest 4.1.5. The reference and candidate package locks are identical (SHA-256 `61bf1cdb4d793febd8b658e5608ad92652744428fd871105cec229a4af6a43ad`). The previously accepted scratch Node SHA-256 remains `6a1137a572bc6648411bfe51032173a535e010576cad6da87547f414daa11fdb`.

| Spec                         | Passed |
| ---------------------------- | -----: |
| device-onboarding.models     |     15 |
| vehicle-onboarding.component |     15 |
| tracking-presentation        |      6 |
| fleet-tracking.service       |     17 |
| vehicle-map.component        |     10 |
| fleet-map                    |      5 |
| vehicles.tracking            |      2 |
| vehicle-details.pilot        |      6 |

New/extended evidence covers server-authorized form/POST shape, permission revocation, malformed/old API, denied/404/transient reads, read/write timeouts, deliberate read recovery, single concurrent submission, input changes before cleanup, vehicle/fleet switches, logout, destruction, provisioning/assignment/first-fix states, malformed/future/reversed timestamps, report/fix separation, authoritative stale GPS styling and pilot absence. HTTP tests terminate in Angular's mock backend; map initialization is mocked. These prove frontend behavior, not backend enforcement or live device compatibility.

Application/template ngc and spec TypeScript both passed with no diagnostics before the final pure report-label refinement; the affected Angular test build/type check passed after that refinement. Prettier passes for the service, all new feature TypeScript, shared presentation/tests and feature documents. Existing large templates/components retain their baseline formatting. `git diff --check` passes. No linter exists.

The focused runner used a clean isolated environment, no installs/downloads, network denied by a local sandbox, read-only source/dependencies, and disposable cache/output paths. An initial sandbox-profile syntax error prevented launch; it was corrected. Two focused iterations exposed an existing Material-tab test's newly required mock response and assertion timing; the fixture was corrected without weakening expectations. The complete 76-case focused selection passed before the last review refinement; the final affected model spec passes all 16 cases. The final no-emit checks required the scoped runner because the outer read-only sandbox prevented nested sandbox initialization; with network and all file writes denied, both completed successfully.

## Reproduction

Use the accepted cached executable as `TRACKORA_VALIDATION_NODE`; do not install or upgrade a runtime. From the repository root:

```sh
"$TRACKORA_VALIDATION_NODE" node_modules/@angular/compiler-cli/bundles/src/bin/ngc.js -p tsconfig.app.json --noEmit
"$TRACKORA_VALIDATION_NODE" node_modules/typescript/bin/tsc -p tsconfig.spec.json --noEmit
"$TRACKORA_VALIDATION_NODE" node_modules/@angular/cli/bin/ng.js test fleetwise-ui --watch=false --progress=false \
  --include=src/app/shared/models/device-onboarding.models.spec.ts \
  --include=src/app/shared/models/tracking-presentation.spec.ts \
  --include=src/app/features/vehicles/vehicle-details/vehicle-onboarding/vehicle-onboarding.component.spec.ts \
  --include=src/app/core/services/fleet-tracking.service.spec.ts \
  --include=src/app/features/vehicles/vehicle-details/vehicle-map/vehicle-map.component.spec.ts \
  --include=src/app/features/telematics/telematics/fleet-map/fleet-map.spec.ts \
  --include=src/app/features/vehicles/vehicles/vehicles.tracking.spec.ts \
  --include=src/app/features/vehicles/vehicle-details/vehicle-details.pilot.spec.ts \
  --reporters=default --reporters=json
```

Final attribution refinement command (the same isolated runner and sandbox):

```sh
"$TRACKORA_VALIDATION_NODE" node_modules/@angular/cli/bin/ng.js test fleetwise-ui --watch=false --progress=false \
  --include=src/app/shared/models/device-onboarding.models.spec.ts --reporters=default --reporters=json
```

## Review and remaining gates

Self-review against the repository code-review checklist found no remaining blocking frontend code defects. Independent review reconciled this contract against the backend candidate. This implementation is tracked in issue #23, not validation-only issue #3. API deployment must precede UI rollout. An older backend remains unavailable for assignment.

Not run: full unit suite, production bundle build, real-browser visual/keyboard inspection, hosted multi-tenant enforcement, real Geometris delivery/reconnect or the real Kia. Those checks are outside this focused synthetic scope; no production readiness is implied. Trusted operator provisioning remains an external prerequisite: the UI represents awaiting provisioning without bypassing it. Frontend rollback is independent of backend/data rollback. Production remains NO-GO.
