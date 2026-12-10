import { InjectionToken } from '@angular/core';
import { reportingTime } from './tracking-presentation';

export type AssignmentState =
  | 'AWAITING_PROVISIONING'
  | 'AWAITING_ASSIGNMENT'
  | 'ASSIGNED'
  | 'UNAVAILABLE';
export interface DeviceOnboarding {
  canAssign: boolean;
  assignmentState: AssignmentState;
  firstValidFixAt: string | null;
  lastValidFixAt: string | null;
  lastReportAt: string | null;
}
export const ONBOARDING_CLOCK = new InjectionToken<() => number>('onboarding clock', {
  providedIn: 'root',
  factory: () => Date.now,
});
export const unavailableOnboarding = (): DeviceOnboarding => ({
  canAssign: false,
  assignmentState: 'UNAVAILABLE',
  firstValidFixAt: null,
  lastValidFixAt: null,
  lastReportAt: null,
});

export function parseOnboarding(value: unknown): DeviceOnboarding {
  if (typeof value !== 'object' || value === null) return unavailableOnboarding();
  const row = value as Record<string, unknown>;
  if (
    typeof row['canAssign'] !== 'boolean' ||
    typeof row['assignmentState'] !== 'string' ||
    !['AWAITING_PROVISIONING', 'AWAITING_ASSIGNMENT', 'ASSIGNED', 'UNAVAILABLE'].includes(
      String(row['assignmentState']),
    ) ||
    !['firstValidFixAt', 'lastValidFixAt', 'lastReportAt'].every(
      (key) => row[key] === null || typeof row[key] === 'string',
    )
  )
    return unavailableOnboarding();
  const assignmentState = row['assignmentState'] as AssignmentState;
  return {
    canAssign: row['canAssign'] === true && assignmentState === 'AWAITING_ASSIGNMENT',
    assignmentState,
    firstValidFixAt: row['firstValidFixAt'] as string | null,
    lastValidFixAt: row['lastValidFixAt'] as string | null,
    lastReportAt: row['lastReportAt'] as string | null,
  };
}

export function onboardingLabel(value: DeviceOnboarding, now: number): string {
  switch (value.assignmentState) {
    case 'AWAITING_PROVISIONING':
      return 'Awaiting device provisioning';
    case 'AWAITING_ASSIGNMENT':
      return 'Awaiting device assignment';
    case 'UNAVAILABLE':
      return 'Device onboarding unavailable';
  }
  const first = reportingTime(value.firstValidFixAt, now);
  const last = reportingTime(value.lastValidFixAt, now);
  if (value.firstValidFixAt === null && value.lastValidFixAt === null)
    return 'Awaiting first valid GPS fix';
  if (first === null || last === null || first > last) return 'Location age unknown';
  const age = Math.floor((now - last) / 60000);
  return age <= 5 ? 'Fresh GPS fix' : age <= 15 ? 'Stale GPS fix' : 'GPS fix overdue';
}
export function reportLabel(value: DeviceOnboarding, now: number): string {
  if (value.assignmentState !== 'ASSIGNED') return 'Report time unavailable';
  const report = reportingTime(value.lastReportAt, now);
  const fix = reportingTime(value.lastValidFixAt, now);
  const first = reportingTime(value.firstValidFixAt, now);
  if (report === null) return 'Report time unavailable';
  const age = Math.floor((now - report) / 60000);
  const recency =
    age <= 5 ? 'Recent device report' : age <= 15 ? 'Stale device report' : 'Device report overdue';
  const awaitingFirst = value.firstValidFixAt === null && value.lastValidFixAt === null;
  const reportAfterKnownFix = first !== null && fix !== null && first <= fix && report > fix;
  return (
    recency + (awaitingFirst || reportAfterKnownFix ? ' · Reports without a new valid GPS fix' : '')
  );
}
