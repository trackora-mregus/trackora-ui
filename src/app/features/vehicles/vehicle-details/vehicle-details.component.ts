import { VehicleOnboardingComponent } from './vehicle-onboarding/vehicle-onboarding.component';
import { AuthService } from '../../../core/auth/auth.service';
import { FleetTrackingService, emptyTracking } from '../../../core/services/fleet-tracking.service';
import { deviceReportLabel, reportingLabel, reportedAtText, ignitionLabel, positionText } from '../../../shared/models/tracking-presentation';
import { Subscription } from 'rxjs';
import { classifyHttpFailure, failureText } from '../../../core/http/http-failure';
import { PilotMaintenanceDocuments } from '../../../core/services/pilot-maintenance-documents.service';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { distinctUntilChanged, finalize, map, Observable, Subject, takeUntil } from 'rxjs';
import { PILOT_PRESENTATION } from '../../../core/config/pilot-presentation';
import { Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { CommonModule, DatePipe, DecimalPipe, CurrencyPipe } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';

import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTabsModule } from '@angular/material/tabs';
import { MatTableModule } from '@angular/material/table';

import { MaintenanceService } from '../../../core/services/maintenance.service';
import { MaintenanceRecord } from '../../../shared/models/maintenance.models';

import { VehicleService } from '../../../core/services/vehicle.service';
import { Vehicle } from '../../../shared/models/vehicle.models';

import { FuelService } from '../../../core/services/fuel.service';
import { FuelLog } from '../../../shared/models/fuel.models';

import { AlertService } from '../../../core/services/alert.service';
import { Alert } from '../../../shared/models/alert.models';

import { AiInsightService } from '../../../core/services/ai-insight.service';
import { AiInsight } from '../../../shared/models/ai-insight.models';

import { VehicleStatus, UpdateVehicleRequest } from '../../../shared/models/vehicle.models';

import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';

import { FleetService } from '../../../core/services/fleet.service';
import { FleetContextService } from '../../../core/services/fleet-context.service';
import { AlertContextService } from '../../../core/services/alert-context.service';
import { Fleet } from '../../../shared/models/fleet.models';
import { VehicleDocumentService } from '../../../core/services/vehicle-document.service';
import { VehicleDocument } from '../../../shared/models/vehicle-document.models';

import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { ConfirmDialogComponent } from '../../../shared/components/confirm-dialog/confirm-dialog.component';
import { MatSnackBarModule } from '@angular/material/snack-bar';
import { NotificationService } from '../../../core/services/notification.service';
import { TelematicsDevice, TelematicsEvent } from '../../../shared/models/telematics.models';
import { TelematicsService } from '../../../core/services/telematics.service';
import { VehicleMapComponent } from './vehicle-map/vehicle-map.component';
import { FleetTelematicsLocation } from '../../../shared/models/fleet-map.models';

@Component({
  selector: 'app-vehicle-details',
  standalone: true,
  providers: [PilotMaintenanceDocuments],
  imports: [
    CommonModule,
    DatePipe,
    DecimalPipe,
    CurrencyPipe,
    MatCardModule,
    MatButtonModule,
    MatProgressSpinnerModule,
    MatTabsModule,
    MatTableModule,
    ReactiveFormsModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatSnackBarModule,
    VehicleMapComponent,
    VehicleOnboardingComponent,
  ],
  templateUrl: './vehicle-details.component.html',
  styleUrl: './vehicle-details.component.css',
})
export class VehicleDetailsComponent implements OnInit {
  readonly tracking = signal(emptyTracking());
  private readonly trackingService = inject(PILOT_PRESENTATION) ? null : inject(FleetTrackingService);
  private readonly auth = inject(AuthService);
  private trackingSubscription?: Subscription;
  readonly reportingLabel = reportingLabel;
  readonly reportedAtText = reportedAtText;
  readonly ignitionLabel = ignitionLabel;
  readonly positionText = positionText;

  readonly pilotPresentation = inject(PILOT_PRESENTATION);
  readonly pilotMaintenanceDocuments = inject(PilotMaintenanceDocuments);
  private readonly destroyRef = inject(DestroyRef);
  private readonly vehicleScope = new Subject<void>();
  loading = signal(false);
  errorMessage = signal<string | null>(null);
  uploadError = signal<string | null>(null);
  private uploadRetryAt = new Map<string, number>();
  vehicle = signal<Vehicle | null>(null);

