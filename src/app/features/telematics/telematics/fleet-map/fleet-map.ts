import { FleetTrackingService, emptyTracking } from '../../../../core/services/fleet-tracking.service';
import { reportingLabel, reportedAtText, ignitionLabel, trackingPopup, textPopup, validPosition } from '../../../../shared/models/tracking-presentation';
import {ActivatedRoute} from '@angular/router';
import { Subject, Subscription, of, takeUntil } from 'rxjs';

import {
  AfterViewInit,
  OnDestroy,
  Component,
  inject,
  signal
} from '@angular/core';

import * as L from 'leaflet';

import { TelematicsService } from '../../../../core/services/telematics.service';
import {
  FleetTelematicsLocation,
  TelematicsHistoryPoint,
  VehicleTrip
} from '../../../../shared/models/fleet-map.models';
import {MatButton} from '@angular/material/button';
import {DatePipe, DecimalPipe, NgIf} from '@angular/common';
import {LiveAlertEvent} from '../../../../shared/models/telematics.models';

delete (L.Icon.Default.prototype as any)._getIconUrl;

L.Icon.Default.mergeOptions({
  iconRetinaUrl:
    'assets/leaflet/marker-icon-2x.png',
  iconUrl:
    'assets/leaflet/marker-icon.png',
  shadowUrl:
    'assets/leaflet/marker-shadow.png'
});

@Component({
  selector: 'app-fleet-map',
  standalone: true,
  templateUrl: './fleet-map.html',
  imports: [
    MatButton,
    DatePipe,
    DecimalPipe
  ],
  styleUrl: './fleet-map.css'
})
export class FleetMapComponent implements AfterViewInit, OnDestroy {

  private readonly telematicsService = inject(TelematicsService);
  private readonly route = inject(ActivatedRoute);
  private readonly destroy$ = new Subject<void>();
  private markersLayer = L.layerGroup();
  private readonly trackingService = inject(FleetTrackingService);
  private trackingSubscription?: Subscription;
  private readonly scopeCancel = new Subject<void>();
  private readonly historyCancel = new Subject<void>();
  readonly tracking = signal(emptyTracking());
  readonly reportingLabel = reportingLabel;
  readonly reportedAtText = reportedAtText;
  readonly ignitionLabel = ignitionLabel;
  private fitted = false;
  private routeLayer = L.layerGroup();


  private playbackMarker?: L.Marker;
  private playbackTimer?: ReturnType<typeof setInterval>;
  private playbackPoints: TelematicsHistoryPoint[] = [];
  private playbackIndex = 0;
  private playbackHeading = 0;

  map!: L.Map;

  locations = signal<FleetTelematicsLocation[]>([]);

  fleetId = '';

  historyStart = signal<string>(this.toDatetimeLocal(new Date(Date.now() - 24 * 60 * 60 * 1000)));
  historyEnd = signal<string>(this.toDatetimeLocal(new Date()));

  readonly tripPlaybackActive = signal(false);
  trips = signal<VehicleTrip[]>([]);
  selectedVehicleId = signal<string | null>(null);
  selectedVehicle = signal<FleetTelematicsLocation | null>(null);
  selectedTrip = signal<VehicleTrip | null>(null);
  tripPage = signal(0);
  tripTotalPages = signal(0);

  alerts = signal<LiveAlertEvent[]>([]);

  ngAfterViewInit(): void {
    this.initializeMap();

    (this.route.paramMap ?? of(this.route.snapshot.paramMap))
      .pipe(takeUntil(this.destroy$))
      .subscribe(params => this.loadFleet(params.get('fleetId') ?? ''));
  }

  ngOnDestroy(): void {
    this.trackingSubscription?.unsubscribe();
    this.clearTrackingView();
    this.destroy$.next();
    this.destroy$.complete();
    this.scopeCancel.complete();
    this.historyCancel.complete();
    this.map?.remove();
  }

  private clearTrackingView(): void {
    this.scopeCancel.next();
    this.historyCancel.next();
    this.locations.set([]);
    this.selectedVehicle.set(null);
    this.closeTripsPanel();
    this.playbackPoints = [];
    this.markersLayer.clearLayers();
    this.routeLayer.clearLayers();
    this.alerts.set([]);
    this.map?.closePopup();
  }

