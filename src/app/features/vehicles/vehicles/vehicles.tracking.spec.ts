import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { ActivatedRoute, provideRouter, convertToParamMap } from '@angular/router';
import { ReplaySubject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@stomp/stompjs';
import {
  FleetTrackingService,
  FleetTrackingSnapshot,
} from '../../../core/services/fleet-tracking.service';
import { PILOT_PRESENTATION } from '../../../core/config/pilot-presentation';
import { VehiclesComponent } from './vehicles.component';
import { VehicleDetailsComponent } from '../vehicle-details/vehicle-details.component';
import { environment } from '../../../../environments/environment';
import { FleetTelematicsLocation } from '../../../shared/models/fleet-map.models';

const vehicle = {
  id: 'synthetic-vehicle',
  fleetId: 'synthetic-fleet',
  vin: 'SYNTHETIC',
  make: 'Synthetic',
  model: 'Test',
  year: 2026,
  licensePlate: 'SYNTHETIC',
  currentMileage: 0,
  status: 'ACTIVE',
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
};
const row: FleetTelematicsLocation = {
  vehicleId: vehicle.id,
  status: 'ONLINE',
  label: 'Synthetic',
  licensePlate: 'SYNTHETIC',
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
describe('shared list/detail tracking and inventory boundary', () => {
  let snapshots: ReplaySubject<FleetTrackingSnapshot>;
  let http: HttpTestingController;
  let watch: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    localStorage.setItem('fleetwise_token', 'synthetic-session');
    snapshots = new ReplaySubject(1);
    watch = vi.fn(() => snapshots);
    vi.spyOn(Client.prototype, 'activate').mockImplementation(() => {
      throw new Error('Unexpected socket');
    });
    TestBed.configureTestingModule({
      imports: [VehiclesComponent, VehicleDetailsComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: PILOT_PRESENTATION, useValue: false },
        { provide: FleetTrackingService, useValue: { watch, deny: vi.fn() } },
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({}) } } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => {
    http.verify();
    TestBed.resetTestingModule();
    localStorage.clear();
    vi.restoreAllMocks();
  });
  function list() {
    const fixture = TestBed.createComponent(VehiclesComponent);
    fixture.detectChanges();
    http.expectOne(`${environment.apiBaseUrl}/fleets`).flush([
      {
        id: vehicle.fleetId,
        name: 'Synthetic',
        ownerUserId: 'synthetic-owner',
        createdAt: '2026-01-01',
      },
    ]);
    http.expectOne(`${environment.apiBaseUrl}/fleets/${vehicle.fleetId}/vehicles`).flush([vehicle]);
    return fixture;
  }
  function emit(
    locations: FleetTelematicsLocation[],
    phase: FleetTrackingSnapshot['phase'] = 'ready',
  ) {
    snapshots.next({ phase, locations, checkedAt: Date.now(), lastSuccessAt: 1 });
  }
  it('keeps unknown ignition, position and reporting labels consistent across list/detail/reload', () => {
    const inventory = list();
    const detail = TestBed.createComponent(VehicleDetailsComponent);
    detail.detectChanges();
    detail.componentInstance.vehicle.set({ ...vehicle, status: 'ACTIVE' });
    detail.componentInstance.loadLatestTelematics(vehicle.id);
    emit([row]);
    expect(inventory.componentInstance.trackingFor(vehicle.id)).toEqual(
      detail.componentInstance.latestTelematics(),
    );
    expect(inventory.componentInstance.positionText(row)).toBe('0, 0');
    expect(inventory.componentInstance.reportingLabel(row)).toBe('Location age unknown');
    expect(detail.componentInstance.reportingLabel(row)).toBe('Location age unknown');
    expect(detail.componentInstance.ignitionLabel()).toBe('Unknown');
    emit([{ ...row, speedMph: 50 }]);
    expect(inventory.componentInstance.ignitionLabel()).toBe('Unknown');
    detail.destroy();
    const reopened = TestBed.createComponent(VehicleDetailsComponent);
    reopened.detectChanges();
    reopened.componentInstance.vehicle.set({ ...vehicle, status: 'ACTIVE' });
    reopened.componentInstance.loadLatestTelematics(vehicle.id);
    expect(reopened.componentInstance.ignitionLabel()).toBe('Unknown');
    expect(reopened.componentInstance.latestTelematics()?.speedMph).toBe(50);
    inventory.destroy();
    reopened.destroy();
  });
  it('retains authorized inventory/CRUD through tracking failures, empty results and scope denial', () => {
    const fixture = list();
    const component = fixture.componentInstance;
    emit([row]);
    emit([row], 'warning');
    fixture.detectChanges();
    expect(component.vehicles()).toHaveLength(1);
    expect(fixture.nativeElement.textContent).toContain('Refresh failed');
    emit([]);
    expect(component.trackingFor(vehicle.id)).toBeUndefined();
    expect(component.vehicles()).toHaveLength(1);
    emit([], 'denied');
    fixture.detectChanges();
    expect(component.vehicles()).toHaveLength(1);
    expect(fixture.nativeElement.querySelector('.create-card')).not.toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Tracking access unavailable');
    fixture.destroy();
  });
});
