import React from 'react';
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TrackDeliveryPage } from './TrackDeliveryPage';
import * as donationApi from '../api/donationApi';
import * as AuthContextModule from '../context/AuthContext';
import * as cameraService from '../utils/cameraService';
import { ToastProvider } from '../context/ToastContext';
import { DeliveryTrackingProvider } from '../context/DeliveryTrackingContext';
import { RouteEtaDto } from '../types';
import '@testing-library/jest-dom/vitest';
import { Client } from '@stomp/stompjs';

vi.mock('../api/donationApi', () => ({
  getDonationById: vi.fn(),
  getDeliveryByDonationId: vi.fn(),
  getLiveLocation: vi.fn(),
  completeDelivery: vi.fn(),
  getDeliveryProofPhoto: vi.fn(),
  getDeliveryRouteEta: vi.fn(),
}));

vi.mock('../utils/cameraService', () => ({
  capturePhotoWithCamera: vi.fn(),
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: vi.fn(),
}));

// Mock STOMP Client
const mockStompClient = {
  activate: vi.fn(),
  deactivate: vi.fn(),
  subscribe: vi.fn(),
  connected: false,
};

vi.mock('@stomp/stompjs', () => {
  return {
    Client: class {
      activate = mockStompClient.activate;
      deactivate = mockStompClient.deactivate;
      subscribe = mockStompClient.subscribe;
      get connected() { return mockStompClient.connected; }
      constructor(config: any) {
        if (config?.onConnect) {
          setTimeout(config.onConnect, 10);
        }
      }
    },
  };
});

// Mock Leaflet
vi.mock('react-leaflet', () => ({
  MapContainer: ({ children }: any) => <div data-testid="map-container">{children}</div>,
  TileLayer: () => <div data-testid="tile-layer" />,
  Marker: ({ children }: any) => <div data-testid="marker">{children}</div>,
  Popup: ({ children }: any) => <div data-testid="popup">{children}</div>,
  Polyline: ({ positions }: any) => <div data-testid="polyline" data-positions={JSON.stringify(positions)} />,
  useMap: () => ({ panTo: vi.fn(), setView: vi.fn() }),
}));

