import { Injectable, inject } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import {
  Observable,
  ReplaySubject,
  Subject,
  catchError,
  defaultIfEmpty,
  defer,
  exhaustMap,
  filter,
  finalize,
  map,
  merge,
  of,
  scan,
  share,
  startWith,
  switchMap,
  take,
  takeWhile,
  timeout,
  timer,
} from 'rxjs';
import { AuthService } from '../auth/auth.service';
import { TelematicsService } from './telematics.service';
import { FleetTelematicsLocation } from '../../shared/models/fleet-map.models';

export interface FleetTrackingSnapshot {
  phase: 'loading' | 'ready' | 'warning' | 'rechecking' | 'unresolved' | 'denied' | 'signed-out';
  locations: FleetTelematicsLocation[];
  lastSuccessAt: number | null;
  checkedAt: number;
}
type Action =
  | { kind: 'success'; locations: FleetTelematicsLocation[] }
  | { kind: 'failure' | 'rechecking' | 'denied' | 'signed-out' };
export const emptyTracking = (): FleetTrackingSnapshot => ({
  phase: 'loading',
  locations: [],
  lastSuccessAt: null,
  checkedAt: Date.now(),
});

@Injectable({ providedIn: 'root' })
export class FleetTrackingService {
  private readonly api = inject(TelematicsService);
  private readonly auth = inject(AuthService);
  private readonly streams = new Map<string, Observable<FleetTrackingSnapshot>>();
  private readonly denials = new Subject<string>();
  private readonly rechecks = new Subject<string>();

  recheckAccess(fleetId: string): void {
    this.rechecks.next(fleetId);
  }

  deny(fleetId: string): void {
    this.denials.next(fleetId);
  }

  watch(fleetId: string): Observable<FleetTrackingSnapshot> {
    const existing = this.streams.get(fleetId);
    if (existing) return existing;
    const stream = defer(() => {
      if (!fleetId || !this.auth.isAuthenticated()) {
        return of<FleetTrackingSnapshot>({ ...emptyTracking(), phase: 'signed-out' });
      }
      const polling = () => timer(0, 30000).pipe(
        exhaustMap(() =>
          defer(() => this.api.getFleetLocations(fleetId)).pipe(
            timeout(20000),
            take(1),
            defaultIfEmpty(null),
            map((locations): Action => {
              // Reject malformed envelopes rather than treating them as authorized empty.
              if (
                !Array.isArray(locations) ||
                locations.some((row) => !row || typeof row.vehicleId !== 'string')
              )
                throw new Error('Invalid snapshot');
              return { kind: 'success', locations };
            }),
            catchError((error: unknown) =>
              of<Action>({
                kind:
                  error instanceof HttpErrorResponse && [401, 403, 404].includes(error.status)
                    ? 'denied'
                    : 'failure',
              }),
            ),
          ),
        ),
      );
      return merge(
        this.rechecks.pipe(
          filter((id) => id === fleetId),
          map(() => true),
          startWith(false),
          // An in-flight poll predates this check and must not restore access.
          switchMap((recheck) =>
            recheck ? polling().pipe(startWith<Action>({ kind: 'rechecking' })) : polling(),
          ),
        ),
        this.denials.pipe(
          filter((id) => id === fleetId),
          map((): Action => ({ kind: 'denied' })),
        ),
        this.auth.sessionEnded$.pipe(map((): Action => ({ kind: 'signed-out' }))),
      ).pipe(
        scan((previous: FleetTrackingSnapshot, action: Action): FleetTrackingSnapshot => {
          const checkedAt = Date.now();
          if (action.kind === 'success')
            return {
              phase: 'ready',
              locations: action.locations,
              lastSuccessAt: checkedAt,
              checkedAt,
            };
          if (action.kind === 'failure') {
            if (previous.phase === 'rechecking' || previous.phase === 'unresolved')
              return { phase: 'unresolved', locations: [], lastSuccessAt: null, checkedAt };
            return { ...previous, phase: 'warning', checkedAt };
          }
          return { phase: action.kind, locations: [], lastSuccessAt: null, checkedAt };
        }, emptyTracking()),
        startWith(emptyTracking()),
        takeWhile((state) => state.phase !== 'denied' && state.phase !== 'signed-out', true),
      );
    }).pipe(
      finalize(() => {
        if (this.streams.get(fleetId) === stream) this.streams.delete(fleetId);
      }),
      share({
        connector: () => new ReplaySubject<FleetTrackingSnapshot>(1),
        resetOnError: true,
        resetOnComplete: false,
        resetOnRefCountZero: true,
      }),
    );
    this.streams.set(fleetId, stream);
    return stream;
  }
}
