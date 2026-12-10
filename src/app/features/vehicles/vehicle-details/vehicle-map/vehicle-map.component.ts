import { FleetTrackingService, emptyTracking } from '../../../../core/services/fleet-tracking.service';
import { reportingLabel, reportedAtText, ignitionLabel, trackingPopup, textPopup, validPosition } from '../../../../shared/models/tracking-presentation';
import { Subject, takeUntil } from 'rxjs';
import {
  AfterViewInit,
  effect, untracked,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  input, OnDestroy,
  signal,
  viewChild
} from '@angular/core';
import {DatePipe, DecimalPipe} from '@angular/common';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

import * as L from 'leaflet';

import { TelematicsService } from '../../../../core/services/telematics.service';
import {
  TelematicsHistoryPoint,
  FleetTelematicsLocation,
  VehicleTrip
} from '../../../../shared/models/fleet-map.models';

import {MatTooltip} from '@angular/material/tooltip';

type ValidTelematicsHistoryPoint =
  TelematicsHistoryPoint & {
  latitude: number;
  longitude: number;
};

@Component({
  selector: 'app-vehicle-map',
  standalone: true,
  imports: [
    DatePipe,
    MatButtonModule,
    MatCardModule,
    MatIconModule,
    MatProgressSpinnerModule,
    DecimalPipe,
    MatTooltip
  ],
  templateUrl: './vehicle-map.component.html',
  styleUrl: './vehicle-map.component.css'
})
export class VehicleMapComponent implements AfterViewInit, OnDestroy {

  readonly mapMode = signal<'LIVE' | 'HISTORY'>('LIVE');
  readonly trips = signal<VehicleTrip[]>([]);
  readonly selectedTrip = signal<VehicleTrip | null>(null);
  readonly tripsLoading = signal(false);

  readonly tripPage = signal(0);
  readonly tripTotalPages = signal(0);

  readonly playbackRunning = signal(false);
  readonly playbackSpeed = signal(1);

  private resizeObserver?: ResizeObserver;
  private readonly tripLayer = L.layerGroup();

  private playbackHeading = 0;
  private playbackMarker?: L.Marker;
  private playbackTimer?: ReturnType<typeof setInterval>;
  private readonly pendingTimeouts = new Set<ReturnType<typeof setTimeout>>();
  private playbackPoints: TelematicsHistoryPoint[] = [];
  private playbackIndex = 0;

  private readonly trackingService = inject(FleetTrackingService);
  private readonly initialized = signal(false);
  private readonly scopeCancel = new Subject<void>();
  private readonly historyCancel = new Subject<void>();
  readonly tracking = signal(emptyTracking());
  readonly reportingLabel = reportingLabel;
  readonly reportedAtText = reportedAtText;
  readonly ignitionLabel = ignitionLabel;
  readonly validPosition = validPosition;

  constructor() {
    effect(onCleanup => {
      const fleet = this.fleetId();
      const vehicle = this.vehicleId();
      if (!this.initialized()) return;
      untracked(() => this.clearTrackingView());
      const subscription = untracked(() => this.trackingService.watch(fleet).subscribe(snapshot => {
        if (this.destroyRef.destroyed || this.fleetId() !== fleet || this.vehicleId() !== vehicle) return;
        this.tracking.set(snapshot);
        this.loading.set(snapshot.phase === 'loading' || snapshot.phase === 'rechecking');
        this.errorMessage.set(snapshot.phase === 'warning' ? 'Refresh failed. Showing last-known data when available.' :
          snapshot.phase === 'unresolved' ? 'Fleet tracking access could not be verified. Positions are hidden.' :
          snapshot.phase === 'denied' || snapshot.phase === 'signed-out' ? 'Tracking access unavailable.' : null);
        if (snapshot.phase === 'denied' || snapshot.phase === 'signed-out' ||
            snapshot.phase === 'rechecking' || snapshot.phase === 'unresolved') {
          this.clearTrackingView();
          this.map?.setView([29.1311, -82.1941], 13, { animate: false });
          return;
        }
        const state = snapshot.locations.find(row => row.vehicleId === vehicle) ?? null;
        const previous = this.currentState();
        this.currentState.set(state);
        if (!state || !validPosition(state)) {
          this.liveVehicleLayer.clearLayers();
          this.liveMarker = undefined;
          this.map?.closePopup();
          if (snapshot.phase === 'ready') {
            this.historyCancel.next();
            this.stopTripPlayback(true);
            this.tripLayer.clearLayers();
            this.trips.set([]);
            this.selectedTrip.set(null);
            this.playbackPoints = [];
          }
          return;
        }
        if (snapshot.phase !== 'warning' && this.mapMode() === 'LIVE') this.renderCurrentMarker(state, !previous || this.autoFollow());
      }));
      onCleanup(() => { subscription.unsubscribe(); this.scopeCancel.next(); });
    });
  }