describe('TrackDeliveryPage', () => {
  const mockDonation = {
    id: 'test-id',
    category: 'CLOTHES',
    status: 'PICKED_UP',
    pickupLat: 28.1,
    pickupLng: 77.1,
    pickupAddress: '100 Main St, New Delhi',
    ngo: { name: 'Test NGO', latitude: 28.2, longitude: 77.2, address: 'Test Address' },
  };

  const mockDelivery = {
    id: 'delivery-1',
    status: 'PICKED_UP',
    lastLat: 28.15,
    lastLng: 77.15,
    lastLocationAt: new Date().toISOString(),
  };

  const mockRouteEta: RouteEtaDto = {
    deliveryId: 'delivery-1',
    donationId: 'test-id',
    deliveryStatus: 'PICKED_UP',
    destinationType: 'NGO_HUB',
    destinationAddress: 'Test Address',
    originLat: 28.15,
    originLng: 77.15,
    driverLastLocationAt: new Date().toISOString(),
    staleGps: false,
    destinationLat: 28.2,
    destinationLng: 77.2,
    roadDistanceKm: 7.6,
    roadDistanceMeters: 7600,
    durationMinutes: 28,
    durationSeconds: 1680,
    calculatedAt: new Date().toISOString(),
    trafficAware: false,
    provider: 'OSRM',
    routingStatus: 'SUCCESS',
    statusMessage: 'Route calculated via OpenStreetMap road routing.',
    routeCoordinates: [[28.15, 77.15], [28.2, 77.2]],
  };

  let mockLoc: any;

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 9, 5, 12, 0, 0));
    mockLoc = { lat: 28.15, lng: 77.15, timestamp: new Date().toISOString() };
    vi.clearAllMocks();

    vi.mocked(donationApi.getDonationById).mockResolvedValue(mockDonation as any);
    vi.mocked(donationApi.getDeliveryByDonationId).mockResolvedValue(mockDelivery as any);
    vi.mocked(donationApi.getLiveLocation).mockResolvedValue(mockLoc);
    vi.mocked(donationApi.getDeliveryProofPhoto).mockResolvedValue('data:image/jpeg;base64,cHJvb2Y=');
    vi.mocked(donationApi.getDeliveryRouteEta).mockResolvedValue(mockRouteEta);

    vi.mocked(AuthContextModule.useAuth).mockReturnValue({
      token: 'test-token',
      user: { role: 'VOLUNTEER' },
    } as any);

    mockStompClient.connected = false;
    mockStompClient.activate.mockClear();
    mockStompClient.deactivate.mockClear();
    mockStompClient.subscribe.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const renderPage = () => {
    return render(
      <ToastProvider>
        <DeliveryTrackingProvider>
          <MemoryRouter initialEntries={['/track/test-id']}>
            <Routes>
              <Route path="/track/:id" element={<TrackDeliveryPage />} />
            </Routes>
          </MemoryRouter>
        </DeliveryTrackingProvider>
      </ToastProvider>
    );
  };

  it('1. renders and fetches initial donation, location, and backend route ETA', async () => {
    renderPage();

    expect(screen.getByText('Initializing live map tracker...')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument();
    });

    expect(donationApi.getDonationById).toHaveBeenCalledWith('test-id');
    expect(donationApi.getLiveLocation).toHaveBeenCalledWith('test-id');
    expect(donationApi.getDeliveryRouteEta).toHaveBeenCalledWith('test-id');

    expect(screen.getByText(/Live Delivery Tracking/i)).toBeInTheDocument();
    expect(screen.getByText(/CLOTHES/i)).toBeInTheDocument();
  });

  it('2. displays authoritative road distance, target destination, and road routing notice without ETA UI', async () => {
    renderPage();

    await waitFor(() => expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument());

    // Distance remaining
    await waitFor(() => {
      expect(screen.getByText('7.6 km')).toBeInTheDocument();
    });
    expect(screen.getByText(/Road distance remaining/i)).toBeInTheDocument();

    // Target destination preserved
    expect(screen.getByText(/Target Destination/i)).toBeInTheDocument();
    expect(screen.getAllByText('Test NGO').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Test Address').length).toBeGreaterThan(0);

    // OpenStreetMap road routing notice retained without ETA/traffic text
    expect(screen.getByText(/Route calculated via OpenStreetMap road routing\./i)).toBeInTheDocument();

    // ETA-related UI must be absent
    expect(screen.queryByText(/Estimated arrival/i)).not.toBeInTheDocument();
    expect(screen.queryByText('28 min')).not.toBeInTheDocument();
    expect(screen.queryByText(/auto-refreshed/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/live traffic/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/\bETA\b/i)).not.toBeInTheDocument();

    // Map polyline rendered from backend coordinates
    const polylines = screen.getAllByTestId('polyline');
    const routePolyline = polylines.find(p => p.getAttribute('data-positions')?.includes('28.15'));
    expect(routePolyline).toBeDefined();
  });

  it('3. displays warning banner when driver GPS is marked stale by backend', async () => {
    vi.mocked(donationApi.getDeliveryRouteEta).mockResolvedValue({
      ...mockRouteEta,
      staleGps: true,
      driverLastLocationAt: new Date(2026, 9, 5, 11, 55, 0).toISOString(),
    });

    renderPage();

    await waitFor(() => expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument());

    await waitFor(() => {
      expect(screen.getByText(/Warning: Location update is delayed \(Driver offline\)/i)).toBeInTheDocument();
    });
    expect(screen.queryByText(/\bETA\b/i)).not.toBeInTheDocument();
  });

  it('4. displays fallback notice when routingStatus is FALLBACK_ESTIMATE', async () => {
    vi.mocked(donationApi.getDeliveryRouteEta).mockResolvedValue({
      ...mockRouteEta,
      routingStatus: 'FALLBACK_ESTIMATE',
      provider: 'ESTIMATED_FALLBACK',
      roadDistanceKm: 8.5,
      durationMinutes: 20,
    });

    renderPage();

    await waitFor(() => expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument());

    await waitFor(() => {
      expect(screen.getByText(/Estimated distance based on urban road network factor \(OSRM route unavailable\)/i)).toBeInTheDocument();
    });
    expect(screen.getByText('8.5 km')).toBeInTheDocument();
    expect(screen.queryByText('20 min')).not.toBeInTheDocument();
  });

  it('5. displays missing destination coordinates message without crashing or inventing a route', async () => {
    vi.mocked(donationApi.getDeliveryRouteEta).mockResolvedValue({
      ...mockRouteEta,
      routingStatus: 'MISSING_COORDINATES',
      roadDistanceKm: null,
      durationMinutes: null,
      routeCoordinates: [],
    });

    renderPage();

    await waitFor(() => expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument());

    await waitFor(() => {
      expect(screen.getByText(/Destination coordinates unavailable for road routing/i)).toBeInTheDocument();
    });
  });

  it('6. shows Mark Delivered modal (Verification Form) for volunteer on PICKED_UP delivery and handles submit with camera-only capture', async () => {
    renderPage();

    await waitFor(() => expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument());

    expect(screen.getByText('Verification Form')).toBeInTheDocument();

    // 1. Confirm NO file input exists
    expect(document.querySelector('input[type="file"]')).toBeNull();

    const completeBtn = screen.getByRole('button', { name: /Complete Delivery/i });
    expect(completeBtn).toBeDisabled();

    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    // Fill OTP
    const otpInputs = screen.getAllByRole('textbox');
    for (let i = 0; i < 6; i++) {
      await user.type(otpInputs[i], '1');
    }

    // Capture photo via camera
    const file = new File(['dummy content'], 'proof.jpg', { type: 'image/jpeg' });
    vi.mocked(cameraService.capturePhotoWithCamera).mockResolvedValueOnce({
      file,
      previewUrl: 'blob:http://localhost/proof-preview',
    });

    const captureBtn = screen.getByTestId('capture-proof-btn');
    await user.click(captureBtn);

    expect(cameraService.capturePhotoWithCamera).toHaveBeenCalledWith('delivery-proof');

    // Preview rendered, complete button now active
    await waitFor(() => {
      expect(screen.getByAltText('Delivery proof preview')).toBeInTheDocument();
      expect(completeBtn).not.toBeDisabled();
    });

    vi.mocked(donationApi.completeDelivery).mockResolvedValueOnce({
      ...mockDelivery,
      status: 'DELIVERED',
      proofImageUrl: '/api/volunteer/deliveries/delivery-1/proof-image',
    } as any);

    await user.click(completeBtn);

    expect(donationApi.completeDelivery).toHaveBeenCalledWith('delivery-1', '111111', file);
  });

  it('6b. allows retaking and removing captured delivery proof photo without clearing OTP', async () => {
    renderPage();

    await waitFor(() => expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument());

    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    // Fill partial OTP
    const otpInputs = screen.getAllByRole('textbox');
    await user.type(otpInputs[0], '5');

    // 1. First camera capture
    const firstFile = new File(['first'], 'first-proof.jpg', { type: 'image/jpeg' });
    vi.mocked(cameraService.capturePhotoWithCamera).mockResolvedValueOnce({
      file: firstFile,
      previewUrl: 'blob:http://localhost/first-proof',
    });

    await user.click(screen.getByTestId('capture-proof-btn'));

    await waitFor(() => {
      expect(screen.getByText('first-proof.jpg')).toBeInTheDocument();
    });

    // 2. Retake photo with new capture
    const secondFile = new File(['second'], 'second-proof.jpg', { type: 'image/jpeg' });
    vi.mocked(cameraService.capturePhotoWithCamera).mockResolvedValueOnce({
      file: secondFile,
      previewUrl: 'blob:http://localhost/second-proof',
    });

    await user.click(screen.getByTestId('retake-proof-btn'));

    await waitFor(() => {
      expect(screen.getByText('second-proof.jpg')).toBeInTheDocument();
    });

    vi.mocked(cameraService.capturePhotoWithCamera).mockResolvedValueOnce(null);
    await user.click(screen.getByTestId('retake-proof-btn'));
    expect(screen.getByText('second-proof.jpg')).toBeInTheDocument();

    // 3. Remove photo
    await user.click(screen.getByTestId('remove-proof-btn'));

    await waitFor(() => {
      expect(screen.queryByText('second-proof.jpg')).not.toBeInTheDocument();
      expect(screen.getByTestId('capture-proof-btn')).toBeInTheDocument();
    });

    // OTP was preserved throughout
    expect(otpInputs[0]).toHaveValue('5');
  });

  it('6c. preserves the workflow when camera capture is cancelled', async () => {
    renderPage();
    await waitFor(() => expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument());

    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const otpInputs = screen.getAllByRole('textbox');
    await user.type(otpInputs[0], '7');

    vi.mocked(cameraService.capturePhotoWithCamera).mockResolvedValueOnce(null);
    await user.click(screen.getByTestId('capture-proof-btn'));

    expect(otpInputs[0]).toHaveValue('7');
    expect(screen.getByTestId('capture-proof-btn')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Complete Delivery/i })).toBeDisabled();
  });

  it('6d. does not mark delivery complete when proof upload fails', async () => {
    renderPage();
    await waitFor(() => expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument());

    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const otpInputs = screen.getAllByRole('textbox');
    for (let i = 0; i < 6; i++) await user.type(otpInputs[i], '1');

    const file = new File(['proof'], 'proof.jpg', { type: 'image/jpeg' });
    vi.mocked(cameraService.capturePhotoWithCamera).mockResolvedValueOnce({
      file,
      previewUrl: 'blob:http://localhost/proof-upload-failure',
    });
    await user.click(screen.getByTestId('capture-proof-btn'));
    vi.mocked(donationApi.completeDelivery).mockRejectedValueOnce(new Error('Upload failed'));

    await user.click(screen.getByRole('button', { name: /Complete Delivery/i }));

    await waitFor(() => expect(screen.getByText('Upload failed')).toBeInTheDocument());
    expect(donationApi.completeDelivery).toHaveBeenCalledWith('delivery-1', '111111', file);
    expect(screen.queryByText('Delivery Completed & Verified')).not.toBeInTheDocument();
  });

  it.each(['DONOR', 'NGO'] as const)('6e. allows the authorized %s to view the stored proof photo', async (role) => {
    vi.mocked(AuthContextModule.useAuth).mockReturnValue({
      token: 'viewer-token',
      user: { role, id: `${role.toLowerCase()}-user` },
    } as any);
    vi.mocked(donationApi.getDonationById).mockResolvedValue({
      ...mockDonation,
      status: 'DELIVERED',
    } as any);
    vi.mocked(donationApi.getDeliveryByDonationId).mockResolvedValue({
      ...mockDelivery,
      status: 'DELIVERED',
      proofImageUrl: '/api/volunteer/deliveries/delivery-1/proof-image',
    } as any);

    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await waitFor(() => expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'View proof photo' }));

    expect(await screen.findByRole('dialog', { name: 'Proof of Delivery' })).toBeInTheDocument();
    expect(donationApi.getDeliveryProofPhoto).toHaveBeenCalledWith('delivery-1');
  });

  it('7. displays Delivery Completed and stops tracking when donation is marked DELIVERED', async () => {
    vi.mocked(AuthContextModule.useAuth).mockReturnValue({
      token: 'ngo-token',
      user: { role: 'NGO', id: 'ngo-user-1' },
    } as any);

    vi.mocked(donationApi.getDonationById).mockResolvedValue({
      ...mockDonation,
      status: 'DELIVERED',
    } as any);

    vi.mocked(donationApi.getDeliveryByDonationId).mockResolvedValue({
      id: 'delivery-done',
      donationId: 'test-id',
      status: 'DELIVERED',
      lastLat: 28.15,
      lastLng: 77.15,
    } as any);

    renderPage();

    await waitFor(() => expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument());

    expect(screen.getAllByText(/Delivery Completed/i).length).toBeGreaterThan(0);
    expect(screen.getByTestId('map-container')).toBeInTheDocument();
  });
  it('8. displays dash for road distance when driver is offline without fabricating a value', async () => {
    vi.mocked(donationApi.getDeliveryRouteEta).mockResolvedValue({
      ...mockRouteEta,
      routingStatus: 'DRIVER_OFFLINE',
      durationMinutes: null,
      roadDistanceKm: null,
      routeCoordinates: [],
    });

    renderPage();

    await waitFor(() => expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument());

    await waitFor(() => {
      expect(screen.getByText('Waiting for driver GPS location...')).toBeInTheDocument();
    });

    // Road distance stat displays dash, never a hardcoded value
    expect(screen.getAllByText('—').length).toBeGreaterThan(0);
    expect(screen.queryByText(/Estimated arrival/i)).not.toBeInTheDocument();
  });

  it('9. prevents older asynchronous route response from overwriting newer distance response', async () => {
    let resolveFirst: (val: any) => void;
    const firstPromise = new Promise((resolve) => {
      resolveFirst = resolve;
    });

    const secondResponse = {
      ...mockRouteEta,
      durationMinutes: 12,
      roadDistanceKm: 3.5,
    };

    // First call hangs, second call resolves immediately with 3.5 km
    vi.mocked(donationApi.getDeliveryRouteEta)
      .mockReturnValueOnce(firstPromise as any)
      .mockResolvedValueOnce(secondResponse);

    renderPage();

    await waitFor(() => expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument());

    // Second call resolves
    await waitFor(() => {
      expect(screen.getByText('3.5 km')).toBeInTheDocument();
    });

    // Now first (older) call resolves with 7.6 km
    resolveFirst!({
      ...mockRouteEta,
      durationMinutes: 28,
      roadDistanceKm: 7.6,
    });

    // Wait a tick and verify 3.5 km is preserved, not overwritten by older 7.6 km response
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByText('3.5 km')).toBeInTheDocument();
    expect(screen.queryByText('7.6 km')).not.toBeInTheDocument();
  });

  it('10. renders zoom and full-screen controls on delivery tracking map', async () => {
    renderPage();
    await waitFor(() => expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument());

    expect(screen.getByRole('button', { name: 'Zoom in' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Zoom out' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enter full screen' })).toBeInTheDocument();
  });

  it('11. toggles full-screen mode on tracking map and displays full-screen HUD', async () => {
    renderPage();
    await waitFor(() => expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument());

    const toggleBtn = screen.getByRole('button', { name: 'Enter full screen' });
    fireEvent.click(toggleBtn);

    const mapWrapper = screen.getByTestId('track-map-wrapper');
    expect(mapWrapper.className).toContain('fixed inset-0');

    expect(screen.getByRole('button', { name: 'Exit full screen' })).toBeInTheDocument();
    expect(screen.getByText('CLOTHES Donation')).toBeInTheDocument();
    expect(screen.getByText('Tracking')).toBeInTheDocument();
    expect(screen.queryByText(/ETA:/i)).not.toBeInTheDocument();

    // Exit full screen
    fireEvent.click(screen.getByRole('button', { name: 'Exit full screen' }));
    expect(mapWrapper.className).toContain('h-[520px]');
    expect(screen.getByRole('button', { name: 'Enter full screen' })).toBeInTheDocument();
  });
});
