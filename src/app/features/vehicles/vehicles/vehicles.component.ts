import { AuthService } from '../../../core/auth/auth.service';
import { FleetTrackingService, emptyTracking } from '../../../core/services/fleet-tracking.service';
import { reportingLabel, reportedAtText, ignitionLabel, positionText } from '../../../shared/models/tracking-presentation';
import { Subscription } from 'rxjs';
import { PILOT_PRESENTATION } from '../../../core/config/pilot-presentation';
import { classifyHttpFailure, failureText } from '../../../core/http/http-failure';
import { Component, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subject, takeUntil } from 'rxjs';
import { CommonModule } from '@angular/common';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import {MatPaginator, MatPaginatorModule} from '@angular/material/paginator';
import { MatSnackBarModule } from '@angular/material/snack-bar';

import { MatCardModule } from '@angular/material/card';
import { MatTableModule } from '@angular/material/table';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSelectModule } from '@angular/material/select';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatButtonModule } from '@angular/material/button';
import { MatInputModule } from '@angular/material/input';

import { FleetService } from '../../../core/services/fleet.service';
import { VehicleService } from '../../../core/services/vehicle.service';
import { FleetContextService } from '../../../core/services/fleet-context.service';

import { Fleet } from '../../../shared/models/fleet.models';
import { Vehicle } from '../../../shared/models/vehicle.models';
import {AlertContextService} from '../../../core/services/alert-context.service';
import {NotificationService} from '../../../core/services/notification.service';

@Component({
  selector: 'app-vehicles',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    MatCardModule,
    MatTableModule,
    MatProgressSpinnerModule,
    MatSelectModule,
    MatFormFieldModule,
    MatButtonModule,
    MatInputModule,
    MatPaginator,
    MatSnackBarModule
  ],
  templateUrl: './vehicles.component.html',
  styleUrl: './vehicles.component.css'
})
export class VehiclesComponent implements OnInit {
  readonly tracking = signal(emptyTracking());
  private readonly trackingService = inject(PILOT_PRESENTATION) ? null : inject(FleetTrackingService);
  private readonly auth = inject(AuthService);
  private trackingSubscription?: Subscription;
  readonly reportingLabel = reportingLabel;
  readonly reportedAtText = reportedAtText;
  readonly ignitionLabel = ignitionLabel;
  readonly positionText = positionText;
  private trackingFleet = '';
  trackingFor(id: string) { return this.tracking().locations.find(row => row.vehicleId === id); }
  private trackFleet(fleetId: string): void {
    if (this.pilotPresentation) return;
    if (this.trackingFleet === fleetId && this.trackingSubscription && !this.trackingSubscription.closed) return;
    this.trackingSubscription?.unsubscribe();
    this.trackingFleet = fleetId;
    this.tracking.set(emptyTracking());
    if (!this.auth.isAuthenticated()) return;
    this.trackingSubscription = this.trackingService?.watch(fleetId).subscribe(state => {
      this.tracking.set(state);

    });
  }

  readonly pilotPresentation = inject(PILOT_PRESENTATION);
  private readonly destroyRef = inject(DestroyRef);
  private readonly vehicleLoadScope = new Subject<void>();
  private fleetSelectionVersion = 0;
  loading = signal(false);
  saving = signal(false);
  errorMessage = signal<string | null>(null);

  fleets = signal<Fleet[]>([]);
  selectedFleetId = signal<string | null>(null);
  vehicles = signal<Vehicle[]>([]);

  decodingVin = signal(false);
  decodedVehicle = signal<string | null>(null);

  pageSize = signal(10);
  pageIndex = signal(0);

  displayedColumns = [
    'vehicle',
    'year',
    'licensePlate',
    'mileage',
    'status'
  ];

  form;

  constructor(
    private notificationService: NotificationService,
    private fb: FormBuilder,
    private fleetService: FleetService,
    private vehicleService: VehicleService,
    private fleetContextService: FleetContextService,
    private alertContextService: AlertContextService,
    private router: Router,
  ) {
    this.form = this.fb.nonNullable.group({
      vin: [''],
      make: ['', [Validators.required, Validators.maxLength(100)]],
      model: ['', [Validators.required, Validators.maxLength(100)]],
      year: [2020, [Validators.required, Validators.min(1900), Validators.max(2100)]],
      licensePlate: [''],
      currentMileage: [0, [Validators.min(0)]]
    });
  }

