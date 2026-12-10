import { describe, expect, it } from 'vitest';
import {
  reportingLabel,
  reportedAtText,
  ignitionLabel,
  positionText,
  validPosition,
  trackingPopup,
} from './tracking-presentation';
import { FleetTelematicsLocation } from './fleet-map.models';

const now = Date.parse('2026-01-01T01:00:00Z');
const snapshot: FleetTelematicsLocation = {
  vehicleId: 'synthetic',
  status: 'ONLINE',
  label: '<img src=x onerror=alert(1)>',
  licensePlate: '<script>bad</script>',
  latitude: 0,
  longitude: 0,
  speedMph: 0,
  fuelLevelPercent: null,
  engineTempF: null,
  batteryVoltage: null,
  odometerMiles: null,
  checkEngine: false,
  headingDegrees: 0,
  recordedAt: new Date(now).toISOString(),
};
describe('tracking presentation evidence', () => {
  it('uses authoritative GPS time and the existing truncated minute thresholds', () => {
    const label = (age: number) =>
      reportingLabel({ lastValidFixAt: new Date(now - age * 60000).toISOString() }, now);
    expect(label(5.99)).toBe('Fresh GPS fix');
    expect(label(6)).toBe('Stale GPS fix');
    expect(label(15.99)).toBe('Stale GPS fix');
    expect(label(16)).toBe('GPS fix overdue');
  });
  it('keeps a missing row distinct from invalid/unavailable timestamps and never invents never-reported', () => {
    expect(reportingLabel(null, now)).toBe('Position unavailable');
    for (const value of ['', 'invalid', new Date(now + 1).toISOString()]) {
      expect(reportingLabel({ lastValidFixAt: value }, now)).toBe('Location age unknown');
      expect(reportedAtText(value, now)).toBe('Unavailable');
    }
  });
  it('never trusts a recent legacy marker clock as GPS evidence', () => {
    expect(reportingLabel(snapshot, now)).toBe('Location age unknown');
    expect(
      reportingLabel(
        { ...snapshot, lastValidFixAt: new Date(now - 16 * 60000).toISOString() },
        now,
      ),
    ).toBe('GPS fix overdue');
  });
  it('preserves zero coordinates and rejects missing/nonfinite/out-of-range positions', () => {
    expect(validPosition(snapshot)).toBe(true);
    expect(positionText(snapshot)).toBe('0, 0');
    for (const row of [
      { ...snapshot, latitude: null },
      { ...snapshot, longitude: NaN },
      { ...snapshot, latitude: 91 },
      { ...snapshot, longitude: 181 },
    ]) {
      expect(validPosition(row)).toBe(false);
      expect(positionText(row)).toBe('Unavailable');
    }
  });
  it('keeps explicit synthetic unknown ignition unknown across full replacement and serialization/reload', () => {
    const syntheticOnly = { ...snapshot, ignitionOn: null };
    for (const row of [
      syntheticOnly,
      { ...syntheticOnly, speedMph: 65 },
      JSON.parse(JSON.stringify(syntheticOnly)),
    ]) {
      expect(ignitionLabel()).toBe('Unknown');
      expect(trackingPopup(row).textContent).toContain('Ignition: Unknown');
    }
  });
  it('creates text DOM popups without interpreting untrusted labels or plates as HTML', () => {
    const popup = trackingPopup(snapshot);
    expect(popup.querySelector('img,script')).toBeNull();
    expect(popup.textContent).toContain(snapshot.label);
    expect(popup.textContent).toContain(snapshot.licensePlate);
  });
});