  generatingInsight = signal(false);
  loadingOlderInsights = signal(false);

  latestInsight = signal<AiInsight | null>(null);
  olderInsights = signal<AiInsight[]>([]);
  showOlderInsights = signal(false);

  maintenanceRecords = signal<MaintenanceRecord[]>([]);
  fuelLogs = signal<FuelLog[]>([]);
  alerts = signal<Alert[]>([]);
  updatingStatus = signal(false);

  editingVehicle = signal(false);
  savingVehicle = signal(false);
  fleets = signal<Fleet[]>([]);
  documents = signal<VehicleDocument[]>([]);
  uploadingDocument = signal(false);
  private readonly nonpilotMaintenanceDocuments = signal<Record<string, VehicleDocument[]>>({});
  private readonly nonpilotUploadingMaintenanceDocument = signal<string | null>(null);
  readonly maintenanceDocuments = computed(() =>
    this.pilotPresentation
      ? this.pilotMaintenanceDocuments.documents()
      : this.nonpilotMaintenanceDocuments(),
  );
  readonly uploadingMaintenanceDocument = computed(() =>
    this.pilotPresentation
      ? this.pilotMaintenanceDocuments.uploadingId()
      : this.nonpilotUploadingMaintenanceDocument(),
  );
  selectedDocumentType = signal('GENERAL');
  latestTelematics = signal<FleetTelematicsLocation | null>(null);
  device = signal<TelematicsDevice | null>(null);

  documentTypes = [
    'GENERAL',
    'REGISTRATION',
    'INSURANCE',
    'INSPECTION',
    'MAINTENANCE_INVOICE',
    'FUEL_RECEIPT',
    'PHOTO',
    'OTHER',
  ];

  readonly maxUploadSizeBytes = 10 * 1024 * 1024;

  vehicleForm;

  maintenanceColumns = [
    'serviceType',
    'serviceDate',
    'mileage',
    'cost',
    'vendor',
    'status',
    'documents',
  ];

  fuelColumns = ['fuelDate', 'mileage', 'gallons', 'totalCost', 'pricePerGallon'];

  alertColumns = ['type', 'message', 'createdAt', 'status', 'actions'];

  documentColumns = ['fileName', 'documentType', 'fileSize', 'createdAt', 'actions'];

  constructor(
    private notificationService: NotificationService,
    private route: ActivatedRoute,
    private router: Router,
    private fb: FormBuilder,
    private vehicleService: VehicleService,
    private maintenanceService: MaintenanceService,
    private fuelService: FuelService,
    private alertService: AlertService,
    private aiInsightService: AiInsightService,
    private fleetService: FleetService,
    private fleetContextService: FleetContextService,
    private alertContextService: AlertContextService,
    private vehicleDocumentService: VehicleDocumentService,
    private dialog: MatDialog,
    private telematicsService: TelematicsService,
  ) {
    this.vehicleForm = this.fb.nonNullable.group({
      fleetId: ['', [Validators.required]],
      licensePlate: [''],
      currentMileage: [0, [Validators.required, Validators.min(0)]],
    });
  }

  ngOnInit(): void {
    this.destroyRef.onDestroy(() => this.trackingSubscription?.unsubscribe());
    this.auth.sessionEnded$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => this.resetPilotVehicle(''));
    if (this.route.paramMap) {
      this.route.paramMap
        .pipe(
          map((params) => params.get('vehicleId')),
          distinctUntilChanged(),
          takeUntilDestroyed(this.destroyRef),
        )
        .subscribe((vehicleId) => {
          if (vehicleId) this.loadVehicle(vehicleId);
          else {
            this.resetPilotVehicle('');
            this.errorMessage.set('Vehicle ID is missing.');
          }
        });
      return;
    }
    const vehicleId = this.route.snapshot.paramMap.get('vehicleId');

    if (!vehicleId) {
      this.errorMessage.set('Vehicle ID is missing.');
      return;
    }

