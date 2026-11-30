import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse, HttpResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { finalize, Subject } from 'rxjs';
import { MaintenanceComponent } from './maintenance.component';
import { NotificationService } from '../../../core/services/notification.service';
import { VehicleDocumentService } from '../../../core/services/vehicle-document.service';
import { VehicleDocument } from '../../../shared/models/vehicle-document.models';
import { environment } from '../../../../environments/environment';

const api = environment.apiBaseUrl;
const doc: VehicleDocument = {
  id: 'synthetic-maintenance-document',
  vehicleId: 'synthetic-vehicle',
  originalFileName: 'synthetic.txt',
  fileSize: 4,
  createdAt: '2026-01-01',
};

describe('maintenance document download lifecycle', () => {
  let fixture: ComponentFixture<MaintenanceComponent>;
  let component: MaintenanceComponent;
  let http: HttpTestingController;
  let destroyed: boolean;
  let effects: string[];
  let saves: Array<{ href: string; name: string }>;
  const notices = { error: vi.fn(), success: vi.fn() };

  beforeEach(() => {
    localStorage.clear();
    destroyed = false;
    effects = [];
    saves = [];
    notices.error.mockClear();
    notices.success.mockClear();
    vi.spyOn(MaintenanceComponent.prototype, 'ngOnInit').mockImplementation(() => {});
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      effects.push('create');
      return 'blob:synthetic-download';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {
      effects.push('revoke');
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      effects.push('click');
      saves.push({ href: this.href, name: this.download });
    });
    TestBed.configureTestingModule({
      imports: [MaintenanceComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: NotificationService, useValue: notices },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(MaintenanceComponent);
    component = fixture.componentInstance;
    component.selectedFleetId.set('synthetic-fleet');
    component.selectedVehicleId.set(doc.vehicleId);
    fixture.detectChanges();
  });

  afterEach(() => {
    if (!destroyed) fixture.destroy();
    http.verify();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  function pendingDownload() {
    component.downloadDocument(doc);
    return http.expectOne({
      method: 'GET',
      url: api + '/vehicle-documents/' + doc.id + '/download',
    });
  }

  function leave(boundary: 'destroy' | 'fleet' | 'vehicle'): void {
    if (boundary === 'destroy') {
      fixture.destroy();
      destroyed = true;
    } else if (boundary === 'fleet') {
      component.onFleetChange('synthetic-other-fleet');
      http.expectOne(api + '/fleets/synthetic-other-fleet/vehicles').flush([]);
    } else {
      component.onVehicleChange('synthetic-other-vehicle');
      http.expectOne(api + '/vehicles/synthetic-other-vehicle/maintenance').flush([]);
    }
  }

  it.each(['destroy', 'fleet', 'vehicle'] as const)(
    'cancels pending downloads and suppresses late save/error callbacks on %s',
    (boundary) => {
      const pending = pendingDownload();
      expect(pending.request.responseType).toBe('blob');
      expect(pending.cancelled).toBe(false);

      // The HTTP mock refuses delivery after cancellation. A separate controlled
      // stream also exercises late next/error emissions after the scope closes.
      const late = new Subject<HttpResponse<Blob>>();
      const unsubscribed = vi.fn();
      vi.spyOn(TestBed.inject(VehicleDocumentService), 'downloadDocument').mockReturnValueOnce(
        late.pipe(finalize(unsubscribed)),
      );
      component.downloadDocument({ ...doc, id: 'synthetic-late-document' });

      leave(boundary);

      expect(pending.cancelled).toBe(true);
      expect(unsubscribed).toHaveBeenCalledOnce();
      late.next(new HttpResponse({ body: new Blob(['late']) }));
      late.error(
        new HttpErrorResponse({
          status: 403,
          error: { message: 'Synthetic stale download error.' },
        }),
      );
      expect(effects).toEqual([]);
      expect(saves).toEqual([]);
      expect(notices.error).not.toHaveBeenCalled();
      expect(notices.success).not.toHaveBeenCalled();
      http.expectNone(() => true);
    },
  );

  it('saves an in-scope response once and revokes its object URL after the click', () => {
    const pending = pendingDownload();
    const blob = new Blob(['test'], { type: 'text/plain' });

    pending.flush(blob);

    expect(URL.createObjectURL).toHaveBeenCalledExactlyOnceWith(blob);
    expect(saves).toEqual([{ href: 'blob:synthetic-download', name: doc.originalFileName }]);
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:synthetic-download');
    expect(effects).toEqual(['create', 'click', 'revoke']);
    expect(notices.error).not.toHaveBeenCalled();
    http.expectNone(() => true);
  });

  it('keeps the in-scope HTTP error fallback without saving a file', () => {
    pendingDownload().flush(new Blob(['synthetic denial']), {
      status: 403,
      statusText: 'Forbidden',
    });

    expect(notices.error).toHaveBeenCalledExactlyOnceWith('Unable to download document.');
    expect(effects).toEqual([]);
    expect(saves).toEqual([]);
    http.expectNone(() => true);
  });

  it('keeps a provided in-scope error message without saving a file', () => {
    const response = new Subject<HttpResponse<Blob>>();
    vi.spyOn(TestBed.inject(VehicleDocumentService), 'downloadDocument').mockReturnValueOnce(
      response,
    );
    component.downloadDocument(doc);

    response.error(
      new HttpErrorResponse({ status: 403, error: { message: 'Synthetic download denied.' } }),
    );

    expect(notices.error).toHaveBeenCalledExactlyOnceWith('Synthetic download denied.');
    expect(effects).toEqual([]);
    expect(saves).toEqual([]);
    http.expectNone(() => true);
  });

  it('keeps the existing empty-body feedback without saving a file', () => {
    pendingDownload().flush(null);

    expect(component.errorMessage()).toBe('Unable to download document.');
    expect(notices.error).not.toHaveBeenCalled();
    expect(effects).toEqual([]);
    expect(saves).toEqual([]);
  });
});