  loadFleet(fleetId: string): void {
    this.trackingSubscription?.unsubscribe();
    this.clearTrackingView();
    this.fleetId = fleetId;
    this.fitted = false;
    this.tracking.set(emptyTracking());
    if (!fleetId) return;
    this.trackingSubscription = this.trackingService.watch(fleetId)
      .subscribe(state => {
        this.tracking.set(state);
        if (state.phase === 'denied' || state.phase === 'signed-out' ||
            state.phase === 'rechecking' || state.phase === 'unresolved') {
          this.clearTrackingView();
          this.fitted = false;
          this.map?.setView([28.5383, -81.3792], 8, { animate: false });
          return;
        }
        this.locations.set(state.locations);
        if (state.phase === 'warning') return;
        const selectedId = this.selectedVehicleId();
        const selected = state.locations.find(row => row.vehicleId === selectedId);
        if (selectedId && (!selected || !validPosition(selected))) {
          this.historyCancel.next();
          this.selectedVehicle.set(null);
          this.closeTripsPanel();
          this.playbackPoints = [];
        } else if (selected) this.selectedVehicle.set(selected);
        this.renderMarkers(state.locations);
      });
  }

  clearHistoryPoints(): void {
    this.historyCancel.next();
    this.stopTripPlayback();
    this.playbackPoints = [];
    this.routeLayer.clearLayers();
  }

  closeTripsPanel(): void {
    this.historyCancel.next();
    this.selectedVehicle.set(null);
    this.trips.set([]);
    this.selectedTrip.set(null);
    this.tripPage.set(0);
    this.tripTotalPages.set(0);
    this.selectedVehicleId.set(null);
    this.playbackPoints = [];
    this.stopTripPlayback();
    this.routeLayer.clearLayers();
  }

  clearLiveAlerts(): void {
    this.alerts.set([]);
  }

