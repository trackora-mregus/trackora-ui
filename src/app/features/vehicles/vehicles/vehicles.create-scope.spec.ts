import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { VehiclesComponent } from './vehicles.component';
import { PILOT_PRESENTATION } from '../../../core/config/pilot-presentation';
import { NotificationService } from '../../../core/services/notification.service';
import { errorInterceptor } from '../../../core/interceptors/error.interceptor';
import { LOCAL_FAILURE_FEEDBACK } from '../../../core/http/http-failure';
import { Vehicle } from '../../../shared/models/vehicle.models';
import { environment } from '../../../../environments/environment';

const api = environment.apiBaseUrl;
const fleets = ['synthetic-one', 'synthetic-two'].map((id) => ({
  id,
  name: id,
  ownerUserId: 'synthetic-owner',
  createdAt: '2026-01-01',
}));
function vehicle(id: string, fleetId: string): Vehicle {
  return {
    id,
    fleetId,
    vin: id + '-VIN',
    make: 'Synthetic',
    model: id,
    year: 2026,
    licensePlate: id + '-PLATE',
    currentMileage: 0,
    status: 'ACTIVE',
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  };
}
const one = vehicle('synthetic-existing-one', fleets[0].id);
const two = vehicle('synthetic-existing-two', fleets[1].id);
const created = vehicle('synthetic-created-one', fleets[0].id);

describe('Vehicles create response selection scope outside pilot mode', () => {
  let fixture: ComponentFixture<VehiclesComponent>;
  let component: VehiclesComponent;
  let http: HttpTestingController;
  let destroyed: boolean;
  const notices = { success: vi.fn(), error: vi.fn() };

  beforeEach(() => {
    localStorage.clear();
    destroyed = false;
    notices.success.mockClear();
    notices.error.mockClear();
    TestBed.configureTestingModule({
      imports: [VehiclesComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptors([errorInterceptor])),
        provideHttpClientTesting(),
        { provide: PILOT_PRESENTATION, useValue: false },
        { provide: NotificationService, useValue: notices },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(VehiclesComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    const fleetRequest = http.expectOne({ method: 'GET', url: api + '/fleets' });
    expect(fleetRequest.request.context.get(LOCAL_FAILURE_FEEDBACK)).toBe(false);
    fleetRequest.flush(fleets);
    list(one.fleetId).flush([one]);
  });

  afterEach(() => {
    if (!destroyed) fixture.destroy();
    http.verify();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  function list(fleetId: string) {
    const request = http.expectOne({
      method: 'GET',
      url: api + '/fleets/' + fleetId + '/vehicles',
    });
    expect(request.request.context.get(LOCAL_FAILURE_FEEDBACK)).toBe(false);
    return request;
  }

  function submit() {
    component.form.setValue({
      vin: 'synthetic-create-VIN',
      make: 'Synthetic',
      model: 'Submitted',
      year: 2026,
      licensePlate: 'synthetic-create-PLATE',
      currentMileage: 0,
    });
    const input = component.form.getRawValue();
    component.createVehicle();
    const request = http.expectOne({
      method: 'POST',
      url: api + '/fleets/' + one.fleetId + '/vehicles',
    });
    expect(request.request.body).toEqual(input);
    expect(request.request.context.get(LOCAL_FAILURE_FEEDBACK)).toBe(true);
    expect(component.saving()).toBe(true);
    return request;
  }

  it('retains normal same-selection success, form reset and saving semantics', () => {
    submit().flush(created);

    expect(component.vehicles()).toEqual([created, one]);
    expect(component.form.getRawValue()).toEqual({
      vin: '',
      make: '',
      model: '',
      year: 2020,
      licensePlate: '',
      currentMileage: 0,
    });
    expect(component.saving()).toBe(false);
    expect(notices.success).toHaveBeenCalledExactlyOnceWith('Vehicle created successfully.');
    expect(notices.error).not.toHaveBeenCalled();
    http.expectNone(() => true);
  });

  it('shows exactly one classified current-selection error without resetting the form', () => {
    const pending = submit();
    const submitted = component.form.getRawValue();
    pending.flush({}, { status: 403, statusText: 'Forbidden' });

    expect(component.vehicles()).toEqual([one]);
    expect(component.form.getRawValue()).toEqual(submitted);
    expect(component.saving()).toBe(false);
    expect(component.errorMessage()).toBe('You do not have permission to perform this action.');
    expect(notices.error).toHaveBeenCalledExactlyOnceWith(
      'You do not have permission to perform this action.',
    );
    expect(notices.success).not.toHaveBeenCalled();
    http.expectNone(() => true);
  });

  it.each([
    { outcome: 'success', selection: 'different' },
    { outcome: 'error', selection: 'different' },
    { outcome: 'success', selection: 'away-back' },
    { outcome: 'error', selection: 'away-back' },
  ] as const)(
    'does not apply a late $outcome to the $selection view or draft, and never cancels the POST',
    ({ outcome, selection }) => {
      const pending = submit();
      component.onFleetChange(two.fleetId);
      list(two.fleetId).flush([two]);
      let currentRows = [two];
      if (selection === 'away-back') {
        component.onFleetChange(one.fleetId);
        // A GET can already observe a committed create before its POST reply arrives.
        currentRows = outcome === 'success' ? [created, one] : [one];
        list(one.fleetId).flush(currentRows);
      }
      component.form.patchValue({ vin: 'synthetic-new-draft', model: 'New draft' });
      const draft = component.form.getRawValue();
      component.errorMessage.set('Synthetic current-view message.');
      expect(component.saving()).toBe(true);
      expect(pending.cancelled).toBe(false);

      if (outcome === 'success') pending.flush(created);
      else pending.flush({}, { status: 403, statusText: 'Forbidden' });

      expect(component.vehicles()).toEqual(currentRows);
      expect(component.form.getRawValue()).toEqual(draft);
      expect(component.errorMessage()).toBe('Synthetic current-view message.');
      expect(component.saving()).toBe(false);
      expect(notices.success).not.toHaveBeenCalled();
      expect(notices.error).not.toHaveBeenCalled();
      http.expectNone(() => true);
    },
  );

  it.each(['success', 'error'] as const)(
    'keeps the POST alive but suppresses view effects after destruction on %s',
    (outcome) => {
      const pending = submit();
      const draft = component.form.getRawValue();
      fixture.destroy();
      destroyed = true;
      expect(pending.cancelled).toBe(false);

      if (outcome === 'success') pending.flush(created);
      else pending.flush({}, { status: 403, statusText: 'Forbidden' });

      expect(component.vehicles()).toEqual([one]);
      expect(component.form.getRawValue()).toEqual(draft);
      expect(component.saving()).toBe(false);
      expect(notices.success).not.toHaveBeenCalled();
      expect(notices.error).not.toHaveBeenCalled();
      http.expectNone(() => true);
    },
  );
});
