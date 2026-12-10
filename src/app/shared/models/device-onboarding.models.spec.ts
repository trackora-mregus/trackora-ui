import { describe, expect, it } from 'vitest';
import {
  DeviceOnboarding,
  onboardingLabel,
  parseOnboarding,
  reportLabel,
  unavailableOnboarding,
} from './device-onboarding.models';
const now = Date.parse('2026-01-01T01:00:00Z');
const assigned: DeviceOnboarding = { ...unavailableOnboarding(), assignmentState: 'ASSIGNED' };
const at = (minutes: number) => new Date(now - minutes * 60000).toISOString();
describe('device onboarding evidence', () => {
  it.each([
    ['AWAITING_PROVISIONING', 'Awaiting device provisioning'],
    ['AWAITING_ASSIGNMENT', 'Awaiting device assignment'],
    ['UNAVAILABLE', 'Device onboarding unavailable'],
    ['ASSIGNED', 'Awaiting first valid GPS fix'],
  ] as const)('distinguishes %s', (assignmentState, label) => {
    expect(onboardingLabel({ ...assigned, assignmentState }, now)).toBe(label);
  });
  it.each([
    [5.99, 'Fresh GPS fix'],
    [6, 'Stale GPS fix'],
    [15.99, 'Stale GPS fix'],
    [16, 'GPS fix overdue'],
  ])('ages the actual GPS clock at %s minutes', (age, label) => {
    expect(
      onboardingLabel(
        {
          ...assigned,
          firstValidFixAt: at(30),
          lastValidFixAt: at(Number(age)),
          lastReportAt: at(0),
        },
        now,
      ),
    ).toBe(label);
  });
  it.each(['', 'invalid', '2026-02-30T00:00:00Z', '2026-01-01T01:00:01Z'])(
    'fails closed for malformed or future fix %s',
    (value) => {
      expect(
        onboardingLabel({ ...assigned, firstValidFixAt: at(30), lastValidFixAt: value }, now),
      ).toBe('Location age unknown');
    },
  );
  it('requires a proven ordered first fix boundary', () => {
    expect(onboardingLabel({ ...assigned, lastValidFixAt: at(0) }, now)).toBe(
      'Location age unknown',
    );
    expect(
      onboardingLabel({ ...assigned, firstValidFixAt: at(0), lastValidFixAt: at(30) }, now),
    ).toBe('Location age unknown');
  });
  it('keeps recent reports distinct from no fix and stale fixes', () => {
    for (const lastValidFixAt of [null, at(30)]) {
      const value = {
        ...assigned,
        firstValidFixAt: lastValidFixAt === null ? null : at(60),
        lastValidFixAt,
        lastReportAt: at(0),
      };
      expect(reportLabel(value, now)).toBe(
        'Recent device report · Reports without a new valid GPS fix',
      );
      expect(onboardingLabel(value, now)).not.toBe('Fresh GPS fix');
    }
    expect(reportLabel(assigned, now)).toBe('Report time unavailable');
  });
  it('keeps a report separate from an unattributable last-fix clock after a known first fix', () => {
    const value = {
      ...assigned,
      firstValidFixAt: at(60),
      lastValidFixAt: null,
      lastReportAt: at(0),
    };
    expect(reportLabel(value, now)).toBe('Recent device report');
    expect(onboardingLabel(value, now)).toBe('Location age unknown');
    expect(value.lastValidFixAt).toBeNull();
  });
  it('never accepts a legacy or malformed envelope as permission', () => {
    for (const value of [
      null,
      [],
      {},
      { canAssign: true },
      { ...assigned, assignmentState: 'OTHER' },
      { ...assigned, assignmentState: ['ASSIGNED'] },
      { ...assigned, canAssign: 'true' },
    ])
      expect(parseOnboarding(value)).toEqual(unavailableOnboarding());
    expect(parseOnboarding({ ...assigned, canAssign: true }).canAssign).toBe(false);
    expect(
      parseOnboarding({ ...assigned, assignmentState: 'AWAITING_ASSIGNMENT', canAssign: true })
        .canAssign,
    ).toBe(true);
  });
});