  private clearTrackingView(): void {
    this.scopeCancel.next();
    for (const timeout of this.pendingTimeouts) clearTimeout(timeout);
    this.pendingTimeouts.clear();
    this.clearTripView();
    this.currentState.set(null);
    this.liveVehicleLayer.clearLayers();
    this.liveMarker = undefined;
    this.map?.closePopup();
  }

  private clearTripView(): void {
    this.historyCancel.next();
    this.tripsLoading.set(false);
    this.tripPage.set(0);
    this.tripTotalPages.set(0);
    this.stopTripPlayback(true);
    this.tripLayer.clearLayers();
    this.trips.set([]);
    this.selectedTrip.set(null);
    this.playbackPoints = [];
    this.historyPoints.set([]);
  }

  readonly fleetId = input.required<string>();
  readonly vehicleId = input.required<string>();
  readonly vehicleName = input<string>('Vehicle');
  readonly licensePlate = input<string>('');

  private readonly telematicsService = inject(TelematicsService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly mapContainer =
    viewChild.required<ElementRef<HTMLDivElement>>('mapContainer');

  readonly currentState = signal<FleetTelematicsLocation | null>(null);
  readonly loading = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly historyPoints = signal<TelematicsHistoryPoint[]>([]);
  readonly selectedRange = signal<'TODAY' | '7_DAYS' | '30_DAYS'>('TODAY');

  readonly autoFollow = signal(true);

  private map?: L.Map;
  // private routeLayer?: L.Polyline;
  private markerLayer = L.layerGroup();
  private liveMarker?: L.Marker;
  private readonly liveVehicleLayer = L.layerGroup();

  ngAfterViewInit(): void {
    this.initializeMap();
    this.observeMapSize();

    this.initialized.set(true);

    this.scheduleTask(() => {
      this.map?.invalidateSize(true);
    }, 300);
  }

  ngOnDestroy(): void {
    this.clearTrackingView();
    this.resizeObserver?.disconnect();

    if (this.playbackTimer) {
      clearInterval(this.playbackTimer);
    }

    for (const timeout of this.pendingTimeouts) {
      clearTimeout(timeout);
    }
    this.pendingTimeouts.clear();

    this.map?.remove();
  }

  private refreshMapSize(): void {
    this.scheduleTask(() => {
      this.map?.invalidateSize(true);
    }, 100);
  }

  showLiveMode(): void {
    this.mapMode.set('LIVE');

    this.stopTripPlayback(true);
    this.selectedTrip.set(null);
    this.tripLayer.clearLayers();

    const state = this.currentState();

    if (this.map && !this.map.hasLayer(this.liveVehicleLayer)) {
      this.liveVehicleLayer.addTo(this.map);
    }

    if (state) {
      this.renderCurrentMarker(state);
    }

    this.scheduleTask(() => {
      this.map?.invalidateSize(true);

      if (
        validPosition(state)
      ) {
        this.map?.setView(
          [
            state.latitude,
            state.longitude
          ],
          15
        );
      }
    }, 100);
  }

  private scheduleTask(callback: () => void, delay: number): void {
    const fleet = this.fleetId();
    const vehicle = this.vehicleId();
    const timeout = setTimeout(() => {
      this.pendingTimeouts.delete(timeout);
      if (this.destroyRef.destroyed || this.fleetId() !== fleet || this.vehicleId() !== vehicle) return;
      callback();
    }, delay);
    this.pendingTimeouts.add(timeout);
  }

  showHistoryMode(): void {
    this.mapMode.set('HISTORY');
    this.stopTripPlayback(true);
    this.tripLayer.clearLayers();
    this.tripPage.set(0);
    this.reloadTrips();

    if (this.mapMode() === 'HISTORY' && this.map?.hasLayer(this.liveVehicleLayer)) {
      this.map.removeLayer(this.liveVehicleLayer);
    }

    this.refreshMapSize();
  }

  formatDuration(minutes: number): string {

    const hours = Math.floor(minutes / 60);
    const mins = minutes % 60;

    if (hours === 0) {
      return `${mins} min`;
    }

    return `${hours}h ${mins}m`;
  }

  loadRange(
    range: 'TODAY' | '7_DAYS' | '30_DAYS'
  ): void {
    this.selectedRange.set(range);
    this.tripPage.set(0);
    this.selectedTrip.set(null);

    this.stopTripPlayback(true);
    this.tripLayer.clearLayers();

    const end = new Date();
    const start = new Date();

    switch (range) {
      case 'TODAY':
        start.setHours(0, 0, 0, 0);
        break;

      case '7_DAYS':
        start.setDate(end.getDate() - 7);
        break;

      case '30_DAYS':
        start.setDate(end.getDate() - 30);
        break;
    }

    this.loadTrips(start, end);
  }

  refresh(): void {
    this.loadRange(this.selectedRange());
  }

  toggleAutoFollow(): void {
    const enabled = !this.autoFollow();

    this.autoFollow.set(enabled);

    if (enabled) {
      const state = this.currentState();

      if (
        validPosition(state)
      ) {
        this.map?.panTo(
          [state.latitude, state.longitude],
          {
            animate: true,
            duration: 0.6
          }
        );
      }
    }
  }

  private initializeMap(): void {
    this.map = L.map(this.mapContainer().nativeElement, {
      center: [29.1311, -82.1941],
      zoom: 13
    });

    L.tileLayer(
      'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
      {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap contributors'
      }
    ).addTo(this.map);

    this.liveVehicleLayer.addTo(this.map);
    this.tripLayer.addTo(this.map);
  }

  private renderCurrentMarker(
    state: FleetTelematicsLocation,
    centerMap = false
  ): void {
    if (
      !this.map ||
      !validPosition(state)
    ) {
      return;
    }

    const position: L.LatLngExpression = [
      state.latitude,
      state.longitude
    ];

    const icon = this.createVehicleIcon(state);

    if (!this.liveMarker) {
      this.liveMarker = L.marker(position, { icon })
        .addTo(this.liveVehicleLayer)
        .bindPopup(this.buildVehiclePopup(state));
    } else {
      this.liveMarker.setLatLng(position);
      this.liveMarker.setIcon(icon);
      this.liveMarker.setPopupContent(
        this.buildVehiclePopup(state)
      );
    }

    if (centerMap) {
      this.map.setView(position, 15);
    }
  }

  private buildVehiclePopup(state: FleetTelematicsLocation): HTMLElement {
    return trackingPopup(state);
  }

  private handleHistoryFailure(error: { status?: number }): void {
    if (![401, 403, 404].includes(error.status ?? 0)) return;
    this.clearTripView();
    this.mapMode.set('LIVE');
    this.trackingService.recheckAccess(this.fleetId());
    if (this.map && !this.map.hasLayer(this.liveVehicleLayer)) {
      this.liveVehicleLayer.addTo(this.map);
    }
  }

  private loadTrips(start: Date, end: Date): void {
    const fleet = this.fleetId();
    const vehicle = this.vehicleId();
    const current = () => !this.destroyRef.destroyed && this.fleetId() === fleet && this.vehicleId() === vehicle;
    this.historyCancel.next();
    if (this.tracking().phase !== 'ready' && this.tracking().phase !== 'warning') return;
    this.tripsLoading.set(true);

    this.telematicsService
      .getVehicleTrips(
        this.vehicleId(),
        start.toISOString(),
        end.toISOString(),
        5,
        this.tripPage(),
        10
      )
      .pipe(takeUntil(this.scopeCancel), takeUntil(this.historyCancel), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: response => {
          if (!current()) return;
          this.trips.set(response.content ?? []);
          this.tripPage.set(response.page ?? 0);
          this.tripTotalPages.set(response.totalPages ?? 0);
          this.tripsLoading.set(false);
        },
        error: error => {
          if (!current()) return;
          this.handleHistoryFailure(error);
          this.trips.set([]);
          this.tripsLoading.set(false);
        }
      });
  }