    this.loadVehicle(vehicleId);
  }

  loadTelematicsDevice(vehicleId: string): void {
    this.vehicleRequest(this.telematicsService.getDevicesForVehicle(vehicleId)).subscribe({
      next: (devices) => {
        this.device.set(devices[0] ?? null);
      },
      error: () => {
        this.device.set(null);
      },
    });
  }

  loadLatestTelematics(vehicleId: string): void {
    if (this.pilotPresentation || !this.auth.isAuthenticated()) return;
    const vehicle = this.vehicle();
    if (!vehicle || vehicle.id !== vehicleId) return;
    this.trackingSubscription?.unsubscribe();
    this.trackingSubscription = this.trackingService?.watch(vehicle.fleetId).subscribe(state => {
      this.tracking.set(state);
      this.latestTelematics.set(state.locations.find(row => row.vehicleId === vehicleId) ?? null);

    });
  }

  canSetStatus(status: VehicleStatus): boolean {
    return this.vehicle()?.status !== status;
  }

  loadVehicle(vehicleId: string): void {
    this.resetPilotVehicle(vehicleId);
    this.loading.set(true);
    this.errorMessage.set(null);

    this.vehicleRequest(this.vehicleService.getVehicle(vehicleId)).subscribe({
      next: (vehicle) => {
        this.vehicle.set(vehicle);

        this.loadMaintenance(vehicle.id);
        this.loadFuelLogs(vehicle.id);
        this.loadAlerts(vehicle);
        this.loadLatestVehicleInsight(vehicle.id);
        this.loadFleets();
        this.patchVehicleForm(vehicle);
        this.loadDocuments(vehicle.id);
        this.loadLatestTelematics(vehicle.id);
        this.loadTelematicsDevice(vehicleId);

        this.loading.set(false);
      },
      error: (err) => {
        this.loading.set(false);
        // this.errorMessage.set('Unable to load vehicle.');
        this.vehicle.set(null);
        this.errorMessage.set('Unable to load vehicle.');
      },
    });
  }

  backToVehicles(): void {
    this.router.navigate(['/vehicles']);
  }

  loadMaintenance(vehicleId: string): void {
    this.vehicleRequest(this.maintenanceService.getVehicleMaintenance(vehicleId)).subscribe({
      next: (records) => {
        this.maintenanceRecords.set(records);
        this.loadMaintenanceDocuments(records);
      },
      error: (err) => {
        this.errorMessage.set('Unable to load maintenance history.');
        this.notificationService.error(
          err?.error?.message ?? 'Unable to load maintenance history.',
        );
      },
    });
  }

  loadFuelLogs(vehicleId: string): void {
    if (this.pilotPresentation) return;
    this.fuelService.getVehicleFuelLogs(vehicleId).subscribe({
      next: (logs) => {
        this.fuelLogs.set(logs);
      },
      error: (err) => {
        // this.errorMessage.set('Unable to load fuel history.');
        this.notificationService.error(err?.error?.message ?? 'Unable to load fuel history.');
      },
    });
  }

  loadAlerts(vehicle: Vehicle): void {
    if (this.pilotPresentation) return;
    this.alertService.getFleetAlerts(vehicle.fleetId).subscribe({
      next: (alerts) => {
        this.alerts.set(alerts.filter((alert) => alert.vehicleId === vehicle.id));
      },
      error: (err) => {
        // this.errorMessage.set('Unable to load alerts.');
        this.notificationService.error(err?.error?.message ?? 'Unable to load alerts.');
      },
    });
  }

  resolveAlert(alert: Alert): void {
    if (this.pilotPresentation) return;
    this.alertService.resolveAlert(alert.id).subscribe({
      next: (updated) => {
        this.alerts.update((current) =>
          current.map((item) => (item.id === updated.id ? updated : item)),
        );
        this.notificationService.success('Alert resolved successfully.');
      },
      error: (err) => {
        // this.errorMessage.set('Unable to resolve alert.');
        this.notificationService.error(err?.error?.message ?? 'Unable to resolve alert.');
      },
    });
  }

  loadLatestVehicleInsight(vehicleId: string): void {
    if (this.pilotPresentation) return;
    this.aiInsightService.getLatestVehicleInsight(vehicleId).subscribe({
      next: (insight) => {
        this.latestInsight.set(insight);
      },
      error: (err) => {
        // this.errorMessage.set('Unable to load latest vehicle AI insight.');
        this.notificationService.error(
          err?.error?.message ?? 'Unable to load latest vehicle AI insight.',
        );
      },
    });
  }

  loadOlderInsights(): void {
    if (this.pilotPresentation) return;
    const vehicle = this.vehicle();

    if (!vehicle) {
      return;
    }

    this.loadingOlderInsights.set(true);
    this.errorMessage.set(null);

    this.aiInsightService.getVehicleInsights(vehicle.id).subscribe({
      next: (insights) => {
        const latestId = this.latestInsight()?.id;

        this.olderInsights.set(insights.filter((insight) => insight.id !== latestId));

        this.showOlderInsights.set(true);
        this.loadingOlderInsights.set(false);
        this.notificationService.success('Vehicle Insight has been loaded successfully.');
      },
      error: (err) => {
        this.loadingOlderInsights.set(false);
        // this.errorMessage.set('Unable to load older AI insights.');
        this.notificationService.error(
          err?.error?.message ?? 'Unable to load older vehicle AI insight.',
        );
      },
    });
  }

  generateAiInsight(): void {
    if (this.pilotPresentation) return;
    const vehicle = this.vehicle();

    if (!vehicle) {
      return;
    }

    this.generatingInsight.set(true);
    this.errorMessage.set(null);

    this.aiInsightService
      .generateVehicleSummary(vehicle.id, {
        timeframe: 'Last 30 days',
        includeFuelStats: true,
        includeMaintenanceStats: true,
      })
      .subscribe({
        next: (insight) => {
          this.latestInsight.set(insight);
          this.olderInsights.set([]);
          this.showOlderInsights.set(false);
          this.generatingInsight.set(false);
          this.notificationService.success('Vehicle AI insight generated successfully.');
        },
        error: (err) => {
          this.generatingInsight.set(false);
          // this.errorMessage.set('Unable to generate vehicle AI insight.');
          this.notificationService.error(
            err?.error?.message ?? 'Vehicle AI insight only available once a day.',
          );
        },
      });
  }

  updateVehicleStatus(status: VehicleStatus): void {
    if (this.pilotPresentation) return;
    const vehicle = this.vehicle();

    if (!vehicle) {
      return;
    }

    this.updatingStatus.set(true);
    this.errorMessage.set(null);

    const request: UpdateVehicleRequest = {
      vin: vehicle.vin,
      make: vehicle.make,
      model: vehicle.model,
      year: vehicle.year,
      licensePlate: vehicle.licensePlate,
      currentMileage: vehicle.currentMileage,
      status,
      fleetId: vehicle.fleetId,
    };

    this.vehicleService.updateVehicle(vehicle.id, request).subscribe({
      next: (updated) => {
        this.vehicle.set(updated);
        this.updatingStatus.set(false);
        // this.notificationService.success('Vehicle status updated successfully.');
      },
      error: (err) => {
        this.updatingStatus.set(false);
        // this.errorMessage.set('Unable to update vehicle status.');
        this.notificationService.error(err?.error?.message ?? 'Unable to update vehicle status.');
      },
    });
  }

  loadFleets(): void {
    this.vehicleRequest(this.fleetService.getMyFleets()).subscribe({
      next: (fleets) => this.fleets.set(fleets),
      error: (err) => {
        // this.errorMessage.set('Unable to load fleets.')
        this.notificationService.error(err?.error?.message ?? 'Unable to load fleets.');
      },
    });
  }

  patchVehicleForm(vehicle: Vehicle): void {
    this.vehicleForm.patchValue({
      fleetId: vehicle.fleetId,
      licensePlate: vehicle.licensePlate || '',
      currentMileage: vehicle.currentMileage || 0,
    });
  }

  startEditVehicle(): void {
    if (this.pilotPresentation) return;
    const vehicle = this.vehicle();

    if (!vehicle) {
      return;
    }

    this.patchVehicleForm(vehicle);
    this.editingVehicle.set(true);
  }

  cancelEditVehicle(): void {
    this.editingVehicle.set(false);

    const vehicle = this.vehicle();
    if (vehicle) {
      this.patchVehicleForm(vehicle);
    }
  }

  saveVehicleChanges(): void {
    if (this.pilotPresentation) return;
    const vehicle = this.vehicle();

    if (!vehicle || this.vehicleForm.invalid) {
      this.vehicleForm.markAllAsTouched();
      return;
    }

    this.savingVehicle.set(true);
    this.errorMessage.set(null);

    const raw = this.vehicleForm.getRawValue();

    const request: UpdateVehicleRequest = {
      vin: vehicle.vin,
      make: vehicle.make,
      model: vehicle.model,
      year: vehicle.year,
      licensePlate: raw.licensePlate,
      currentMileage: raw.currentMileage,
      status: vehicle.status,
      fleetId: raw.fleetId,
    };

    this.vehicleService.updateVehicle(vehicle.id, request).subscribe({
      next: (updated) => {
        this.vehicle.set(updated);
        this.patchVehicleForm(updated);
        this.editingVehicle.set(false);
        this.savingVehicle.set(false);

        this.fleetContextService.setSelectedFleetId(updated.fleetId);
        this.alertContextService.loadOpenAlertCount(updated.fleetId);
        this.notificationService.success('Vehicle updated successfully.');
      },
      error: (err) => {
        this.savingVehicle.set(false);
        // this.errorMessage.set('Unable to update vehicle.');
        this.notificationService.error(err?.error?.message ?? 'Unable to update vehicle.');
      },
    });
  }

  loadDocuments(vehicleId: string): void {
    this.vehicleRequest(this.vehicleDocumentService.getVehicleDocuments(vehicleId)).subscribe({
      next: (documents) => {
        this.documents.set(documents);
        // this.notificationService.success('Vehicle status updated successfully.');
      },
      error: (err) => {
        this.errorMessage.set('Unable to load documents.');
        this.notificationService.error(err?.error?.message ?? 'Unable to update vehicle status.');
      },
    });
  }

  onDocumentSelected(event: Event): void {
    const vehicle = this.vehicle();

    if (!vehicle) {
      return;
    }

    const input = event.target as HTMLInputElement;

    if (!input.files?.length) {
      return;
    }

    if (
      this.uploadingDocument() ||
      Date.now() < (this.uploadRetryAt.get(`vehicle:${vehicle.id}`) ?? 0)
    ) {
      input.value = '';
      return;
    }
    const file = input.files[0];

    if (file.size > this.maxUploadSizeBytes) {
      this.errorMessage.set('File is too large. Maximum upload size is 10 MB.');
      input.value = '';
      return;
    }

    const selectedType = this.selectedDocumentType();

    if (selectedType === 'PHOTO' && !this.isImageFile(file)) {
      this.errorMessage.set('PHOTO documents must be image files.');
      input.value = '';
      return;
    }

    this.uploadingDocument.set(true);
    this.errorMessage.set(null);
    this.uploadError.set(null);

    this.vehicleRequest(
      this.vehicleDocumentService.uploadDocument(vehicle.id, file, this.selectedDocumentType()),
    )
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => {
          this.uploadingDocument.set(false);
          input.value = '';
        }),
      )
      .subscribe({
        next: (document) => {
          this.documents.update((current) => [document, ...current]);
          input.value = '';
          this.notificationService.success('Document uploaded successfully.');
        },
        error: (err) => {
          this.showUploadFailure(err, `vehicle:${vehicle.id}`);
        },
      });
  }

  downloadDocument(document: VehicleDocument): void {
    this.vehicleRequest(this.vehicleDocumentService.downloadDocument(document.id)).subscribe({
      next: (response) => {
        const blob = response.body;

        if (!blob) {
          this.errorMessage.set('Unable to download document.');
          return;
        }

        const url = window.URL.createObjectURL(blob);
        const anchor = window.document.createElement('a');

        anchor.href = url;
        anchor.download = document.originalFileName;
        anchor.click();

        window.URL.revokeObjectURL(url);
        this.notificationService.success('Document downloaded successfully.');
      },
      error: (err) => {
        // this.errorMessage.set('Unable to download document.');
        this.notificationService.error(err?.error?.message ?? 'Unable to download document.');
      },
    });
  }

  deleteDocument(document: VehicleDocument): void {
    if (this.pilotPresentation) return;
    const dialogRef = this.dialog.open(ConfirmDialogComponent, {
      width: '420px',
      data: {
        title: 'Delete Document',
        message: `Are you sure you want to delete "${document.originalFileName}"?`,
        confirmText: 'Delete',
        cancelText: 'Cancel',
      },
    });

    dialogRef.afterClosed().subscribe((confirmed) => {
      if (!confirmed) {
        return;
      }

      this.vehicleDocumentService.deleteDocument(document.id).subscribe({
        next: () => {
          this.documents.update((current) => current.filter((item) => item.id !== document.id));
          this.notificationService.success('Document deleted successfully.');
        },
        error: (err) => {
          // this.errorMessage.set('Unable to delete document.');
          this.notificationService.error(err?.error?.message ?? 'Unable to delete document.');
        },
      });
    });
  }

  formatFileSize(bytes: number): string {
    if (bytes < 1024) {
      return `${bytes} B`;
    }

    if (bytes < 1024 * 1024) {
      return `${(bytes / 1024).toFixed(1)} KB`;
    }

    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  private isImageFile(file: File): boolean {
    const allowedMimeTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

    const allowedExtensions = ['.jpg', '.jpeg', '.png', '.webp', '.gif'];

    const fileName = file.name.toLowerCase();

    return (
      allowedMimeTypes.includes(file.type) ||
      allowedExtensions.some((extension) => fileName.endsWith(extension))
    );
  }

  loadMaintenanceDocuments(records: MaintenanceRecord[]): void {
    if (this.pilotPresentation) {
      this.pilotMaintenanceDocuments.register(records);
      return;
    }
    records.forEach((record) => {
      this.vehicleDocumentService.getMaintenanceDocuments(record.id).subscribe({
        next: (docs) => {
          this.nonpilotMaintenanceDocuments.update((current) => ({
            ...current,
            [record.id]: docs,
          }));
        },
      });
    });
  }

  onMaintenanceDocumentSelected(event: Event, record: MaintenanceRecord): void {
    const input = event.target as HTMLInputElement;
    if (!input.files?.length) return;
    const file = input.files[0];
    if (file.size > this.maxUploadSizeBytes) {
      this.errorMessage.set('File is too large. Maximum upload size is 10 MB.');
      input.value = '';
      return;
    }
    if (this.pilotPresentation) {
      this.uploadError.set(null);
      this.errorMessage.set(null);
      this.pilotMaintenanceDocuments.upload(
        record.id,
        file,
        () => {
          this.notificationService.success('Maintenance document uploaded.');
        },
        () => {},
        () => {
          input.value = '';
        },
      );
      return;
    }
    if (
      this.uploadingMaintenanceDocument() ||
      Date.now() < (this.uploadRetryAt.get(record.id) ?? 0)
    ) {
      input.value = '';
      return;
    }
    this.nonpilotUploadingMaintenanceDocument.set(record.id);
    this.uploadError.set(null);
    this.errorMessage.set(null);
    this.vehicleDocumentService
      .uploadMaintenanceDocument(record.id, file, 'MAINTENANCE_INVOICE')
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => {
          this.nonpilotUploadingMaintenanceDocument.set(null);
          input.value = '';
        }),
      )
      .subscribe({
        next: (doc) => {
          this.nonpilotMaintenanceDocuments.update((current) => ({
            ...current,
            [record.id]: [doc, ...(current[record.id] ?? [])],
          }));
          this.notificationService.success('Maintenance document uploaded.');
        },
        error: (error: unknown) => this.showUploadFailure(error, record.id),
      });
  }

  private showUploadFailure(error: unknown, key: string): void {
    const failure = classifyHttpFailure(error, 'upload');
    this.uploadRetryAt.set(key, Date.now() + (failure.retryAfterMs ?? 0));
    this.uploadError.set(failureText(failure));
  }

  private vehicleRequest<T>(request: Observable<T>): Observable<T> {
    return request.pipe(takeUntil(this.vehicleScope), takeUntil(this.auth.sessionEnded$), takeUntilDestroyed(this.destroyRef));
  }

  private resetPilotVehicle(vehicleId: string): void {
    this.vehicleScope.next();
    this.trackingSubscription?.unsubscribe();
    this.tracking.set(emptyTracking());
    this.latestTelematics.set(null);
    this.fuelLogs.set([]);
    this.alerts.set([]);
    this.latestInsight.set(null);
    this.uploadError.set(null);
    this.pilotMaintenanceDocuments.selectVehicle(vehicleId);
    this.vehicle.set(null);
    this.maintenanceRecords.set([]);
    this.documents.set([]);
    this.device.set(null);
    this.uploadingDocument.set(false);
    this.loading.set(false);
  }

  getDeviceStatus(): string {
    const timestamp = this.device()?.lastSeenAt;
    return deviceReportLabel(timestamp);
  }

  getDeviceStatusClass(): string {
    const status = this.getDeviceStatus();
    return status === 'Recent device report' ? 'online' : status === 'Stale device report' ? 'stale' : 'offline';
  }
}
