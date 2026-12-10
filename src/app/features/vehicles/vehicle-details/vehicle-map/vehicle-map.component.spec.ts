import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ReplaySubject, Subject, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@stomp/stompjs';
import {
  FleetTrackingService,
  FleetTrackingSnapshot,
} from '../../../../core/services/fleet-tracking.service';
import { TelematicsService } from '../../../../core/services/telematics.service';
import { FleetTelematicsLocation } from '../../../../shared/models/fleet-map.models';
import { VehicleMapComponent } from './vehicle-map.component';

const restState: FleetTelematicsLocation = {
  vehicleId: 'vehicle-1',
  status: 'STALE',
  label: 'Truck 1',
  licensePlate: 'ABC123',
  latitude: 29,
  longitude: -82,
  speedMph: 40,
  engineTempF: 190,
  batteryVoltage: 12.5,
  odometerMiles: 1000,
  fuelLevelPercent: 60,
  checkEngine: true,
  headingDegrees: 90,
  recordedAt: '2026-09-25T12:00:00Z',
};

describe('VehicleMapComponent authoritative REST updates', () => {
  let component: VehicleMapComponent;
  let fixture: ComponentFixture<VehicleMapComponent>;
  let snapshots: ReplaySubject<FleetTrackingSnapshot>;
  let recheckAccess: ReturnType<typeof vi.fn>;
  let watch: ReturnType<typeof vi.fn>;
  let history: Subject<[]>;
  let render: ReturnType<typeof vi.spyOn>;
  let activate: ReturnType<typeof vi.spyOn>;
  function emit(
    locations: FleetTelematicsLocation[] = [restState],
    phase: FleetTrackingSnapshot['phase'] = 'ready',
  ) {
    snapshots.next({ phase, locations, lastSuccessAt: 1, checkedAt: Date.now() });
  }
  beforeEach(async () => {
    snapshots = new ReplaySubject(1);
    history = new Subject();
    emit();
    watch = vi.fn(() => snapshots);
    recheckAccess = vi.fn(() => emit([], 'rechecking'));
    activate = vi.spyOn(Client.prototype, 'activate').mockImplementation(() => undefined);
    vi.stubGlobal(
      'WebSocket',
      vi.fn(() => {
        throw new Error('Unexpected socket');
      }),
    );
    await TestBed.configureTestingModule({
      imports: [VehicleMapComponent],
      providers: [
        { provide: FleetTrackingService, useValue: { watch, recheckAccess } },
        {
          provide: TelematicsService,
          useValue: {
            getVehicleTrips: () => of({ content: [], page: 0, totalPages: 0 }),
            getVehicleHistory: () => history,
          },
        },
      ],
    }).compileComponents();
    fixture = createFixture();
    component = fixture.componentInstance;
  });
  afterEach(() => {
    fixture.destroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  function createFixture() {
    const current = TestBed.createComponent(VehicleMapComponent);
    current.componentRef.setInput('fleetId', 'fleet-1');
    current.componentRef.setInput('vehicleId', 'vehicle-1');
    const internal = current.componentInstance as unknown as {
      initializeMap(): void;
      observeMapSize(): void;
      renderCurrentMarker(state: FleetTelematicsLocation, center?: boolean): void;
    };
    vi.spyOn(internal, 'initializeMap').mockImplementation(() => undefined);
    vi.spyOn(internal, 'observeMapSize').mockImplementation(() => undefined);
    render = vi.spyOn(internal, 'renderCurrentMarker').mockImplementation(() => undefined);
    current.detectChanges();
    current.detectChanges();
    return current;
  }
  it('establishes authoritative snapshots, preserves zero values and replaces nulls without sockets', () => {
    expect(component.currentState()).toEqual(restState);
    expect(watch).toHaveBeenCalledWith('fleet-1');
    emit([
      {
        ...restState,
        latitude: 0,
        longitude: 0,
        speedMph: 0,
        fuelLevelPercent: null,
        checkEngine: false,
      },
    ]);
    expect(component.currentState()).toMatchObject({
      latitude: 0,
      longitude: 0,
      speedMph: 0,
      fuelLevelPercent: null,
      checkEngine: false,
    });
    expect(activate).not.toHaveBeenCalled();
    expect(WebSocket).not.toHaveBeenCalled();
  });
  it('keeps a recent legacy marker neutral and styles a stale authoritative GPS fix as stale', () => {
    const now = Date.now();
    emit([{...restState, recordedAt: new Date(now).toISOString()}]);
    fixture.detectChanges();
    let badge = fixture.nativeElement.querySelector('.status-badge') as HTMLElement;
    expect(badge.textContent).toContain('Location age unknown');
    expect(badge.classList.contains('online')).toBe(false);
    emit([{...restState, recordedAt: new Date(now).toISOString(), lastValidFixAt: new Date(now - 10 * 60000).toISOString()}]);
    fixture.detectChanges();
    badge = fixture.nativeElement.querySelector('.status-badge') as HTMLElement;
    expect(badge.textContent).toContain('Stale GPS fix');
    expect(badge.classList.contains('stale')).toBe(true);
    expect(badge.classList.contains('online')).toBe(false);
  });
  it('keeps history separate while REST snapshots advance and renders latest state on returning to Live', () => {
    vi.useFakeTimers();
    component.mapMode.set('HISTORY');
    const trip = {
      startTime: restState.recordedAt,
      endTime: restState.recordedAt,
      pointCount: 1,
      maxSpeedMph: 0,
      avgSpeedMph: 0,
      durationMinutes: 0,
      distanceMiles: 0,
    };
    component.selectedTrip.set(trip);
    component.playbackRunning.set(true);
    render.mockClear();
    emit([{ ...restState, latitude: 0, longitude: 0 }]);
    expect(render).not.toHaveBeenCalled();
    expect(component.selectedTrip()).toBe(trip);
    expect(component.playbackRunning()).toBe(true);
    component.showLiveMode();
    expect(render).toHaveBeenCalledWith(expect.objectContaining({ latitude: 0, longitude: 0 }));
    vi.runAllTimers();
  });
  it('honors auto-follow without recentering History', () => {
    render.mockClear();
    component.autoFollow.set(false);
    emit([{ ...restState, latitude: 1 }]);
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ latitude: 1 }), false);
    component.autoFollow.set(true);
    emit([{ ...restState, latitude: 2 }]);
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ latitude: 2 }), true);
    component.mapMode.set('HISTORY');
    render.mockClear();
    emit([{ ...restState, latitude: 3 }]);
    expect(render).not.toHaveBeenCalled();
  });
  it('centers retained valid coordinates when follow is enabled', () => {
    const panTo = vi.fn();
    Object.assign(component as object, { map: { panTo, closePopup: vi.fn(), remove: vi.fn() } });
    component.autoFollow.set(false);
    component.toggleAutoFollow();
    expect(panTo).toHaveBeenCalledWith(
      [restState.latitude, restState.longitude],
      expect.objectContaining({ animate: true }),
    );
  });
  it('cancels old history on input changes and rejects delayed old-scope success', () => {
    const trip = {
      startTime: restState.recordedAt,
      endTime: restState.recordedAt,
      pointCount: 1,
      maxSpeedMph: 0,
      avgSpeedMph: 0,
      durationMinutes: 0,
      distanceMiles: 0,
    };
    component.showTrip(trip);
    expect(history.observed).toBe(true);
    const previous = snapshots;
    snapshots = new ReplaySubject(1);
    const beforeSwitch = component.currentState();
    fixture.componentRef.setInput('fleetId', 'fleet-2');
    fixture.componentRef.setInput('vehicleId', 'vehicle-2');
    // Even before Angular runs effect cleanup, the captured scope must be rejected.
    previous.next({ phase: 'ready', locations: [{ ...restState, latitude: 88 }], lastSuccessAt: 1, checkedAt: 1 });
    expect(component.currentState()).toBe(beforeSwitch);
    fixture.detectChanges();
    expect(previous.observed).toBe(false);
    expect(history.observed).toBe(false);
    previous.next({ phase: 'ready', locations: [restState], lastSuccessAt: 1, checkedAt: 1 });
    expect(component.currentState()).toBeNull();
    expect(component.selectedTrip()).toBeNull();
  });
  it('clears old marker and selection for missing coordinates, authorized empty and denial', () => {
    const clear = vi.fn();
    Object.assign(component as object, {
      liveVehicleLayer: { clearLayers: clear },
      liveMarker: {},
    });
    emit([{ ...restState, latitude: null }]);
    expect(clear).toHaveBeenCalled();
    expect((component as unknown as { liveMarker?: unknown }).liveMarker).toBeUndefined();
    emit([]);
    expect(component.currentState()).toBeNull();
    emit([], 'denied');
    expect(component.trips()).toEqual([]);
    expect(component.errorMessage()).toBe('Tracking access unavailable.');
  });
  it('retains timestamped last-known on refresh warning and recovers with a new valid snapshot', () => {
    emit([restState], 'warning');
    expect(component.currentState()).toEqual(restState);
    expect(component.tracking().lastSuccessAt).toBe(1);
    expect(component.errorMessage()).toContain('Refresh failed');
    emit([{ ...restState, speedMph: null }]);
    expect(component.errorMessage()).toBeNull();
    expect(component.currentState()?.speedMph).toBeNull();
  });
  it('closes denied history and only restores the live marker from a new fleet snapshot', () => {
    const trip = {
      startTime: restState.recordedAt, endTime: restState.recordedAt, pointCount: 1,
      maxSpeedMph: 0, avgSpeedMph: 0, durationMinutes: 0, distanceMiles: 0,
    };
    component.mapMode.set('HISTORY');
    component.trips.set([trip]);
    component.showTrip(trip);
    expect(component.selectedTrip()).toBe(trip);
    render.mockClear();
    history.error(new HttpErrorResponse({ status: 404 }));
    expect(recheckAccess).toHaveBeenCalledOnce();
    expect(recheckAccess).toHaveBeenCalledWith('fleet-1');
    expect(component.mapMode()).toBe('LIVE');
    expect(component.trips()).toEqual([]);
    expect(component.selectedTrip()).toBeNull();
    expect(component.currentState()).toBeNull();
    expect(render).not.toHaveBeenCalled();
    emit([], 'unresolved');
    expect(component.errorMessage()).toContain('could not be verified');
    expect(component.currentState()).toBeNull();
    emit([restState]);
    expect(component.currentState()).toEqual(restState);
    expect(render).toHaveBeenLastCalledWith(restState, true);
    expect(component.selectedTrip()).toBeNull();
  });
  it('requests state for a reopened component and unsubscribes on destroy', () => {
    fixture.destroy();
    expect(snapshots.observed).toBe(false);
    fixture = createFixture();
    component = fixture.componentInstance;
    expect(watch).toHaveBeenCalledTimes(2);
    expect(component.currentState()).toEqual(restState);
  });
});
