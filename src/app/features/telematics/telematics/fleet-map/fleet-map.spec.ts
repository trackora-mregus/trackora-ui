import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { Subject, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@stomp/stompjs';
import {
  FleetTrackingService,
  FleetTrackingSnapshot,
} from '../../../../core/services/fleet-tracking.service';
import { TelematicsService } from '../../../../core/services/telematics.service';
import { AuthService } from '../../../../core/auth/auth.service';
import { FleetTelematicsLocation, VehicleTrip } from '../../../../shared/models/fleet-map.models';
import { FleetMapComponent } from './fleet-map';

// Synthetic fixtures only; Leaflet/network initialization is replaced locally.
describe('FleetMapComponent authoritative REST compatibility', () => {
  it('replaces snapshots, preserves zero values, clears selection/history on missing coordinates and denial', async () => {
    const snapshots = new Subject<FleetTrackingSnapshot>();
    const lateHistory = new Subject<[]>();
    const activate = vi.spyOn(Client.prototype, 'activate').mockImplementation(() => undefined);
    vi.stubGlobal(
      'WebSocket',
      vi.fn(() => {
        throw new Error('Unexpected socket');
      }),
    );
    await TestBed.configureTestingModule({
      imports: [FleetMapComponent],
      providers: [
        {
          provide: ActivatedRoute,
          useValue: { paramMap: of(convertToParamMap({ fleetId: 'synthetic-fleet' })) },
        },
        { provide: TelematicsService, useValue: { getVehicleHistory: () => lateHistory } },
        { provide: FleetTrackingService, useValue: { watch: () => snapshots, deny: vi.fn() } },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(FleetMapComponent);
    const component = fixture.componentInstance;
    const internal = component as unknown as {
      initializeMap(): void;
      renderMarkers: ReturnType<typeof vi.fn>;
    };
    vi.spyOn(internal, 'initializeMap').mockImplementation(() => undefined);
    vi.spyOn(internal, 'renderMarkers').mockImplementation(() => undefined);
    fixture.detectChanges();
    const row = {
      vehicleId: 'synthetic-vehicle',
      status: 'ONLINE' as const,
      label: 'Synthetic',
      licensePlate: '',
      latitude: 0,
      longitude: 0,
      speedMph: 0,
      fuelLevelPercent: null,
      engineTempF: null,
      batteryVoltage: null,
      odometerMiles: null,
      checkEngine: false,
      headingDegrees: 0,
      recordedAt: '2026-01-01T00:00:00Z',
    };
    const emit = (
      locations: (typeof row)[] = [row],
      phase: FleetTrackingSnapshot['phase'] = 'ready',
    ) => snapshots.next({ phase, locations, checkedAt: Date.now(), lastSuccessAt: Date.now() });
    emit();
    expect(component.locations()[0]).toMatchObject({ latitude: 0, speedMph: 0 });
    component.selectedVehicle.set(row);
    component.selectedVehicleId.set(row.vehicleId);
    const trip = {
      startTime: row.recordedAt,
      endTime: row.recordedAt,
      pointCount: 1,
      maxSpeedMph: 0,
      avgSpeedMph: 0,
      durationMinutes: 0,
      distanceMiles: 0,
    };
    component.showTrip(trip);
    snapshots.next({
      phase: 'ready',
      locations: [{ ...row, latitude: null, longitude: null }],
      checkedAt: Date.now(),
      lastSuccessAt: Date.now(),
    });
    expect(component.selectedVehicle()).toBeNull();
    expect(component.selectedTrip()).toBeNull();
    expect(lateHistory.observed).toBe(false);
    emit([], 'denied');
    lateHistory.next([]);
    expect(component.locations()).toEqual([]);
    expect(component.trips()).toEqual([]);
    expect(activate).not.toHaveBeenCalled();
    expect(WebSocket).not.toHaveBeenCalled();
    fixture.destroy();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  describe('independent trip and fleet authorization', () => {
    const row = {
      vehicleId: 'synthetic-vehicle', label: 'Synthetic', latitude: 0, longitude: 0,
      recordedAt: '2026-01-01T00:00:00Z',
    } as FleetTelematicsLocation;
    const trip: VehicleTrip = {
      startTime: row.recordedAt, endTime: row.recordedAt, pointCount: 1,
      maxSpeedMph: 0, avgSpeedMph: 0, durationMinutes: 0, distanceMiles: 0,
    };
    type TripPage = { content: VehicleTrip[]; page: number; totalPages: number };
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it.each(['owner', 'member', 'revoked', 'unresolved'] as const)(
      'keeps the %s trip outcome separate from the authoritative fleet feed',
      async (scenario) => {
        const fleetReads: Subject<FleetTelematicsLocation[]>[] = [];
        const tripReads: Subject<TripPage>[] = [];
        const getFleetLocations = vi.fn(() => {
          const result = new Subject<FleetTelematicsLocation[]>();
          fleetReads.push(result);
          return result;
        });
        const getVehicleTrips = vi.fn(() => {
          const result = new Subject<TripPage>();
          tripReads.push(result);
          return result;
        });
        await TestBed.configureTestingModule({
          imports: [FleetMapComponent],
          providers: [
            { provide: ActivatedRoute, useValue: {
              paramMap: of(convertToParamMap({ fleetId: 'synthetic-fleet' })),
            } },
            { provide: AuthService, useValue: { isAuthenticated: () => true, sessionEnded$: new Subject<void>() } },
            { provide: TelematicsService, useValue: { getFleetLocations, getVehicleTrips } },
          ],
        }).compileComponents();
        vi.useFakeTimers();
        const fixture = TestBed.createComponent(FleetMapComponent);
        const component = fixture.componentInstance;
        const internal = component as unknown as {
          initializeMap(): void;
          renderMarkers(locations: FleetTelematicsLocation[]): void;
          loadTrips(vehicleId: string): void;
        };
        vi.spyOn(internal, 'initializeMap').mockImplementation(() => undefined);
        const render = vi.spyOn(internal, 'renderMarkers').mockImplementation(() => undefined);
        try {
          fixture.detectChanges();
          vi.advanceTimersByTime(0);
          fleetReads[0].next([row]);
          expect(component.locations()).toEqual([row]);
          component.selectedVehicle.set(row);
          component.selectedVehicleId.set(row.vehicleId);
          internal.loadTrips(row.vehicleId);
          expect(getVehicleTrips).toHaveBeenCalledWith(row.vehicleId, expect.any(String), expect.any(String), 5, 0, 10);
          if (scenario === 'owner') {
            tripReads[0].next({ content: [trip], page: 0, totalPages: 1 });
            expect(component.trips()).toEqual([trip]);
            expect(getFleetLocations).toHaveBeenCalledTimes(1);
            expect(component.locations()).toEqual([row]);
            return;
          }

          internal.loadTrips(row.vehicleId);
          expect(tripReads[0].observed).toBe(false);
          component.trips.set([trip]);
          component.selectedTrip.set(trip);
          vi.advanceTimersByTime(30000); // A poll issued before the trip failure.
          tripReads[1].error(new HttpErrorResponse({ status: 404 }));
          expect(component.selectedVehicleId()).toBeNull();
          expect(component.selectedTrip()).toBeNull();
          expect(component.trips()).toEqual([]);
          expect(component.tracking().phase).toBe('rechecking');
          expect(component.locations()).toEqual([]);
          expect(fleetReads[1].observed).toBe(false);
          vi.advanceTimersByTime(0);
          expect(getFleetLocations).toHaveBeenLastCalledWith('synthetic-fleet');
          expect(getFleetLocations).toHaveBeenCalledTimes(3);
          fleetReads[1].next([row]);
          tripReads[0].next({ content: [trip], page: 0, totalPages: 1 });
          expect(component.locations()).toEqual([]);
          expect(component.trips()).toEqual([]);
          if (scenario === 'member') {
            fleetReads[2].next([row]);
            expect(component.locations()).toEqual([row]);
            expect(render).toHaveBeenLastCalledWith([row]);
            expect(component.trips()).toEqual([]);
            vi.advanceTimersByTime(30000);
            expect(getFleetLocations).toHaveBeenCalledTimes(4);
          } else {
            fleetReads[2].error(new HttpErrorResponse({ status: scenario === 'revoked' ? 403 : 503 }));
            expect(component.tracking().phase).toBe(scenario === 'revoked' ? 'denied' : 'unresolved');
            expect(component.locations()).toEqual([]);
            expect(component.trips()).toEqual([]);
            expect(fleetReads[2].observed).toBe(false);
            if (scenario === 'revoked') {
              vi.advanceTimersByTime(90000);
              expect(getFleetLocations).toHaveBeenCalledTimes(3);
            }
          }
        } finally {
          fixture.destroy();
        }
      },
    );
  });
});
