import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { finalize, Subject } from 'rxjs';
import { VehiclesComponent } from './vehicles.component';
import { VehicleService } from '../../../core/services/vehicle.service';
import { FleetContextService } from '../../../core/services/fleet-context.service';
import { PILOT_PRESENTATION } from '../../../core/config/pilot-presentation';
import { Vehicle } from '../../../shared/models/vehicle.models';
import { environment } from '../../../../environments/environment';

const api = environment.apiBaseUrl;
const fleets = ['synthetic-one', 'synthetic-two', 'synthetic-three'].map((id) => ({
  id,
  name: id,
  ownerUserId: 'synthetic-owner',
  createdAt: '2026-01-01',
}));
function vehicle(fleetId: string): Vehicle {
  return {
    id: fleetId + '-vehicle',
    fleetId,
    vin: fleetId + '-VIN',
    make: 'Synthetic',
    model: fleetId,
    year: 2026,
    licensePlate: fleetId + '-PLATE',
    currentMileage: 0,
    status: 'ACTIVE',
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  };
}
const one = vehicle(fleets[0].id);
const two = vehicle(fleets[1].id);
const three = vehicle(fleets[2].id);

describe('Vehicles latest fleet selection', () => {
  let fixture: ComponentFixture<VehiclesComponent>;
  let component: VehiclesComponent;
  let http: HttpTestingController;
  let destroyed: boolean;

  beforeEach(() => {
    localStorage.clear();
    destroyed = false;
    TestBed.configureTestingModule({
      imports: [VehiclesComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: PILOT_PRESENTATION, useValue: true },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(VehiclesComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    http.expectOne({ method: 'GET', url: api + '/fleets' }).flush(fleets);
    list(one.fleetId).flush([one]);
    fixture.detectChanges();
  });

  afterEach(() => {
    if (!destroyed) fixture.destroy();
    http.verify();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  function list(fleetId: string) {
    return http.expectOne({ method: 'GET', url: api + '/fleets/' + fleetId + '/vehicles' });
  }

  it('clears old rows immediately and cancels superseded HTTP during rapid switches', () => {
    expect(fixture.nativeElement.textContent).toContain(one.vin);
    component.onFleetChange(two.fleetId);
    const previous = list(two.fleetId);
    expect(previous.cancelled).toBe(false);
    expect(component.vehicles()).toEqual([]);
    expect(component.loading()).toBe(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain(one.vin);

    component.onFleetChange(three.fleetId);
    const current = list(three.fleetId);
    expect(previous.cancelled).toBe(true);
    expect(component.vehicles()).toEqual([]);
    expect(component.loading()).toBe(true);
    expect(component.errorMessage()).toBeNull();
    expect(TestBed.inject(FleetContextService).selectedFleetId()).toBe(three.fleetId);

    current.flush([three]);
    fixture.detectChanges();
    expect(component.vehicles()).toEqual([three]);
    expect(component.loading()).toBe(false);
    expect(component.errorMessage()).toBeNull();
    expect(fixture.nativeElement.textContent).toContain(three.vin);
    expect(fixture.nativeElement.textContent).not.toContain(one.vin);
    expect(fixture.nativeElement.textContent).not.toContain(two.vin);
    http.expectNone(() => true);
  });

  it.each([
    { outcome: 'success', timing: 'before' },
    { outcome: 'error', timing: 'before' },
    { outcome: 'success', timing: 'after' },
    { outcome: 'error', timing: 'after' },
  ] as const)(
    'ignores old $outcome $timing the current response without changing rows/loading/error',
    ({ outcome, timing }) => {
      // The controlled old source can emit after cancellation; the HTTP mock
      // separately verifies actual request cancellation in the rapid-switch case.
      const old = new Subject<Vehicle[]>();
      const unsubscribed = vi.fn();
      vi.spyOn(TestBed.inject(VehicleService), 'getFleetVehicles').mockReturnValueOnce(
        old.pipe(finalize(unsubscribed)),
      );
      component.onFleetChange(two.fleetId);
      component.onFleetChange(three.fleetId);
      const current = list(three.fleetId);
      expect(unsubscribed).toHaveBeenCalledOnce();

      if (timing === 'after') current.flush([three]);
      if (outcome === 'success') old.next([two]);
      else old.error(new HttpErrorResponse({ status: 403 }));

      expect(component.vehicles()).toEqual(timing === 'after' ? [three] : []);
      expect(component.loading()).toBe(timing !== 'after');
      expect(component.errorMessage()).toBeNull();

      if (timing === 'before') current.flush([three]);
      fixture.detectChanges();
      expect(component.vehicles()).toEqual([three]);
      expect(component.loading()).toBe(false);
      expect(component.errorMessage()).toBeNull();
      expect(fixture.nativeElement.textContent).not.toContain(two.vin);
      http.expectNone(() => true);
    },
  );

  it('retains the current error and allows refresh to retry the selected fleet', () => {
    component.onFleetChange(two.fleetId);
    list(two.fleetId).flush({}, { status: 403, statusText: 'Forbidden' });
    expect(component.vehicles()).toEqual([]);
    expect(component.loading()).toBe(false);
    expect(component.errorMessage()).toBe('Unable to load vehicles.');

    component.refresh();
    expect(component.loading()).toBe(true);
    expect(component.errorMessage()).toBeNull();
    list(two.fleetId).flush([two]);
    expect(component.vehicles()).toEqual([two]);
    expect(component.loading()).toBe(false);
    expect(component.errorMessage()).toBeNull();
    http.expectNone(() => true);
  });

  it('retains rows during same-fleet refresh and accepts an empty current result', () => {
    component.refresh();
    const previous = list(one.fleetId);
    expect(component.vehicles()).toEqual([one]);
    expect(component.loading()).toBe(true);
    component.refresh();
    expect(previous.cancelled).toBe(true);
    expect(component.vehicles()).toEqual([one]);
    expect(component.loading()).toBe(true);
    list(one.fleetId).flush([]);
    expect(component.vehicles()).toEqual([]);
    expect(component.loading()).toBe(false);
    expect(component.errorMessage()).toBeNull();
    http.expectNone(() => true);
  });

  it('cancels the active list read when the page is destroyed', () => {
    component.onFleetChange(two.fleetId);
    const pending = list(two.fleetId);
    fixture.destroy();
    destroyed = true;
    expect(pending.cancelled).toBe(true);
    expect(component.vehicles()).toEqual([]);
    expect(component.errorMessage()).toBeNull();
    http.expectNone(() => true);
  });
});
