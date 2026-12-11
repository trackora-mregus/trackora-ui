import { Component, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { ReactiveFormsModule, FormControl, FormGroup, Validators } from '@angular/forms';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import {
  Subject,
  Subscription,
  catchError,
  exhaustMap,
  finalize,
  of,
  switchMap,
  takeUntil,
  throwError,
  timeout,
  timer,
} from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AuthService } from '../../../../core/auth/auth.service';
import { TelematicsService } from '../../../../core/services/telematics.service';
import {
  ONBOARDING_CLOCK,
  onboardingLabel,
  reportLabel,
  unavailableOnboarding,
} from '../../../../shared/models/device-onboarding.models';
import { reportedAtText } from '../../../../shared/models/tracking-presentation';

@Component({
  selector: 'app-vehicle-onboarding',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MatCardModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
  ],
  template: ` <mat-card
    ><mat-card-header><mat-card-title>Device setup and GPS</mat-card-title></mat-card-header>
    <mat-card-content>
      <p role="status" aria-live="polite">{{ statusLabel() }}</p>
      @if (state().assignmentState === 'ASSIGNED') {
        <p>{{ reports() }}</p>
        <p>
          First valid GPS fix: {{ time(state().firstValidFixAt, checkedAt()) }}<br />
          Last valid GPS fix: {{ time(state().lastValidFixAt, checkedAt()) }}<br />
          Last device report: {{ time(state().lastReportAt, checkedAt()) }}
        </p>
      }
      @if (message()) {
        <p role="status">{{ message() }}</p>
      }
      @if (state().canAssign && !busy()) {
        <form [formGroup]="assignmentForm" (ngSubmit)="assign()">
          <mat-form-field
            ><mat-label>Provisioned device serial</mat-label>
            <input matInput formControlName="serial" autocomplete="off" maxlength="128" />
          </mat-form-field>
          <button mat-flat-button type="submit" [disabled]="serial.invalid">Assign device</button>
        </form>
      }
      <button
        mat-button
        type="button"
        (click)="refresh()"
        [disabled]="busy() || loading() || !active()"
      >
        Check setup status
      </button>
    </mat-card-content>
  </mat-card>`,
})
export class VehicleOnboardingComponent {
  readonly vehicleId = input.required<string>();
  readonly fleetId = input.required<string>();
  private readonly api = inject(TelematicsService);
  private readonly auth = inject(AuthService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly clock = inject(ONBOARDING_CLOCK);
  readonly state = signal(unavailableOnboarding());
  readonly checkedAt = signal(this.clock());
  readonly loading = signal(false);
  readonly busy = signal(false);
  readonly active = signal(false);
  readonly message = signal('');
  readonly serial = new FormControl('', {
    nonNullable: true,
    validators: [Validators.required, Validators.maxLength(128), Validators.pattern(/\S/)],
  });
  readonly assignmentForm = new FormGroup({ serial: this.serial });
  readonly time = reportedAtText;
  private readonly cancel = new Subject<void>();
  private polling?: Subscription;
  private epoch = 0;
  private refreshRequired = false;

  constructor() {
    effect((onCleanup) => {
      const vehicle = this.vehicleId();
      const fleet = this.fleetId();
      untracked(() => {
        this.clear();
        if (vehicle && fleet && this.auth.isAuthenticated()) {
          this.active.set(true);
          this.startPolling(vehicle, this.epoch);
        }
      });
      onCleanup(() => this.clear());
    });
    this.auth.sessionEnded$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => this.clear());
    this.destroyRef.onDestroy(() => this.clear());
  }
  statusLabel(): string {
    return this.loading()
      ? 'Checking device setup…'
      : onboardingLabel(this.state(), this.checkedAt());
  }
  reports(): string {
    return reportLabel(this.state(), this.checkedAt());
  }
  private clear(): void {
    this.epoch++;
    this.cancel.next();
    this.polling?.unsubscribe();
    this.active.set(false);
    this.state.set(unavailableOnboarding());
    this.serial.reset();
    this.busy.set(false);
    this.loading.set(false);
    this.message.set('');
    this.refreshRequired = false;
  }
  private isCurrent(vehicle: string, fleet: string, epoch: number): boolean {
    return (
      epoch === this.epoch &&
      this.active() &&
      this.auth.isAuthenticated() &&
      this.vehicleId() === vehicle &&
      this.fleetId() === fleet
    );
  }
  private startPolling(vehicle: string, epoch: number): void {
    const fleet = this.fleetId();
    this.polling?.unsubscribe();
    this.loading.set(true);
    this.polling = timer(0, 30000)
      .pipe(
        exhaustMap(() =>
          this.api.getOnboarding(vehicle).pipe(
            timeout(20000),
            catchError(() => {
              if (this.isCurrent(vehicle, fleet, epoch))
                this.message.set('Setup could not be checked. Reconnect and check status again.');
              return of(unavailableOnboarding());
            }),
          ),
        ),
        takeUntil(this.cancel),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((value) => {
        if (!this.isCurrent(vehicle, fleet, epoch)) return;
        this.loading.set(false);
        this.checkedAt.set(this.clock());
        this.state.set(this.refreshRequired ? unavailableOnboarding() : value);
        if (!value.canAssign) this.serial.reset();
        if (value.assignmentState !== 'UNAVAILABLE' && !this.refreshRequired) this.message.set('');
      });
  }
  refresh(): void {
    if (!this.active() || this.busy() || !this.auth.isAuthenticated()) return;
    this.refreshRequired = false;
    this.state.set(unavailableOnboarding());
    this.startPolling(this.vehicleId(), this.epoch);
  }
  assign(): void {
    if (
      !this.active() ||
      this.busy() ||
      this.loading() ||
      !this.auth.isAuthenticated() ||
      !this.state().canAssign ||
      this.serial.invalid
    )
      return;
    const serial = this.serial.value.trim();
    if (!serial) return;
    const vehicle = this.vehicleId();
    const fleet = this.fleetId();
    const epoch = this.epoch;
    this.polling?.unsubscribe();
    this.busy.set(true);
    this.state.set(unavailableOnboarding());
    this.serial.reset();
    this.message.set('Confirming assignment permission…');
    this.api
      .getOnboarding(vehicle)
      .pipe(
        timeout(20000),
        switchMap((current) => {
          if (
            !this.isCurrent(vehicle, fleet, epoch) ||
            !current.canAssign ||
            current.assignmentState !== 'AWAITING_ASSIGNMENT'
          )
            return throwError(() => new Error('Assignment unavailable'));
          this.message.set('Assigning device…');
          return this.api.assignGeometrisDevice(vehicle, serial).pipe(timeout(20000));
        }),
        takeUntil(this.cancel),
        takeUntilDestroyed(this.destroyRef),
        finalize(() => {
          if (this.isCurrent(vehicle, fleet, epoch)) this.busy.set(false);
        }),
      )
      .subscribe({
        next: () => {
          if (!this.isCurrent(vehicle, fleet, epoch)) return;
          this.message.set('Assignment accepted. Checking for the first valid GPS fix…');
          this.startPolling(vehicle, epoch);
        },
        error: (error: unknown) => {
          if (!this.isCurrent(vehicle, fleet, epoch)) return;
          this.refreshRequired = true;
          this.state.set(unavailableOnboarding());
          this.message.set(
            error instanceof HttpErrorResponse && [401, 403].includes(error.status)
              ? 'Assignment access unavailable. Check setup status before trying again.'
              : 'Assignment could not be confirmed. Check setup status before trying again.',
          );
        },
      });
  }
}
