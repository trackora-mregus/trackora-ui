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
  const panel = () => fixture.nativeElement.querySelector('mat-card') as HTMLElement;
  const form = () => panel().querySelector('form') as HTMLFormElement;
  const button = () => form().querySelector('button[type="submit"]') as HTMLButtonElement;
  function enterSerial(value = 'SYNTHETIC-SERIAL') {
    const input = form().querySelector('input') as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
  }
  function submit() {
    enterSerial();
    button().click();
  }
  it.each(['button click', 'implicit form submission'] as const)(
    'rechecks permission before the exact Geometris POST on %s without losing the panel',
    (interaction) => {
      allow();
      const originalPanel = panel();
      const originalUrl = window.location.href;
      enterSerial();
      const nativeSubmits = vi.fn((event: Event) => event.defaultPrevented);
      form().addEventListener('submit', nativeSubmits);
      if (interaction === 'button click') {
        button().click();
      } else {
        // jsdom does not perform Enter's default action. Exercise the same native form
        // submission path; real keyboard activation is covered in the browser walkthrough.
        form().requestSubmit();
      }
      expect(nativeSubmits).toHaveBeenCalledTimes(1);
      expect(nativeSubmits).toHaveReturnedWith(true);
      http.expectNone({ method: 'POST', url: `${api}/telematics/devices` });
      http.expectOne({ method: 'GET', url: url() }).flush(allowed);
      const post = http.expectOne({ method: 'POST', url: `${api}/telematics/devices` });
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
      expect(window.location.href).toBe(originalUrl);
      expect(panel()).toBe(originalPanel);
      expect(panel().textContent).toContain('Awaiting first valid GPS fix');
      expect(panel().querySelector('form')).toBeNull();
    },
  );
  it('does not submit a blank or invalid serial', () => {
    allow();
    enterSerial('   ');
    expect(button().disabled).toBe(true);
    button().click();
    form().requestSubmit();
    http.expectNone(url());
    http.expectNone(`${api}/telematics/devices`);
  });
  it('rejects repeated submit interactions while the GET and POST are in flight', () => {
    allow();
    enterSerial();
    const renderedForm = form();
    button().click();
    const preflight = http.expectOne({ method: 'GET', url: url() });
    renderedForm.requestSubmit();
    http.expectNone(url());
    http.expectNone(`${api}/telematics/devices`);
    preflight.flush(allowed);
    const post = http.expectOne({ method: 'POST', url: `${api}/telematics/devices` });
    renderedForm.requestSubmit();
    http.expectNone(url());
    http.expectNone(`${api}/telematics/devices`);
    post.flush({});
    vi.advanceTimersByTime(0);
    http.expectOne(url()).flush(assigned);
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
      fixture.detectChanges();
      expect(panel().querySelector('form')).toBeNull();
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
    fixture.detectChanges();
    expect(panel().querySelector('form')).toBeNull();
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
    fixture.detectChanges();
    expect(panel().querySelector('form')).toBeNull();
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
    expect(() => old.flush({})).toThrow(/cancelled/i);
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
    expect(() => old.flush({})).toThrow(/cancelled/i);
    fixture.detectChanges();
    expect(panel().querySelector('form')).toBeNull();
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
