import { FleetTelematicsLocation } from './fleet-map.models';

export function validPosition(
  value: { latitude: unknown; longitude: unknown } | null | undefined,
): value is { latitude: number; longitude: number } {
  return (
    typeof value?.latitude === 'number' &&
    Number.isFinite(value.latitude) &&
    Math.abs(value.latitude) <= 90 &&
    typeof value.longitude === 'number' &&
    Number.isFinite(value.longitude) &&
    Math.abs(value.longitude) <= 180
  );
}

export function reportingTime(value: string | null | undefined, now = Date.now()): number | null {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value,
    )
  )
    return null;
  const date = Date.parse(value.slice(0, 10) + 'T00:00:00Z');
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== value.slice(0, 10))
    return null;
  const time = Date.parse(value);
  return Number.isFinite(time) && time <= now ? time : null;
}

// Use the authoritative GPS clock only. Missing evidence in older DTOs stays unknown.
// Truncated-minute thresholds match existing scoped tracking (5 / 15 minutes).
export function reportingLabel(
  value: { lastValidFixAt?: string | null } | null | undefined,
  now = Date.now(),
): string {
  if (!value) return 'Position unavailable';
  const time = reportingTime(value.lastValidFixAt, now);
  if (time === null) return 'Location age unknown';
  const minutes = Math.floor((now - time) / 60000);
  return minutes <= 5 ? 'Fresh GPS fix' : minutes <= 15 ? 'Stale GPS fix' : 'GPS fix overdue';
}

export function deviceReportLabel(value: string | null | undefined, now = Date.now()): string {
  const time = reportingTime(value, now);
  if (time === null) return 'Report time unavailable';
  const minutes = Math.floor((now - time) / 60000);
  return minutes <= 5
    ? 'Recent device report'
    : minutes <= 15
      ? 'Stale device report'
      : 'Device report overdue';
}

export function positionText(value: FleetTelematicsLocation | null | undefined): string {
  return validPosition(value) ? `${value.latitude}, ${value.longitude}` : 'Unavailable';
}

export function reportedAtText(value: string | null | undefined, now = Date.now()): string {
  const time = reportingTime(value, now);
  return time === null ? 'Unavailable' : new Date(time).toLocaleString();
}

// The pinned REST DTO has no ignition field. Keep this independent of speed,
// administrative vehicle status, coordinates and reporting age.
export function ignitionLabel(): string {
  return 'Unknown';
}

export function textPopup(text: string): HTMLElement {
  const node = document.createElement('div');
  node.style.whiteSpace = 'pre-line';
  node.textContent = text;
  return node;
}

export function trackingPopup(value: FleetTelematicsLocation): HTMLElement {
  const node = document.createElement('div');
  node.style.whiteSpace = 'pre-line';
  node.textContent = `${value.label}\n${value.licensePlate ?? ''}\n${reportingLabel(value)}\nIgnition: ${ignitionLabel()}\nSpeed: ${value.speedMph ?? 'Unknown'} mph\nLast valid GPS fix: ${reportedAtText(value.lastValidFixAt)}\nLast device report: ${reportedAtText(value.lastReportAt)}\nLast-known marker record: ${reportedAtText(value.recordedAt)}`;
  return node;
}
