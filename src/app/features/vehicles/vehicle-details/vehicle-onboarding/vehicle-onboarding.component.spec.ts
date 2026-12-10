import { TestBed, ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController } from '@angular/common/http/testing';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../../../../core/auth/auth.service';
import {
  ONBOARDING_CLOCK,
  unavailableOnboarding,
} from '../../../../shared/models/device-onboarding.models';
import { environment } from '../../../../../environments/environment';
import { VehicleOnboardingComponent } from './vehicle-onboarding.component';
const api = environment.apiBaseUrl;
const url = (vehicle = 'synthetic-vehicle') => `${api}/vehicles/${vehicle}/telematics/onboarding`;
const allowed = {
  ...unavailableOnboarding(),
  canAssign: true,
  assignmentState: 'AWAITING_ASSIGNMENT',
};
const assigned = { ...unavailableOnboarding(), assignmentState: 'ASSIGNED' };
describe('vehicle onboarding through real HTTP and template entry points', () => {
  let fixture: ComponentFixture<VehicleOnboardingComponent>;
  let http: HttpTestingController;
  let logout: Subject<void>;
  let authenticated: boolean;
  beforeEach(() => {
    vi.useFakeTimers();
    logout = new Subject<void>();
    authenticated = true;
    TestBed.configureTestingModule({
      imports: [VehicleOnboardingComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: AuthService,
          useValue: { isAuthenticated: () => authenticated, sessionEnded$: logout },
        },
        { provide: ONBOARDING_CLOCK, useValue: () => Date.parse('2026-01-01T01:00:00Z') },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(VehicleOnboardingComponent);
    fixture.componentRef.setInput('vehicleId', 'synthetic-vehicle');
    fixture.componentRef.setInput('fleetId', 'synthetic-fleet');
    fixture.detectChanges();
    vi.advanceTimersByTime(0);
  });
  afterEach(() => {
    fixture.destroy();
    http.verify();
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });
  const component = () => fixture.componentInstance;
  function allow() {
    http.expectOne(url()).flush(allowed);
    fixture.detectChanges();
  }
  function submit() {
    component().serial.setValue('SYNTHETIC-SERIAL');
    component().assign();
  }
  it('renders server-authorized controls and rechecks before the exact Geometris POST', () => {
    allow();
    expect(fixture.nativeElement.querySelector('form')).not.toBeNull();
    component().serial.setValue('SYNTHETIC-SERIAL');
    fixture.nativeElement
      .querySelector('form')
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    component().assign();
    http.expectNone(`${api}/telematics/devices`);
    http.expectOne(url()).flush(allowed);
    const post = http.expectOne(`${api}/telematics/devices`);
    expect(post.request.method).toBe('POST');
    expect(post.request.body).toEqual({
      vehicleId: 'synthetic-vehicle',
      provider: 'GEOMETRIS',
      serialNumber: 'SYNTHETIC-SERIAL',
    });
    expect(component().serial.value).toBe('');
    post.flush({});
    vi.advanceTimersByTime(0);
    http.expectOne(url()).flush(assigned);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Awaiting first valid GPS fix');
    expect(fixture.nativeElement.querySelector('form')).toBeNull();
  });
  it('honors permission revocation at preflight without posting', () => {
    allow();
    submit();
    http.expectOne(url()).flush({ ...allowed, canAssign: false });
    http.expectNone(`${api}/telematics/devices`);
    expect(component().state().canAssign).toBe(false);
  });
  it.each([401, 403, 404, 500])(
    'disables writes for failed %s reads and recovers only through authoritative reads',
    (status) => {
      http.expectOne(url()).flush({}, { status, statusText: 'Synthetic failure' });
      submit();
      http.expectNone(`${api}/telematics/devices`);
      expect(component().state().canAssign).toBe(false);
      component().refresh();
      vi.advanceTimersByTime(0);
      http.expectOne(url()).flush(allowed);
      expect(component().state().canAssign).toBe(true);
    },
  );
  it('times out a slow read without retaining permission and checks again at the existing cadence', () => {
    const request = http.expectOne(url());
    vi.advanceTimersByTime(20000);
    expect(request.cancelled).toBe(true);
    expect(component().loading()).toBe(false);
    expect(component().state().canAssign).toBe(false);
    vi.advanceTimersByTime(10000);
    http.expectOne(url()).flush(assigned);
    expect(component().state().assignmentState).toBe('ASSIGNED');
  });
  it('treats an old API shape as unavailable even with a role cached elsewhere', () => {
    http
      .expectOne(url())
      .flush({ status: 'ONLINE', recordedAt: '2026-01-01T01:00:00Z', canAssign: true });
    submit();
    expect(component().state()).toEqual(unavailableOnboarding());
    http.expectNone(`${api}/telematics/devices`);
  });
  it('clears permission on a transient poll failure and resumes on a successful poll', () => {
    allow();
    vi.advanceTimersByTime(30000);
    http.expectOne(url()).flush({}, { status: 503, statusText: 'Synthetic failure' });
    expect(component().state().canAssign).toBe(false);
    vi.advanceTimersByTime(30000);
    http.expectOne(url()).flush(assigned);
    expect(component().state().assignmentState).toBe('ASSIGNED');
  });
  it('does not retry an uncertain write and requires a status refresh before deliberate retry', () => {
    allow();
    submit();
    http.expectOne(url()).flush(allowed);
    const post = http.expectOne(`${api}/telematics/devices`);
    vi.advanceTimersByTime(20000);
    expect(post.cancelled).toBe(true);
    expect(component().state().canAssign).toBe(false);
    vi.advanceTimersByTime(60000);
    http.expectNone(url());
    submit();
    http.expectNone(`${api}/telematics/devices`);
    component().refresh();
    vi.advanceTimersByTime(0);
    http.expectOne(url()).flush(assigned);
    expect(component().state().assignmentState).toBe('ASSIGNED');
  });
  it('does not post when a vehicle input changes before the scope effect runs', () => {
    allow();
    submit();
    fixture.componentRef.setInput('vehicleId', 'synthetic-next');
    http.expectOne(url()).flush(allowed);
    http.expectNone(`${api}/telematics/devices`);
    fixture.detectChanges();
    vi.advanceTimersByTime(0);
    http.expectOne(url('synthetic-next')).flush(assigned);
  });
  it('cancels a slow read on vehicle switch and starts only the new vehicle scope', () => {
    const old = http.expectOne(url());
    fixture.componentRef.setInput('vehicleId', 'synthetic-next');
    fixture.detectChanges();
    vi.advanceTimersByTime(0);
    expect(old.cancelled).toBe(true);
    http.expectOne(url('synthetic-next')).flush(assigned);
    expect(component().state().assignmentState).toBe('ASSIGNED');
  });
  it('cancels a pending assignment on fleet switch and discards the serial', () => {
    allow();
    submit();
    http.expectOne(url()).flush(allowed);
    const old = http.expectOne(`${api}/telematics/devices`);
    fixture.componentRef.setInput('fleetId', 'synthetic-next-fleet');
    fixture.detectChanges();
    vi.advanceTimersByTime(0);
    expect(old.cancelled).toBe(true);
    http.expectOne(url()).flush({ ...allowed, canAssign: false });
    expect(component().busy()).toBe(false);
    expect(component().serial.value).toBe('');
    expect(component().state().canAssign).toBe(false);
  });
  it('clears all onboarding state on logout and cancels late writes', () => {
    allow();
    submit();
    http.expectOne(url()).flush(allowed);
    const old = http.expectOne(`${api}/telematics/devices`);
    authenticated = false;
    logout.next();
    expect(old.cancelled).toBe(true);
    component().refresh();
    vi.advanceTimersByTime(60000);
    expect(component().state()).toEqual(unavailableOnboarding());
    http.expectNone(url());
  });
  it('cancels pending reads when destroyed', () => {
    const old = http.expectOne(url());
    fixture.destroy();
    expect(old.cancelled).toBe(true);
    vi.advanceTimersByTime(60000);
    http.expectNone(url());
  });
});
