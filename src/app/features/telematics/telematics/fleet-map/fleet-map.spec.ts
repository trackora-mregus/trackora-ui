import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { Subject, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { Client } from '@stomp/stompjs';
import {
  FleetTrackingService,
  FleetTrackingSnapshot,
} from '../../../../core/services/fleet-tracking.service';
import { TelematicsService } from '../../../../core/services/telematics.service';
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
});
