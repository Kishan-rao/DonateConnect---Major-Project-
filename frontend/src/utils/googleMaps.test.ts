import { describe, it, expect } from 'vitest';
import { buildGoogleMapsTwoLegUrl } from './googleMaps';

describe('buildGoogleMapsTwoLegUrl', () => {
  it('builds a valid Google Maps driving directions URL with origin -> pickup waypoint -> NGO destination', () => {
    const result = buildGoogleMapsTwoLegUrl({
      origin: { lat: 12.9279, lng: 77.6271 },
      pickup: { lat: 12.9352, lng: 77.6245 },
      destination: { lat: 12.9716, lng: 77.5946 },
    });

    expect(result.error).toBeUndefined();
    expect(result.url).toBeDefined();

    const parsed = new URL(result.url!);
    expect(parsed.origin).toBe('https://www.google.com');
    expect(parsed.pathname).toBe('/maps/dir/');
    expect(parsed.searchParams.get('api')).toBe('1');
    expect(parsed.searchParams.get('origin')).toBe('12.927900,77.627100');
    expect(parsed.searchParams.get('waypoints')).toBe('12.935200,77.624500');
    expect(parsed.searchParams.get('destination')).toBe('12.971600,77.594600');
    expect(parsed.searchParams.get('travelmode')).toBe('driving');
  });

  it('rejects missing or zero origin GPS coordinates without fabricating a route', () => {
    expect(
      buildGoogleMapsTwoLegUrl({
        origin: { lat: null, lng: null },
        pickup: { lat: 12.9352, lng: 77.6245 },
        destination: { lat: 12.9716, lng: 77.5946 },
      }).error
    ).toMatch(/GPS location is unavailable/i);

    expect(
      buildGoogleMapsTwoLegUrl({
        origin: { lat: 0, lng: 0 },
        pickup: { lat: 12.9352, lng: 77.6245 },
        destination: { lat: 12.9716, lng: 77.5946 },
      }).error
    ).toMatch(/GPS location is unavailable/i);
  });

  it('rejects missing pickup or NGO coordinates', () => {
    expect(
      buildGoogleMapsTwoLegUrl({
        origin: { lat: 12.9279, lng: 77.6271 },
        pickup: { lat: undefined, lng: 77.6245 },
        destination: { lat: 12.9716, lng: 77.5946 },
      }).error
    ).toMatch(/pickup coordinates/i);

    expect(
      buildGoogleMapsTwoLegUrl({
        origin: { lat: 12.9279, lng: 77.6271 },
        pickup: { lat: 12.9352, lng: 77.6245 },
        destination: { lat: 12.9716, lng: null },
      }).error
    ).toMatch(/NGO destination coordinates/i);
  });
});
