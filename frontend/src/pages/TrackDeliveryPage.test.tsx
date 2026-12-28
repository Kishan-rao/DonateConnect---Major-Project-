import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TrackDeliveryPage } from './TrackDeliveryPage';
import * as donationApi from '../api/donationApi';
import * as AuthContextModule from '../context/AuthContext';
import * as cameraService from '../utils/cameraService';
import { ToastProvider } from '../context/ToastContext';
import { DeliveryTrackingProvider } from '../context/DeliveryTrackingContext';
import { RouteEtaDto, TwoLegNavigationDto } from '../types';
import '@testing-library/jest-dom/vitest';

vi.mock('../api/donationApi', () => ({
  getDonationById: vi.fn(),
  getDeliveryByDonationId: vi.fn(),
  getLiveLocation: vi.fn(),
  completeDelivery: vi.fn(),
  getDeliveryProofPhoto: vi.fn(),
  getDeliveryRouteEta: vi.fn(),
  getTwoLegNavigation: vi.fn(),
  updateDeliveryStatus: vi.fn(),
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
  useMap: () => ({ panTo: vi.fn(), setView: vi.fn(), fitBounds: vi.fn(), invalidateSize: vi.fn() }),
}));

describe('TrackDeliveryPage - Role-Based Live Tracking & 2-Leg Navigation', () => {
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

  const mockTwoLegPrePickup: TwoLegNavigationDto = {
    deliveryId: 'delivery-1',
    donationId: 'test-id',
    deliveryStatus: 'EN_ROUTE_TO_PICKUP',
    donationStatus: 'ACCEPTED',
    activeLeg: 1,
    leg1Completed: false,
    driverLat: 28.05,
    driverLng: 77.05,
    driverLastLocationAt: new Date().toISOString(),
    staleGps: false,
    pickupAddress: '100 Main St, New Delhi',
    pickupLat: 28.1,
    pickupLng: 77.1,
    ngoName: 'Test NGO',
    ngoAddress: 'Test Address',
    ngoLat: 28.2,
    ngoLng: 77.2,
    totalDistanceKm: 9.8,
    totalDurationMinutes: 25,
    remainingDistanceKm: 9.8,
    remainingDurationMinutes: 25,
    calculatedAt: new Date().toISOString(),
    trafficAware: false,
    provider: 'OSRM',
    leg1: {
      legNumber: 1,
      label: 'LEG 1: TO DONOR PICKUP',
      legStatus: 'ACTIVE',
      originLat: 28.05,
      originLng: 77.05,
      destinationLat: 28.1,
      destinationLng: 77.1,
      destinationName: 'Donor Pickup',
      destinationAddress: '100 Main St, New Delhi',
      roadDistanceKm: 2.2,
      durationMinutes: 7,
      provider: 'OSRM',
      routingStatus: 'SUCCESS',
      routeCoordinates: [[28.05, 77.05], [28.1, 77.1]],
    },
    leg2: {
      legNumber: 2,
      label: 'LEG 2: TO VERIFIED NGO',
      legStatus: 'UPCOMING',
      originLat: 28.1,
      originLng: 77.1,
      destinationLat: 28.2,
      destinationLng: 77.2,
      destinationName: 'Test NGO',
      destinationAddress: 'Test Address',
      roadDistanceKm: 7.6,
      durationMinutes: 18,
      provider: 'OSRM',
      routingStatus: 'SUCCESS',
      routeCoordinates: [[28.1, 77.1], [28.2, 77.2]],
    },
    steps: [
      {
        stepNumber: 1,
        leg: 1,
        instruction: 'Head north on Ring Road',
        maneuverType: 'depart',
        maneuverModifier: 'north',
        streetName: 'Ring Road',
        distanceMeters: 600,
        durationSeconds: 70,
        lat: 28.05,
        lng: 77.05,
      },
      {
        stepNumber: 2,
        leg: 2,
        instruction: 'Turn right onto Charity Lane',
        maneuverType: 'turn',
        maneuverModifier: 'right',
        streetName: 'Charity Lane',
        distanceMeters: 1400,
        durationSeconds: 180,
        lat: 28.1,
        lng: 77.1,
      },
    ],
  };

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 9, 5, 12, 0, 0));
    vi.clearAllMocks();

    vi.mocked(donationApi.getDonationById).mockResolvedValue(mockDonation as any);
    vi.mocked(donationApi.getDeliveryByDonationId).mockResolvedValue(mockDelivery as any);
    vi.mocked(donationApi.getLiveLocation).mockResolvedValue({
      lat: 28.15,
      lng: 77.15,
      timestamp: new Date().toISOString(),
    });
    vi.mocked(donationApi.getDeliveryProofPhoto).mockResolvedValue('data:image/jpeg;base64,cHJvb2Y=');
    vi.mocked(donationApi.getDeliveryRouteEta).mockResolvedValue(mockRouteEta);
    vi.mocked(donationApi.getTwoLegNavigation).mockResolvedValue(mockTwoLegPrePickup);

    vi.mocked(AuthContextModule.useAuth).mockReturnValue({
      token: 'test-token',
      user: { role: 'VOLUNTEER' },
    } as any);

    mockStompClient.connected = false;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const renderPage = () =>
    render(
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

  it('1. renders Delivery Partner 2-leg layout with header, both leg cards, buttons, and expandable turn-by-turn panel', async () => {
    vi.mocked(donationApi.getDonationById).mockResolvedValue({ ...mockDonation, status: 'ACCEPTED' } as any);
    vi.mocked(donationApi.getDeliveryByDonationId).mockResolvedValue({
      ...mockDelivery,
      status: 'EN_ROUTE_TO_PICKUP',
      lastLat: 28.05,
      lastLng: 77.05,
    } as any);

    renderPage();

    await waitFor(() => expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument());

    expect(screen.getByText('Live 2-Leg Delivery Route & GPS Tracker')).toBeInTheDocument();
    expect(screen.getByTestId('simulate-driving-btn')).toBeInTheDocument();
    expect(screen.getByTestId('open-google-maps-btn')).toBeInTheDocument();

    expect(screen.getByTestId('leg-1-card')).toHaveTextContent('LEG 1: TO DONOR PICKUP');
    expect(screen.getByTestId('leg-1-card')).toHaveTextContent('2.2 km');
    expect(screen.getByTestId('leg-1-card')).toHaveTextContent('7 min');

    expect(screen.getByTestId('leg-2-card')).toHaveTextContent('LEG 2: TO VERIFIED NGO');
    expect(screen.getByTestId('leg-2-card')).toHaveTextContent('Test NGO');
    expect(screen.getByTestId('leg-2-card')).toHaveTextContent('7.6 km');
    expect(screen.getByTestId('leg-2-card')).toHaveTextContent('18 min');

    // Collapsed turn-by-turn panel
    expect(screen.getByText('Turn-by-Turn 2-Leg Maneuver Guidance')).toBeInTheDocument();
    expect(screen.getByTestId('turn-by-turn-step-count')).toHaveTextContent('2 steps');
    expect(screen.queryByTestId('turn-by-turn-steps-list')).not.toBeInTheDocument();

    // Expand turn-by-turn panel and test leg filter tabs
    fireEvent.click(screen.getByTestId('toggle-directions-btn'));
    expect(screen.getByTestId('turn-by-turn-steps-list')).toBeInTheDocument();
    expect(screen.getByTestId('turn-by-turn-steps-list')).toHaveTextContent('Head north on Ring Road');
    expect(screen.getByTestId('turn-by-turn-steps-list')).toHaveTextContent('600 m');
    expect(screen.getByTestId('turn-by-turn-steps-list')).toHaveTextContent('Turn right onto Charity Lane');
    expect(screen.getByTestId('turn-by-turn-steps-list')).toHaveTextContent('1.4 km');

    fireEvent.click(screen.getByRole('tab', { name: /Leg 1: Pickup/i }));
    expect(screen.getByTestId('turn-by-turn-steps-list')).toHaveTextContent('Head north on Ring Road');
    expect(screen.getByTestId('turn-by-turn-steps-list')).not.toHaveTextContent('Turn right onto Charity Lane');

    fireEvent.click(screen.getByRole('tab', { name: /Leg 2: NGO/i }));
    expect(screen.getByTestId('turn-by-turn-steps-list')).toHaveTextContent('Turn right onto Charity Lane');
    expect(screen.getByTestId('turn-by-turn-steps-list')).not.toHaveTextContent('Head north on Ring Road');
  });

  it('1b. falls back to direct OSRM steps when backend navigation endpoint returns 404', async () => {
    vi.mocked(donationApi.getTwoLegNavigation).mockRejectedValue(new Error('Request failed with status code 404'));
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        code: 'Ok',
        routes: [
          {
            distance: 2500,
            duration: 360,
            geometry: { coordinates: [[77.15, 28.15], [77.2, 28.2]] },
            legs: [
              {
                steps: [
                  {
                    distance: 900,
                    duration: 120,
                    name: 'Fallback Road',
                    maneuver: { type: 'turn', modifier: 'left', location: [77.15, 28.15] },
                  },
                ],
              },
            ],
          },
        ],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderPage();
    await waitFor(() => expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument());

    await waitFor(() => {
      expect(screen.getByTestId('turn-by-turn-step-count')).toHaveTextContent('1 step');
    });
    expect(screen.getByText('Turn left onto Fallback Road')).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('2. Open in Google Maps button opens Google Maps Directions with origin -> pickup waypoint -> NGO destination', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => ({} as any));
    vi.mocked(donationApi.getDonationById).mockResolvedValue({ ...mockDonation, status: 'ACCEPTED' } as any);
    vi.mocked(donationApi.getDeliveryByDonationId).mockResolvedValue({
      ...mockDelivery,
      status: 'EN_ROUTE_TO_PICKUP',
      lastLat: 28.05,
      lastLng: 77.05,
    } as any);
    vi.mocked(donationApi.getLiveLocation).mockResolvedValue({ lat: 28.05, lng: 77.05 });

    renderPage();
    await waitFor(() => expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument());

    fireEvent.click(screen.getByTestId('open-google-maps-btn'));

    expect(openSpy).toHaveBeenCalledTimes(1);
    const url = new URL(openSpy.mock.calls[0][0] as string);
    expect(url.searchParams.get('origin')).toBe('28.050000,77.050000');
    expect(url.searchParams.get('waypoints')).toBe('28.100000,77.100000');
    expect(url.searchParams.get('destination')).toBe('28.200000,77.200000');
    expect(url.searchParams.get('travelmode')).toBe('driving');
    openSpy.mockRestore();
  });

  it('3. Confirm Pickup transitions Leg 1 to COMPLETED and Leg 2 to ACTIVE', async () => {
    vi.mocked(donationApi.getDonationById).mockResolvedValue({ ...mockDonation, status: 'ACCEPTED' } as any);
    vi.mocked(donationApi.getDeliveryByDonationId).mockResolvedValue({
      ...mockDelivery,
      status: 'ARRIVED_AT_DONOR',
      lastLat: 28.1,
      lastLng: 77.1,
    } as any);
    vi.mocked(donationApi.updateDeliveryStatus).mockResolvedValue({
      ...mockDelivery,
      status: 'PICKED_UP',
    } as any);

    renderPage();
    await waitFor(() => expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument());

    fireEvent.click(screen.getByTestId('advance-stage-btn'));

    await waitFor(() => {
      expect(donationApi.updateDeliveryStatus).toHaveBeenCalledWith('delivery-1', 'PICKED_UP');
    });
    expect(screen.getByTestId('leg-1-card')).toHaveTextContent('COMPLETED');
    expect(screen.getByTestId('leg-2-card')).toHaveTextContent('ACTIVE');
  });

  it('4. Donor portal renders simplified live tracking with distance & ETA and NO navigation UI', async () => {
    vi.mocked(AuthContextModule.useAuth).mockReturnValue({
      token: 'donor-token',
      user: { role: 'DONOR', id: 'donor-1' },
    } as any);

    renderPage();
    await waitFor(() => expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument());

    expect(donationApi.getTwoLegNavigation).not.toHaveBeenCalled();
    expect(screen.getByText('Live Delivery Tracking')).toBeInTheDocument();
    expect(screen.getByText('7.6 km')).toBeInTheDocument();
    expect(screen.getByText('28 min')).toBeInTheDocument();
    expect(screen.getByText(/Your donation has been picked up and is being transported to Test NGO/i)).toBeInTheDocument();

    // Strictly absent in Donor portal
    expect(screen.queryByTestId('turn-by-turn-panel')).not.toBeInTheDocument();
    expect(screen.queryByTestId('open-google-maps-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('simulate-driving-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('leg-1-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('leg-2-card')).not.toBeInTheDocument();
  });

  it('5. NGO portal shows pre-pickup donor-bound message and NO navigation UI', async () => {
    vi.mocked(AuthContextModule.useAuth).mockReturnValue({
      token: 'ngo-token',
      user: { role: 'NGO', id: 'ngo-1' },
    } as any);
    vi.mocked(donationApi.getDonationById).mockResolvedValue({ ...mockDonation, status: 'ACCEPTED' } as any);
    vi.mocked(donationApi.getDeliveryByDonationId).mockResolvedValue({
      ...mockDelivery,
      status: 'EN_ROUTE_TO_PICKUP',
    } as any);

    renderPage();
    await waitFor(() => expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument());

    expect(donationApi.getTwoLegNavigation).not.toHaveBeenCalled();
    expect(screen.getByText(/travelling towards the donor pickup location/i)).toBeInTheDocument();
    expect(screen.queryByTestId('turn-by-turn-panel')).not.toBeInTheDocument();
    expect(screen.queryByTestId('open-google-maps-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('simulate-driving-btn')).not.toBeInTheDocument();
  });

  it('6. displays stale GPS warning banner when backend flags staleGps=true', async () => {
    vi.mocked(AuthContextModule.useAuth).mockReturnValue({
      token: 'donor-token',
      user: { role: 'DONOR', id: 'donor-1' },
    } as any);
    vi.mocked(donationApi.getDeliveryRouteEta).mockResolvedValue({
      ...mockRouteEta,
      staleGps: true,
    });

    renderPage();
    await waitFor(() => expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument());

    await waitFor(() => {
      expect(screen.getByText(/Warning: Location update is delayed \(Driver offline\)/i)).toBeInTheDocument();
    });
  });

  it('7. Volunteer camera-only Proof of Delivery OTP verification still works end-to-end', async () => {
    renderPage();
    await waitFor(() => expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument());

    expect(document.querySelector('input[type="file"]')).toBeNull();
    const completeBtn = screen.getByRole('button', { name: /Complete Delivery/i });
    expect(completeBtn).toBeDisabled();

    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const otpInputs = screen.getAllByRole('textbox');
    for (let i = 0; i < 6; i++) {
      await user.type(otpInputs[i], '1');
    }

    const file = new File(['dummy'], 'proof.jpg', { type: 'image/jpeg' });
    vi.mocked(cameraService.capturePhotoWithCamera).mockResolvedValueOnce({
      file,
      previewUrl: 'blob:http://localhost/proof-preview',
    });
    await user.click(screen.getByTestId('capture-proof-btn'));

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

  it.each(['DONOR', 'NGO'] as const)('8. allows %s to view stored proof photo after delivery completion', async (role) => {
    vi.mocked(AuthContextModule.useAuth).mockReturnValue({
      token: 'viewer-token',
      user: { role, id: `${role.toLowerCase()}-user` },
    } as any);
    vi.mocked(donationApi.getDonationById).mockResolvedValue({ ...mockDonation, status: 'DELIVERED' } as any);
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

  it('9. supports map zoom and fullscreen controls with HUD', async () => {
    renderPage();
    await waitFor(() => expect(screen.queryByText('Initializing live map tracker...')).not.toBeInTheDocument());

    expect(screen.getByRole('button', { name: 'Zoom in' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Zoom out' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Enter full screen' }));
    expect(screen.getByTestId('track-map-wrapper').className).toContain('fixed inset-0');
    expect(screen.getByRole('button', { name: 'Exit full screen' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Exit full screen' }));
    expect(screen.getByTestId('track-map-wrapper').className).toContain('h-[520px]');
  });
});
