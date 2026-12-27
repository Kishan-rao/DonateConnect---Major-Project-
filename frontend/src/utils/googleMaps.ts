export interface LatLngPoint {
  lat: number | null | undefined;
  lng: number | null | undefined;
}

export interface GoogleMapsTwoLegParams {
  origin: LatLngPoint;
  pickup: LatLngPoint;
  destination: LatLngPoint;
}

export function isValidCoordinate(lat: number | null | undefined, lng: number | null | undefined): lat is number {
  if (lat === null || lat === undefined || lng === null || lng === undefined) return false;
  if (typeof lat !== 'number' || typeof lng !== 'number') return false;
  if (Number.isNaN(lat) || Number.isNaN(lng) || !Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
  if (Math.abs(lat) < 1e-6 && Math.abs(lng) < 1e-6) return false;
  return true;
}

function formatCoordPair(lat: number, lng: number): string {
  return `${lat.toFixed(6)},${lng.toFixed(6)}`;
}

/**
 * Builds a Google Maps Directions URL for the exact 2-leg delivery route:
 * Origin (Driver GPS) -> Waypoint (Donor Pickup) -> Destination (Verified NGO)
 * Uses driving mode and URL-encoded query parameters.
 * Returns { url } or { error } if any required coordinates are missing/invalid.
 */
export function buildGoogleMapsTwoLegUrl(
  params: GoogleMapsTwoLegParams
): { url: string; error?: undefined } | { url?: undefined; error: string } {
  const { origin, pickup, destination } = params;

  if (!isValidCoordinate(origin.lat, origin.lng)) {
    return {
      error: 'Live GPS location is unavailable. Start GPS tracking or wait for a GPS fix before opening Google Maps.',
    };
  }
  if (!isValidCoordinate(pickup.lat, pickup.lng)) {
    return {
      error: 'Donor pickup coordinates are missing for this delivery.',
    };
  }
  if (!isValidCoordinate(destination.lat, destination.lng)) {
    return {
      error: 'Verified NGO destination coordinates are missing for this delivery.',
    };
  }

  const query = new URLSearchParams({
    api: '1',
    origin: formatCoordPair(origin.lat as number, origin.lng as number),
    waypoints: formatCoordPair(pickup.lat as number, pickup.lng as number),
    destination: formatCoordPair(destination.lat as number, destination.lng as number),
    travelmode: 'driving',
  });

  return {
    url: `https://www.google.com/maps/dir/?${query.toString()}`,
  };
}

/**
 * Opens Google Maps Directions in the installed app (on Android/mobile where supported)
 * or a new browser tab on desktop.
 */
export function openGoogleMapsTwoLegRoute(
  params: GoogleMapsTwoLegParams
): { opened: true; url: string } | { opened: false; error: string } {
  const result = buildGoogleMapsTwoLegUrl(params);
  if (!result.url) {
    return { opened: false, error: result.error ?? 'Unable to open Google Maps route.' };
  }

  const openedWindow = window.open(result.url, '_blank', 'noopener,noreferrer');
  if (!openedWindow) {
    // Fallback for strict popup blockers or WebViews that prefer direct navigation
    window.location.href = result.url;
  }
  return { opened: true, url: result.url };
}
