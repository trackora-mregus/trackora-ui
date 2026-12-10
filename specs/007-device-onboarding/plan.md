# Plan

Use a typed TelematicsService API and standalone vehicle-onboarding component inside the existing nonpilot vehicle-detail block. RxJS timers own scoped reads; component owns presentation and explicit write action. On scope change teardown invalidates responses. Reads replace permission; failures erase it. Confirm current permission immediately before each write; POST itself enforces it. Existing FleetTrackingService remains unchanged. Shared tracking presentation uses only optional authoritative lastValidFixAt for GPS age; preserve legacy marker separately. No new dependencies or transport.

Validation: cached Angular CLI targeted tests, application ngc, spec TypeScript, prettier and diff check. Full-suite/runtime qualification excluded by authorized scope. Review contract, cancellation, pilot and no sensitive artifacts before local commit.
