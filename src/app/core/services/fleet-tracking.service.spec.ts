import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { Observable, Subject, Subscriber, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@stomp/stompjs';
import { AuthService } from '../auth/auth.service';
import { TelematicsService } from './telematics.service';
import { FleetTrackingService, FleetTrackingSnapshot } from './fleet-tracking.service';
import { FleetTelematicsLocation } from '../../shared/models/fleet-map.models';

const row: FleetTelematicsLocation = {
  vehicleId: 'synthetic-vehicle',
  status: 'ONLINE',
  label: '<img src=x onerror=alert(1)>',
  licensePlate: 'SYNTHETIC',
  latitude: 0,
  longitude: 0,
  speedMph: 0,
  engineTempF: null,
  batteryVoltage: null,
  odometerMiles: null,
  fuelLevelPercent: null,
  checkEngine: false,
  headingDegrees: 0,
  recordedAt: '2026-01-01T00:00:00Z',
};

describe('REST fleet tracking (mocked, no endpoint access)', () => {
  let service: FleetTrackingService;
  let logout: Subject<void>;
  let requests: Subject<FleetTelematicsLocation[]>[];
  let getFleetLocations: ReturnType<typeof vi.fn>;
  let states: FleetTrackingSnapshot[];
  let activate: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:01:00Z'));
    logout = new Subject<void>();
    requests = [];
    states = [];
    getFleetLocations = vi.fn(() => {
      const request = new Subject<FleetTelematicsLocation[]>();
      requests.push(request);
      return request;
    });
    activate = vi.spyOn(Client.prototype, 'activate').mockImplementation(() => undefined);
    vi.stubGlobal(
      'WebSocket',
      vi.fn(() => {
        throw new Error('Unexpected socket');
      }),
    );
    TestBed.configureTestingModule({
      providers: [
        { provide: TelematicsService, useValue: { getFleetLocations } },
        {
          provide: AuthService,
          useValue: { isAuthenticated: () => true, sessionEnded$: logout, logout: vi.fn() },
        },
      ],
    });
    service = TestBed.inject(FleetTrackingService);
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  function start(fleet = 'synthetic-fleet') {
    const subscription = service.watch(fleet).subscribe((value) => states.push(value));
    vi.advanceTimersByTime(0);
    return subscription;
  }
  function success(index: number, rows = [row]) {
    requests[index].next(rows);
    requests[index].complete();
  }

  it('establishes REST immediately and polls once each 30 seconds without sockets', () => {
    const subscription = start();
    success(0);
    vi.advanceTimersByTime(29999);
    expect(getFleetLocations).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(getFleetLocations).toHaveBeenCalledTimes(2);
    expect(activate).not.toHaveBeenCalled();
    expect(WebSocket).not.toHaveBeenCalled();
    subscription.unsubscribe();
  });
  it('shares a single fleet read and keeps the remaining consumer active', () => {
    const first = start();
    const second = service.watch('synthetic-fleet').subscribe();
    expect(getFleetLocations).toHaveBeenCalledTimes(1);
    first.unsubscribe();
    success(0);
    vi.advanceTimersByTime(30000);
    expect(getFleetLocations).toHaveBeenCalledTimes(2);
    second.unsubscribe();
    vi.advanceTimersByTime(90000);
    expect(getFleetLocations).toHaveBeenCalledTimes(2);
  });
  it('bounds hung requests to 20 seconds with no overlap or queued tick', () => {
    let active = 0;
    let maximum = 0;
    getFleetLocations.mockImplementation(
      () =>
        new Observable(() => {
          active++;
          maximum = Math.max(active, maximum);
          return () => {
            active--;
          };
        }),
    );
    const subscription = start();
    vi.advanceTimersByTime(19999);
    expect(active).toBe(1);
    vi.advanceTimersByTime(1);
    expect(active).toBe(0);
    expect(states.at(-1)?.phase).toBe('warning');
    vi.advanceTimersByTime(10000);
    expect(getFleetLocations).toHaveBeenCalledTimes(2);
    expect(maximum).toBe(1);
    subscription.unsubscribe();
    expect(active).toBe(0);
  });
  it('replaces authoritative nulls and clears authorized empty snapshots', () => {
    const subscription = start();
    success(0);
    vi.advanceTimersByTime(30000);
    success(1, [{ ...row, latitude: null, longitude: null, speedMph: null }]);
    expect(states.at(-1)?.locations[0].latitude).toBeNull();
    expect(states.at(-1)?.locations[0].speedMph).toBeNull();
    vi.advanceTimersByTime(30000);
    success(2, []);
    expect(states.at(-1)?.locations).toEqual([]);
    subscription.unsubscribe();
  });
  it('retains timestamped last-known data on transient failure and recovers on next valid success', () => {
    const subscription = start();
    success(0);
    const timestamp = states.at(-1)?.lastSuccessAt;
    vi.advanceTimersByTime(30000);
    requests[1].error(new HttpErrorResponse({ status: 503 }));
    expect(states.at(-1)).toMatchObject({
      phase: 'warning',
      locations: [row],
      lastSuccessAt: timestamp,
    });
    vi.advanceTimersByTime(30000);
    success(2, [{ ...row, latitude: 1 }]);
    expect(states.at(-1)?.phase).toBe('ready');
    expect(states.at(-1)?.locations[0].latitude).toBe(1);
    expect(states.at(-1)?.lastSuccessAt).not.toBe(timestamp);
    subscription.unsubscribe();
  });
  it('keeps invalid envelopes as refresh warnings rather than authorized empty', () => {
    const subscription = start();
    success(0);
    vi.advanceTimersByTime(30000);
    requests[1].next(null as unknown as FleetTelematicsLocation[]);
    expect(states.at(-1)).toMatchObject({ phase: 'warning', locations: [row] });
    subscription.unsubscribe();
  });
  it.each([401, 403, 404])(
    'clears and stops on a definitive fleet endpoint denial %s without global signout',
    (status) => {
      const subscription = start();
      success(0);
      vi.advanceTimersByTime(30000);
      requests[1].error(new HttpErrorResponse({ status }));
      expect(states.at(-1)).toMatchObject({ phase: 'denied', locations: [], lastSuccessAt: null });
      expect(subscription.closed).toBe(true);
      vi.advanceTimersByTime(90000);
      expect(getFleetLocations).toHaveBeenCalledTimes(2);
      expect(TestBed.inject(AuthService).logout).not.toHaveBeenCalled();
    },
  );
  it('cancels pending work and rejects delayed success after a delegated fleet inventory denial', () => {
    let pending!: Subscriber<FleetTelematicsLocation[]>;
    const cancel = vi.fn();
    getFleetLocations.mockImplementation(
      () =>
        new Observable<FleetTelematicsLocation[]>((observer) => {
          pending = observer;
          return cancel;
        }),
    );
    start();
    service.deny('synthetic-fleet');
    pending.next([row]);
    expect(cancel).toHaveBeenCalledOnce();
    expect(states.at(-1)?.phase).toBe('denied');
    expect(states.at(-1)?.locations).toEqual([]);
  });
  it('isolates other scope denials and ignores old responses after switching fleets', () => {
    const first = start();
    service.deny('other-fleet');
    expect(first.closed).toBe(false);
    first.unsubscribe();
    const second = start('new-fleet');
    requests[0].next([row]);
    expect(states.at(-1)?.locations).toEqual([]);
    success(1, []);
    expect(getFleetLocations).toHaveBeenLastCalledWith('new-fleet');
    second.unsubscribe();
  });
  it('cancels older polls and rechecks and accepts only the latest authoritative response', () => {
    const subscription = start();
    success(0);
    vi.advanceTimersByTime(30000);
    service.recheckAccess('synthetic-fleet');
    expect(requests[1].observed).toBe(false);
    expect(states.at(-1)).toMatchObject({ phase: 'rechecking', locations: [], lastSuccessAt: null });
    vi.advanceTimersByTime(0);
    service.recheckAccess('synthetic-fleet');
    expect(requests[2].observed).toBe(false);
    vi.advanceTimersByTime(0);
    requests[1].next([row]);
    requests[2].next([row]);
    expect(states.at(-1)?.phase).toBe('rechecking');
    success(3, []);
    expect(states.at(-1)).toMatchObject({ phase: 'ready', locations: [] });
    vi.advanceTimersByTime(30000);
    expect(requests).toHaveLength(5);
    subscription.unsubscribe();
  });

  it.each(['timeout', 'empty', 'malformed'])('keeps tracking hidden after an indeterminate %s', (kind) => {
    const subscription = start();
    success(0);
    service.recheckAccess('synthetic-fleet');
    vi.advanceTimersByTime(0);
    if (kind === 'empty') requests[1].complete();
    else if (kind === 'malformed') requests[1].next(null as unknown as FleetTelematicsLocation[]);
    else vi.advanceTimersByTime(20000);
    expect(states.at(-1)).toMatchObject({ phase: 'unresolved', locations: [], lastSuccessAt: null });
    expect(subscription.closed).toBe(false);
    vi.advanceTimersByTime(kind === 'timeout' ? 10000 : 30000);
    requests[2].error(new HttpErrorResponse({ status: 503 }));
    expect(states.at(-1)).toMatchObject({ phase: 'unresolved', locations: [] });
    vi.advanceTimersByTime(30000);
    success(3);
    expect(states.at(-1)).toMatchObject({ phase: 'ready', locations: [row] });
    subscription.unsubscribe();
  });

  it('clears on logout and cancels the active request and all future ticks', () => {
    const subscription = start();
    success(0);
    vi.advanceTimersByTime(30000);
    logout.next();
    requests[1].next([row]);
    expect(states.at(-1)).toMatchObject({ phase: 'signed-out', locations: [] });
    expect(subscription.closed).toBe(true);
    vi.advanceTimersByTime(90000);
    expect(getFleetLocations).toHaveBeenCalledTimes(2);
  });
  it('reloads through REST after the last consumer leaves and performs no unauthenticated read', () => {
    const first = start();
    success(0);
    first.unsubscribe();
    const second = start();
    expect(getFleetLocations).toHaveBeenCalledTimes(2);
    second.unsubscribe();
    vi.spyOn(TestBed.inject(AuthService), 'isAuthenticated').mockReturnValue(false);
    const third = start('unauthenticated-fleet');
    expect(third.closed).toBe(true);
    expect(getFleetLocations).toHaveBeenCalledTimes(2);
  });
});
