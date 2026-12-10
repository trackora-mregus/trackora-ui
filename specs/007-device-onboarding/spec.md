# Device onboarding and first fix

Additive Angular experience in existing vehicle detail. API must deploy first. Implementation is tracked in issue #23; issue #3 retains its validation-only scope.

## Requirements

R1. Same-fleet authorized readers see neutral assignment state; only backend canAssign=true and AWAITING_ASSIGNMENT admits a serial entry. No inventory, role inference, or operator provisioning UI.
R2. GET /api/vehicles/{vehicleId}/telematics/onboarding returns canAssign, assignmentState (AWAITING_PROVISIONING, AWAITING_ASSIGNMENT, ASSIGNED, UNAVAILABLE), firstValidFixAt, lastValidFixAt, lastReportAt. Missing/malformed shape, 404, denied or failed lookup disables assignment. POST /api/telematics/devices sends vehicleId, provider GEOMETRIS, serialNumber, omitting externalDeviceId. Backend remains authoritative.
R3. Distinguish awaiting provisioning, assignment, first valid fix, fresh/stale valid fix, reports without new fix, unavailable clocks and reconnect. Device reports never prove connectivity or fresh coordinates. Retain existing truncated-minute 5/15 thresholds and accept a controllable clock.
R4. Cancel reads and pending assignment responses on vehicle/fleet switch, logout and destruction. Poll reads every 30 seconds with 20 second timeout; never poll writes or automatically retry writes. After uncertain writes require a read before a deliberate retry. Clear serial on scope change and submission.
R5. No new calls or controls in pilot mode. Backend deployment precedes UI. Old fleet DTOs lacking trusted lastValidFixAt show location age unknown; legacy recordedAt never proves freshness. Existing authorized markers remain last-known and use neutral styling unless an authoritative valid GPS clock exists.
R6. Synthetic tests only, no customer/device traffic, logging or persistence. Preserve REST tracking cancellation and history separation. No new WebSockets/dependencies.

## Acceptance

Exercise all states, invalid/future timestamps, report/fix separation, denied/malformed/404 reads, permission revocation, concurrent submission, scope switch, logout, late assignment, refresh recovery and pilot absence. Run focused Angular tests and compiler/template checks using cached dependencies. Document unavailable browser/hosted checks honestly. Roll back frontend alone if necessary; no backend or data rollback required.
