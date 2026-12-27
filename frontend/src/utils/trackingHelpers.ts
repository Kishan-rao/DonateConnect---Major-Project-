import { DeliveryStatus, DonationStatus } from '../types';

export { isValidCoordinate } from './googleMaps';

/**
 * Haversine distance in meters used solely for movement-drift detection
 * (e.g. deciding when to re-request road routing from OSRM).
 * Never used to replace road distance in the UI.
 */
export function getDriftDistanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371e3;
  const dLat = (lat2 - lat1) * (Math.PI / 180);
  const dLon = (lon2 - lon1) * (Math.PI / 180);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * (Math.PI / 180)) *
      Math.cos(lat2 * (Math.PI / 180)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function formatStepDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '—';
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

export function isPostPickupStatus(donationStatus?: DonationStatus | string | null, deliveryStatus?: DeliveryStatus | string | null): boolean {
  return (
    donationStatus === 'PICKED_UP' ||
    deliveryStatus === 'PICKED_UP' ||
    deliveryStatus === 'EN_ROUTE_TO_NGO' ||
    deliveryStatus === 'ARRIVED_AT_NGO'
  );
}

export function isTerminalStatus(donationStatus?: DonationStatus | string | null, deliveryStatus?: DeliveryStatus | string | null): boolean {
  return (
    donationStatus === 'DELIVERED' ||
    donationStatus === 'REJECTED' ||
    deliveryStatus === 'DELIVERED'
  );
}

export function getDeliveryStageLabel(deliveryStatus?: DeliveryStatus | string | null, donationStatus?: DonationStatus | string | null): string {
  if (donationStatus === 'REJECTED') return 'Delivery Cancelled';
  if (donationStatus === 'DELIVERED' || deliveryStatus === 'DELIVERED') return 'Delivered';

  switch (deliveryStatus) {
    case 'ASSIGNED':
      return 'Awaiting Volunteer Assignment';
    case 'ACCEPTED_BY_VOLUNTEER':
      return 'Volunteer Assigned (Pre-Trip)';
    case 'EN_ROUTE_TO_PICKUP':
      return 'En Route to Donor Pickup';
    case 'ARRIVED_AT_DONOR':
      return 'Arrived at Donor Pickup';
    case 'PICKED_UP':
      return 'Picked Up — Ready for NGO Dropoff';
    case 'EN_ROUTE_TO_NGO':
      return 'En Route to Verified NGO';
    case 'ARRIVED_AT_NGO':
      return 'Arrived at Verified NGO';
    default:
      if (donationStatus === 'PICKED_UP') return 'Picked Up — Transporting to NGO';
      return 'Active Delivery';
  }
}

export function findNearestStepIndex<T extends { lat?: number | null; lng?: number | null }>(
  steps: T[],
  driverLat: number | null | undefined,
  driverLng: number | null | undefined
): number {
  if (!steps.length || driverLat == null || driverLng == null) return 0;
  let bestIdx = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (s.lat == null || s.lng == null) continue;
    const d = getDriftDistanceMeters(driverLat, driverLng, s.lat, s.lng);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}
