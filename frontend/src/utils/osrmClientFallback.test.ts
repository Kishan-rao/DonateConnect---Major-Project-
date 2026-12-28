import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchOsrmTwoLegFallback } from './osrmClientFallback';

describe('fetchOsrmTwoLegFallback', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('fetches and parses real OSRM steps for both legs before pickup', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('77.600000,12.920000;77.610000,12.930000')) {
        return {
          ok: true,
          json: async () => ({
            code: 'Ok',
            routes: [
              {
                distance: 1500,
                duration: 240,
                geometry: { coordinates: [[77.6, 12.92], [77.61, 12.93]] },
                legs: [
                  {
                    steps: [
                      {
                        distance: 350,
                        duration: 45,
                        name: '100 Feet Road',
                        maneuver: { type: 'depart', modifier: 'north', location: [77.6, 12.92] },
                      },
                      {
                        distance: 0,
                        duration: 0,
                        name: '',
                        maneuver: { type: 'arrive', location: [77.61, 12.93] },
                      },
                    ],
                  },
                ],
              },
            ],
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          code: 'Ok',
          routes: [
            {
              distance: 4200,
              duration: 600,
              geometry: { coordinates: [[77.61, 12.93], [77.64, 12.97]] },
              legs: [
                {
                  steps: [
                    {
                      distance: 1200,
                      duration: 180,
                      name: 'CMH Road',
                      maneuver: { type: 'turn', modifier: 'right', location: [77.61, 12.93] },
                    },
                  ],
                },
              ],
            },
          ],
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchOsrmTwoLegFallback({
      donation: {
        id: 'don-1',
        status: 'ACCEPTED',
        pickupLat: 12.93,
        pickupLng: 77.61,
        pickupAddress: 'Donor St',
        ngo: { name: 'Indiranagar NGO', address: 'NGO Rd', latitude: 12.97, longitude: 77.64 },
      } as any,
      delivery: {
        id: 'del-1',
        status: 'EN_ROUTE_TO_PICKUP',
        lastLat: 12.92,
        lastLng: 77.6,
      } as any,
      currentLoc: { lat: 12.92, lng: 77.6 },
      routeEta: null,
    });

    expect(result).not.toBeNull();
    expect(result!.activeLeg).toBe(1);
    expect(result!.leg1.roadDistanceKm).toBe(1.5);
    expect(result!.leg2.roadDistanceKm).toBe(4.2);
    expect(result!.totalDistanceKm).toBe(5.7);
    expect(result!.steps).toHaveLength(3);
    expect(result!.steps[0].instruction).toBe('Head north on 100 Feet Road');
    expect(result!.steps[0].leg).toBe(1);
    expect(result!.steps[2].instruction).toBe('Turn right onto CMH Road');
    expect(result!.steps[2].leg).toBe(2);
  });

  it('marks Leg 1 completed and fetches Leg 2 from live GPS after pickup', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        code: 'Ok',
        routes: [
          {
            distance: 3100,
            duration: 480,
            geometry: { coordinates: [[77.62, 12.95], [77.64, 12.97]] },
            legs: [
              {
                steps: [
                  {
                    distance: 800,
                    duration: 120,
                    name: 'Indiranagar 12th Main',
                    maneuver: { type: 'turn', modifier: 'left', location: [77.62, 12.95] },
                  },
                ],
              },
            ],
          },
        ],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchOsrmTwoLegFallback({
      donation: {
        id: 'don-2',
        status: 'PICKED_UP',
        pickupLat: 12.93,
        pickupLng: 77.61,
        ngo: { name: 'Indiranagar NGO', address: 'NGO Rd', latitude: 12.97, longitude: 77.64 },
      } as any,
      delivery: {
        id: 'del-2',
        status: 'EN_ROUTE_TO_NGO',
        lastLat: 12.95,
        lastLng: 77.62,
      } as any,
      currentLoc: { lat: 12.95, lng: 77.62 },
      routeEta: null,
    });

    expect(result).not.toBeNull();
    expect(result!.activeLeg).toBe(2);
    expect(result!.leg1Completed).toBe(true);
    expect(result!.leg1.legStatus).toBe('COMPLETED');
    expect(result!.leg2.roadDistanceKm).toBe(3.1);
    expect(result!.steps).toHaveLength(1);
    expect(result!.steps[0].leg).toBe(2);
  });
});