  ngOnInit(): void {
    this.destroyRef.onDestroy(() => this.trackingSubscription?.unsubscribe());
    this.auth.sessionEnded$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.vehicleLoadScope.next();
      this.vehicles.set([]);
      this.tracking.set({ ...emptyTracking(), phase: 'signed-out' });
    });
    this.loadFleets();
  }

  onPageChange(event: any): void {
    this.pageIndex.set(event.pageIndex);
    this.pageSize.set(event.pageSize);
  }

  paginatedVehicles() {
    const start = this.pageIndex() * this.pageSize();
    const end = start + this.pageSize();
    return this.vehicles().slice(start, end);
  }

  loadFleets(): void {
    this.loading.set(true);
    this.errorMessage.set(null);

    this.fleetService.getMyFleets().pipe(takeUntil(this.auth.sessionEnded$), takeUntilDestroyed(this.destroyRef)).subscribe({
      next: fleets => {
        this.fleets.set(fleets);

        if (fleets.length === 0) {
          this.loading.set(false);
          this.errorMessage.set('No fleets found.');
          return;
        }

        const savedFleetId = this.fleetContextService.selectedFleetId();
        const selectedFleet =
          fleets.find(fleet => fleet.id === savedFleetId) ?? fleets[0];

        if (this.selectedFleetId() !== selectedFleet.id) this.fleetSelectionVersion++;
        this.selectedFleetId.set(selectedFleet.id);
        this.fleetContextService.setSelectedFleetId(selectedFleet.id);

        this.loadVehicles(selectedFleet.id);
      },
      error: () => {
        this.loading.set(false);
        this.errorMessage.set('Unable to load fleets.');
      }
    });
  }

  onFleetChange(fleetId: string): void {
    if (this.selectedFleetId() !== fleetId) this.fleetSelectionVersion++;
    this.selectedFleetId.set(fleetId);
    this.fleetContextService.setSelectedFleetId(fleetId);
    this.vehicles.set([]);
    this.loadVehicles(fleetId);
  }

  loadVehicles(fleetId: string): void {
    this.trackFleet(fleetId);
    this.vehicleLoadScope.next();
    this.loading.set(true);
    this.errorMessage.set(null);

    this.vehicleService
      .getFleetVehicles(fleetId)
      .pipe(takeUntil(this.vehicleLoadScope), takeUntil(this.auth.sessionEnded$), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: vehicles => {
          this.vehicles.set(vehicles);
          this.loading.set(false);
        },
        error: (error: { status?: number }) => {
          if ([401, 403, 404].includes(error.status ?? 0)) {
            this.vehicles.set([]);
            this.trackingService?.deny(fleetId);
          }
          this.loading.set(false);
          this.errorMessage.set('Unable to load vehicles.');
        }
      });
  }

  createVehicle(): void {
    if (this.pilotPresentation) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }

    const fleetId = this.selectedFleetId();

    if (!fleetId) {
      this.errorMessage.set('Select a fleet before creating a vehicle.');
      return;
    }

    // Keep the POST alive; only its originating selection may update this view.
    const selectionVersion = this.fleetSelectionVersion;
    const isCurrentSelection = () =>
      !this.destroyRef.destroyed &&
      this.selectedFleetId() === fleetId &&
      this.fleetSelectionVersion === selectionVersion;

    this.saving.set(true);
    this.errorMessage.set(null);

    this.vehicleService.createVehicle(fleetId, this.form.getRawValue()).subscribe({
      next: vehicle => {
        this.saving.set(false);
        if (!isCurrentSelection()) return;
        this.vehicles.update(current => [vehicle, ...current]);
        this.form.reset({
          vin: '',
          make: '',
          model: '',
          year: 2020,
          licensePlate: '',
          currentMileage: 0
        });
        this.notificationService.success('Vehicle created successfully.');
      },
      error: (error: unknown) => {
        this.saving.set(false);
        if (!isCurrentSelection()) return;
        const message = failureText(classifyHttpFailure(error));
        this.errorMessage.set(message);
        this.notificationService.error(message);
      }
    });
  }

  openVehicle(vehicle: Vehicle): void {
    this.router.navigate(['/vehicles', vehicle.id]);
  }

  refresh(): void {
    const fleetId = this.selectedFleetId();

    if (!fleetId) {
      this.loadFleets();
      return;
    }

    this.loadVehicles(fleetId);
    this.fleetContextService.setSelectedFleetId(fleetId);
    if (!this.pilotPresentation) this.alertContextService.loadOpenAlertCount(fleetId);
  }

  decodeVin(): void {
    if (this.pilotPresentation) return;
    const vin = this.form.controls.vin.value?.trim();

    if (!vin) {
      this.errorMessage.set('Enter a VIN first.');
      return;
    }

    this.decodingVin.set(true);
    this.errorMessage.set(null);
    this.decodedVehicle.set(null);

    this.vehicleService.decodeVin(vin).subscribe({
      next: decoded => {
        this.form.patchValue({
          vin: decoded.vin,
          make: decoded.make,
          model: decoded.model,
          year: decoded.year
        });

        this.decodedVehicle.set(
          `${decoded.year} ${decoded.make} ${decoded.model}`
        );

        this.decodingVin.set(false);
      },
      error: () => {
        this.decodingVin.set(false);
        this.errorMessage.set('Unable to decode VIN.');
      }
    });
  }
}