  private initializeMap(): void {
    this.map = L.map('fleet-map').setView([28.5383, -81.3792], 8);

    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19
    }).addTo(this.map);

    this.markersLayer.addTo(this.map);
    this.routeLayer.addTo(this.map);
  }

  showTrip(trip: VehicleTrip): void {
    if (!this.canRequestHistory()) return;
    this.historyCancel.next();
    this.stopTripPlayback();
    this.selectedTrip.set(trip);
    const vehicleId = this.selectedVehicleId();
    const vehicle = this.selectedVehicle();

    if (!vehicleId) {
      return;
    }

    this.telematicsService
      .getVehicleHistory(
        vehicleId,
        trip.startTime,
        trip.endTime
      )
      .pipe(takeUntil(this.scopeCancel), takeUntil(this.historyCancel), takeUntil(this.destroy$))
      .subscribe({ next: points => {

        this.routeLayer.clearLayers();

        this.playbackPoints = points.filter(validPosition);
        this.playbackIndex = 0;

        points.forEach(point => {

          if (!validPosition(point)) {
            return;
          }

          L.circleMarker(
            [point.latitude, point.longitude],
            {
              radius: 5,
              color: '#000000',
              fillColor: '#000000',
              fillOpacity: 0.9,
              weight: 1
            }
          )
            .bindPopup(textPopup(`
              ${vehicle?.label}
              Plate: ${vehicle?.licensePlate ?? 'N/A'}
              Speed: ${point.speedMph ?? 0} mph
              Time: ${new Date(point.recordedAt).toLocaleString()}
              Lat: ${point.latitude}
              Lon: ${point.longitude}
           `))
            .addTo(this.routeLayer);
        });
      }, error: (error: { status?: number }) => this.handleHistoryFailure(error) });
  }

  playTrip(): void {
    if (this.playbackPoints.length === 0) {
      return;
    }

    this.stopTripPlayback();

    this.tripPlaybackActive.set(true);

    this.playbackTimer = setInterval(() => {
      const point = this.playbackPoints[this.playbackIndex];

      if (
        !point ||
        point.latitude === null ||
        point.longitude === null
      ) {
        this.stopTripPlayback();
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

      const latLng: [number, number] = [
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
        this.playbackMarker = L.marker(latLng, {
          icon
        }).addTo(this.routeLayer);
      } else {
        this.playbackMarker.setLatLng(latLng);
        this.playbackMarker.setIcon(icon);
      }

      this.playbackMarker.setPopupContent(textPopup(`
      Playback
      Speed: ${point.speedMph ?? 0} mph
      Time: ${new Date(point.recordedAt).toLocaleString()}
    `));

      // Keep map centered on replay marker
      this.map.panTo(latLng, {
        animate: true,
        duration: 0.4
      });

      this.playbackIndex++;

      if (this.playbackIndex >= this.playbackPoints.length) {
        this.stopTripPlayback();
      }
    }, 500);
  }

  stopTripPlayback(): void {
    if (this.playbackTimer) {
      clearInterval(this.playbackTimer);
      this.playbackTimer = undefined;
    }

    this.tripPlaybackActive.set(false);

    this.playbackIndex = 0;
    this.playbackHeading = 0;

    if (this.playbackMarker) {
      this.routeLayer.removeLayer(this.playbackMarker);
      this.playbackMarker = undefined;
    }
  }

  nextTripsPage(): void {
    if (this.tripPage() < this.tripTotalPages() - 1) {
      this.tripPage.update(p => p + 1);

      const vehicle = this.selectedVehicle();

      if (vehicle) {
        this.loadTrips(vehicle.vehicleId);
      }
    }
  }

  previousTripsPage(): void {
    if (this.tripPage() > 0) {
      this.tripPage.update(p => p - 1);

      const vehicle = this.selectedVehicle();

      if (vehicle) {
        this.loadTrips(vehicle.vehicleId);
      }
    }
  }

  private renderMarkers(locations: FleetTelematicsLocation[]): void {
    this.markersLayer.clearLayers();

    const positionedLocations = locations.filter(
      (location): location is FleetTelematicsLocation & {
        latitude: number;
        longitude: number;
      } =>
        validPosition(location)
    );

    positionedLocations.forEach(location => {
      L.marker(
        [location.latitude, location.longitude],
        { icon: this.createVehicleIcon(location) }
      )
        .on('click', () => {
          this.closeTripsPanel();
          this.playbackPoints = [];
          this.selectedVehicle.set(location);
          this.selectedVehicleId.set(location.vehicleId);
          this.tripPage.set(0);
          this.loadTrips(location.vehicleId);
        })
        .bindPopup(trackingPopup(location))
        .addTo(this.markersLayer);
    });

    if (
      positionedLocations.length > 0 &&
      !this.tripPlaybackActive() && !this.fitted
    ) {
      const bounds = L.latLngBounds(
        positionedLocations.map(location => [
          location.latitude,
          location.longitude
        ])
      );

      this.map.fitBounds(bounds, {
        padding: [40, 40]
      });
      this.fitted = true;
    }
  }

  private getMarkerColor(location: FleetTelematicsLocation): string {
    const label = reportingLabel(location, this.tracking().checkedAt);
    return label === 'Fresh GPS fix' ? '#2563eb' : label === 'Stale GPS fix' ? '#f59e0b' : '#64748b';
  }

  private createVehicleIcon(location: FleetTelematicsLocation): L.DivIcon {
    const color = this.getMarkerColor(location);
    const heading = Number.isFinite(location.headingDegrees) ? location.headingDegrees! : 0;

    return L.divIcon({
      className: 'vehicle-marker',
      html: `
      <span
        class="material-icons vehicle-icon"
        style="color:${color}; transform: rotate(${heading}deg);">
        navigation
      </span>
    `,
      iconSize: [28, 28],
      iconAnchor: [14, 14],
      popupAnchor: [0, -12]
    });
  }

  private canRequestHistory(): boolean {
    return this.tracking().phase === 'ready' || this.tracking().phase === 'warning';
  }

  private handleHistoryFailure(error: { status?: number }): void {
    if (![401, 403, 404].includes(error.status ?? 0)) return;
    this.closeTripsPanel();
    this.trackingService.recheckAccess(this.fleetId);
  }

  private loadTrips(vehicleId: string): void {
    if (!this.canRequestHistory()) return;
    this.historyCancel.next();

    const start =
      this.toIsoFromDatetimeLocal(this.historyStart());

    const end =
      this.toIsoFromDatetimeLocal(this.historyEnd());

    this.telematicsService
      .getVehicleTrips(
        vehicleId,
        start,
        end,
        5,
        this.tripPage(),
        10
      )
      .pipe(takeUntil(this.scopeCancel), takeUntil(this.historyCancel), takeUntil(this.destroy$))
      .subscribe({
        next: response => {


          this.trips.set(response.content ?? []);
          this.tripPage.set(response.page ?? 0);
          this.tripTotalPages.set(response.totalPages ?? 0);
        },
        error: err => {
          this.handleHistoryFailure(err);
        }
      });
  }

  loadToday(): void {
    const now = new Date();

    const start = new Date();
    start.setHours(0, 0, 0, 0);

    this.historyStart.set(this.toDatetimeLocal(start));
    this.historyEnd.set(this.toDatetimeLocal(now));
  }

  loadLast7Days(): void {
    const now = new Date();

    const start = new Date();
    start.setDate(start.getDate() - 7);

    this.historyStart.set(this.toDatetimeLocal(start));
    this.historyEnd.set(this.toDatetimeLocal(now));
  }

  loadLast30Days(): void {
    const now = new Date();

    const start = new Date();
    start.setDate(start.getDate() - 30);

    this.historyStart.set(this.toDatetimeLocal(start));
    this.historyEnd.set(this.toDatetimeLocal(now));
  }

  formatDuration(minutes: number): string {

    const hours = Math.floor(minutes / 60);
    const mins = minutes % 60;

    if (hours === 0) {
      return `${mins} min`;
    }

    return `${hours}h ${mins}m`;
  }

  private showVehicleHistory(vehicle: FleetTelematicsLocation): void {
    if (!this.canRequestHistory()) return;
    this.historyCancel.next();
    const start = this.toIsoFromDatetimeLocal(this.historyStart());
    const end = this.toIsoFromDatetimeLocal(this.historyEnd());

    this.telematicsService.getVehicleHistory(vehicle.vehicleId, start, end)
      .pipe(takeUntil(this.scopeCancel), takeUntil(this.historyCancel), takeUntil(this.destroy$)).subscribe({ next: points => {
      this.routeLayer.clearLayers();

      const validPoints = points.filter(
        point => validPosition(point)
      );

      validPoints.forEach(point => {
        L.circleMarker([point.latitude!, point.longitude!], {
          radius: 5,
          color: '#000000',
          fillColor: '#000000',
          fillOpacity: 0.9,
          weight: 1
        })
          .bindPopup(textPopup(`
            ${vehicle.label}
            Plate: ${vehicle.licensePlate ?? 'N/A'}
            Speed: ${point.speedMph ?? 0} mph
            Time: ${new Date(point.recordedAt).toLocaleString()}
        `))
          .addTo(this.routeLayer);
      });

      if (validPoints.length > 0) {
        const bounds = L.latLngBounds(
          validPoints.map(point => [point.latitude!, point.longitude!] as [number, number])
        );

        this.map.fitBounds(bounds, {
          padding: [40, 40]
        });
      }
    }, error: (error: { status?: number }) => this.handleHistoryFailure(error) });
  }

  private toDatetimeLocal(date: Date): string {
    return date.toISOString().slice(0, 16);
  }

  private toIsoFromDatetimeLocal(value: string): string {
    return new Date(value).toISOString();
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

    const dLon = endLon - startLon;

    const y = Math.sin(dLon) * Math.cos(endLat);

    const x =
      Math.cos(startLat) * Math.sin(endLat) -
      Math.sin(startLat) *
      Math.cos(endLat) *
      Math.cos(dLon);

    const bearing =
      Math.atan2(y, x) * (180 / Math.PI);

    return (bearing + 360) % 360;
  }

  private toRadians(value: number): number {
    return value * (Math.PI / 180);
  }
}