  private reloadTrips(): void {
    const end = new Date();
    const start = new Date();

    switch (this.selectedRange()) {
      case 'TODAY':
        start.setHours(0, 0, 0, 0);
        break;

      case '7_DAYS':
        start.setDate(end.getDate() - 7);
        break;

      case '30_DAYS':
        start.setDate(end.getDate() - 30);
        break;
    }

    this.loadTrips(start, end);
  }

  showTrip(trip: VehicleTrip): void {
    const fleet = this.fleetId();
    const vehicle = this.vehicleId();
    const current = () => !this.destroyRef.destroyed && this.fleetId() === fleet && this.vehicleId() === vehicle;
    if (this.tracking().phase !== 'ready' && this.tracking().phase !== 'warning') return;
    this.historyCancel.next();
    this.stopTripPlayback();
    this.selectedTrip.set(trip);
    this.tripLayer.clearLayers();

    this.telematicsService
      .getVehicleHistory(
        this.vehicleId(),
        trip.startTime,
        trip.endTime
      )
      .pipe(takeUntil(this.scopeCancel), takeUntil(this.historyCancel), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: points => {
          if (!current()) return;
          const validPoints = points.filter(
            point =>
              validPosition(point)
          );

          this.playbackPoints = validPoints;
          this.playbackIndex = 0;

          if (validPoints.length === 0 || !this.map) {
            return;
          }

          const coordinates: L.LatLngExpression[] =
            validPoints.map(point => [
              point.latitude!,
              point.longitude!
            ]);

          const route = L.polyline(coordinates, {
            color: '#2563eb',
            weight: 5,
            opacity: 0.85
          }).addTo(this.tripLayer);

          const first = validPoints[0];
          const last = validPoints[validPoints.length - 1];

          L.circleMarker(
            [first.latitude!, first.longitude!],
            {
              radius: 8,
              color: '#16a34a',
              fillColor: '#16a34a',
              fillOpacity: 1
            }
          )
            .bindPopup('Trip start')
            .addTo(this.tripLayer);

          L.circleMarker(
            [last.latitude!, last.longitude!],
            {
              radius: 8,
              color: '#dc2626',
              fillColor: '#dc2626',
              fillOpacity: 1
            }
          )
            .bindPopup('Trip end')
            .addTo(this.tripLayer);

          this.map.fitBounds(route.getBounds(), {
            padding: [35, 35],
            maxZoom: 16
          });
        },
        error: error => {
          if (!current()) return;
          this.handleHistoryFailure(error);
        }
      });
  }

  playTrip(): void {
    if (
      this.playbackPoints.length === 0 ||
      this.playbackRunning()
    ) {
      return;
    }

    this.playbackRunning.set(true);

    const intervalMs = 500 / this.playbackSpeed();

    this.playbackTimer = setInterval(() => {
      const point = this.playbackPoints[this.playbackIndex];

      if (
        !point ||
        point.latitude === null ||
        point.longitude === null
      ) {
        this.stopTripPlayback(false);
        return;
      }

      const nextPoint =
        this.playbackPoints[this.playbackIndex + 1];

      let heading = this.playbackHeading;

      if (
        nextPoint &&
        nextPoint.latitude !== null &&
        nextPoint.longitude !== null
      ) {
        heading = this.calculateBearing(
          point.latitude,
          point.longitude,
          nextPoint.latitude,
          nextPoint.longitude
        );

        this.playbackHeading = heading;
      }

      const position: L.LatLngExpression = [
        point.latitude,
        point.longitude
      ];

      const icon = L.divIcon({
        className: 'playback-marker',
        html: `
        <span
          class="material-icons playback-icon"
          style="transform: rotate(${heading}deg);"
        >
          navigation
        </span>
      `,
        iconSize: [32, 32],
        iconAnchor: [16, 16]
      });

      if (!this.playbackMarker) {
        this.playbackMarker = L.marker(position, {
          icon
        }).addTo(this.tripLayer);
      } else {
        this.playbackMarker.setLatLng(position);
        this.playbackMarker.setIcon(icon);
      }

      this.playbackMarker.setPopupContent(textPopup(`
      <strong>Trip playback</strong><br>
      Speed: ${point.speedMph ?? 0} mph<br>
      Time: ${new Date(point.recordedAt).toLocaleString()}
    `));

      if (
        this.mapMode() === 'HISTORY' &&
        this.autoFollow()
      ) {
        this.map?.panTo(position, {
          animate: true,
          duration: 0.4
        });
      }

      this.playbackIndex++;

      if (this.playbackIndex >= this.playbackPoints.length) {
        this.stopTripPlayback(false);
      }
    }, intervalMs);
  }

  pauseTripPlayback(): void {
    if (this.playbackTimer) {
      clearInterval(this.playbackTimer);
      this.playbackTimer = undefined;
    }

    this.playbackRunning.set(false);
  }

  stopTripPlayback(reset = true): void {
    this.pauseTripPlayback();

    if (reset) {
      this.playbackIndex = 0;

      if (this.playbackMarker) {
        this.tripLayer.removeLayer(this.playbackMarker);
        this.playbackMarker = undefined;
      }
    }
  }

  restartTripPlayback(): void {
    this.stopTripPlayback(true);
    this.playTrip();
  }

  setPlaybackSpeed(speed: number): void {
    const wasRunning = this.playbackRunning();

    this.pauseTripPlayback();
    this.playbackSpeed.set(speed);

    if (wasRunning) {
      this.playTrip();
    }
  }

  previousTripsPage(): void {
    if (this.tripPage() === 0) {
      return;
    }

    this.tripPage.update(page => page - 1);
    this.reloadTrips();
  }

  nextTripsPage(): void {
    if (this.tripPage() >= this.tripTotalPages() - 1) {
      return;
    }

    this.tripPage.update(page => page + 1);
    this.reloadTrips();
  }

  private observeMapSize(): void {
    const element = this.mapContainer().nativeElement;

    this.resizeObserver = new ResizeObserver(() => {
      requestAnimationFrame(() => {
        if (!this.destroyRef.destroyed) this.map?.invalidateSize(false);
      });
    });

    this.resizeObserver.observe(element);
  }

  private createVehicleIcon(
    state: FleetTelematicsLocation
  ): L.DivIcon {
    const heading = Number.isFinite(state.headingDegrees) ? state.headingDegrees! : 0;

    const label = reportingLabel(state, this.tracking().checkedAt);
    const color = label === 'Fresh GPS fix' ? '#2563eb' : label === 'Stale GPS fix' ? '#f59e0b' : '#64748b';

    return L.divIcon({
      className: 'vehicle-map-marker',
      html: `
      <span
        class="material-icons vehicle-map-icon"
        style="
          color: ${color};
          transform: rotate(${heading}deg);
        "
      >
        navigation
      </span>
    `,
      iconSize: [34, 34],
      iconAnchor: [17, 17],
      popupAnchor: [0, -14]
    });
  }

  private calculateBearing(
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number
  ): number {
    const startLat = this.toRadians(lat1);
    const startLon = this.toRadians(lon1);
    const endLat = this.toRadians(lat2);
    const endLon = this.toRadians(lon2);

    const deltaLon = endLon - startLon;

    const y =
      Math.sin(deltaLon) *
      Math.cos(endLat);

    const x =
      Math.cos(startLat) * Math.sin(endLat) -
      Math.sin(startLat) *
      Math.cos(endLat) *
      Math.cos(deltaLon);

    const bearing =
      Math.atan2(y, x) * (180 / Math.PI);

    return (bearing + 360) % 360;
  }

  private toRadians(value: number): number {
    return value * (Math.PI / 180);
  }
}
