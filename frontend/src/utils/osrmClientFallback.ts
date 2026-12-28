import { DeliveryDto, Donation, RouteEtaDto, RouteLegDto, RouteStepDto, TwoLegNavigationDto } from '../types';
import { isPostPickupStatus, isTerminalStatus, isValidCoordinate } from './trackingHelpers';

function formatManeuverInstruction(
  type: string,
  modifier: string,
  streetName: string,
  exit: number,
  destinationName: string
): string {
  const road = streetName ? ` onto ${streetName}` : '';
  const onRoad = streetName ? ` on ${streetName}` : '';
  const mod = modifier ? modifier.replace(/-/g, ' ') : '';

  switch ((type || '').toLowerCase()) {
    case 'depart':
      return mod ? `Head ${mod}${onRoad}` : `Start${onRoad}`;
    case 'arrive':
      return `Arrive at ${destinationName || 'destination'}`;
    case 'turn':
      return `${mod ? `Turn ${mod}` : 'Turn'}${road}`;
    case 'new name':
      return `Continue${road}`;
    case 'continue':
      return `${mod ? `Continue ${mod}` : 'Continue'}${onRoad}`;
    case 'merge':
      return `${mod ? `Merge ${mod}` : 'Merge'}${road}`;
    case 'on ramp':
      return `${mod ? `Take the ramp ${mod}` : 'Take the ramp'}${road}`;
    case 'off ramp':
      return `${mod ? `Take the exit ${mod}` : 'Take the exit'}${road}`;
    case 'fork':
      return `${mod ? `Keep ${mod} at the fork` : 'Keep at the fork'}${road}`;
    case 'end of road':
      return `${mod ? `Turn ${mod}` : 'At the end of the road, turn'}${road}`;
    case 'roundabout':
    case 'rotary':
      return exit > 0 ? `At the roundabout, take exit ${exit}${road}` : `Enter the roundabout${road}`;
    case 'roundabout turn':
      return `${mod ? `At the roundabout, turn ${mod}` : 'At the roundabout, turn'}${road}`;
    case 'exit roundabout':
    case 'exit rotary':
      return `Exit the roundabout${road}`;
    default:
      return `${mod ? `Continue ${mod}` : 'Continue'}${onRoad}`;
  }
}

async function fetchOsrmLeg(
  legNumber: 1 | 2,
  label: string,
  legStatus: RouteLegDto['legStatus'],
  originLat: number,
  originLng: number,
  destLat: number,
  destLng: number,
  destinationName: string,
  destinationAddress: string | null | undefined
): Promise<RouteLegDto> {
  const url = `https://router.project-osrm.org/route/v1/driving/${originLng.toFixed(6)},${originLat.toFixed(6)};${destLng.toFixed(6)},${destLat.toFixed(6)}?overview=full&geometries=geojson&steps=true`;

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeout = controller ? setTimeout(() => controller.abort(), 6000) : null;

  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: controller?.signal,
    });
    if (!res.ok) {
      throw new Error(`OSRM returned HTTP ${res.status}`);
    }
    const json = await res.json();
    if (json?.code !== 'Ok' || !Array.isArray(json?.routes) || json.routes.length === 0) {
      throw new Error('OSRM returned no route');
    }

    const route = json.routes[0];
    const distanceMeters = Number(route.distance ?? 0);
    const durationSeconds = Math.round(Number(route.duration ?? 0));
    const roadDistanceKm = Math.round((distanceMeters / 1000) * 10) / 10;
    const durationMinutes = Math.max(1, Math.round(durationSeconds / 60));

    const routeCoordinates: [number, number][] = Array.isArray(route?.geometry?.coordinates)
      ? route.geometry.coordinates
          .filter((pt: any) => Array.isArray(pt) && pt.length >= 2)
          .map((pt: [number, number]) => [pt[1], pt[0]])
      : [];

    const rawSteps: any[] = Array.isArray(route?.legs?.[0]?.steps) ? route.legs[0].steps : [];
    const steps: RouteStepDto[] = rawSteps.map((step: any, idx: number) => {
      const m = step?.maneuver || {};
      const loc = Array.isArray(m.location) && m.location.length >= 2 ? m.location : null;
      const streetName = typeof step?.name === 'string' ? step.name.trim() : '';
      const exitNum = typeof m.exit === 'number' ? m.exit : -1;
      return {
        stepNumber: idx + 1,
        leg: legNumber,
        instruction: formatManeuverInstruction(
          m.type || 'continue',
          m.modifier || '',
          streetName,
          exitNum,
          destinationName
        ),
        maneuverType: m.type || 'continue',
        maneuverModifier: m.modifier || null,
        streetName: streetName || null,
        distanceMeters: Math.round(Number(step?.distance ?? 0) * 10) / 10,
        durationSeconds: Math.round(Number(step?.duration ?? 0) * 10) / 10,
        lat: loc ? loc[1] : null,
        lng: loc ? loc[0] : null,
      };
    });

    return {
      legNumber,
      label,
      legStatus,
      originLat,
      originLng,
      destinationLat: destLat,
      destinationLng: destLng,
      destinationName,
      destinationAddress: destinationAddress ?? null,
      roadDistanceKm,
      roadDistanceMeters: distanceMeters,
      durationMinutes,
      durationSeconds,
      provider: 'OSRM',
      routingStatus: 'SUCCESS',
      statusMessage: 'Route calculated via OpenStreetMap road routing.',
      routeCoordinates,
      steps,
    };
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export interface OsrmFallbackInput {
  donation: Donation | null;
  delivery: DeliveryDto | null;
  currentLoc: { lat: number; lng: number } | null;
  routeEta: RouteEtaDto | null;
}

/**
 * Direct client-side OpenStreetMap/OSRM fallback strictly for the Delivery Partner
 * two-leg turn-by-turn panel when the backend `/navigation` endpoint is unavailable
 * (e.g. older backend deployment or transient error) or returned empty steps.
 * Uses only real delivery/donation/GPS coordinates — never hardcoded routes.
 */
export async function fetchOsrmTwoLegFallback({
  donation,
  delivery,
  currentLoc,
  routeEta,
}: OsrmFallbackInput): Promise<TwoLegNavigationDto | null> {
  if (!donation || !delivery) return null;
  if (typeof fetch !== 'function') return null;

  const isCompleted = isTerminalStatus(donation.status, delivery.status);
  if (isCompleted) return null;

  const isPostPickup = isPostPickupStatus(donation.status, delivery.status);

  const driverLat =
    currentLoc?.lat ??
    (isValidCoordinate(delivery.lastLat, delivery.lastLng) ? delivery.lastLat : null) ??
    (isValidCoordinate(routeEta?.originLat, routeEta?.originLng) ? routeEta!.originLat : null);
  const driverLng =
    currentLoc?.lng ??
    (isValidCoordinate(delivery.lastLat, delivery.lastLng) ? delivery.lastLng : null) ??
    (isValidCoordinate(routeEta?.originLat, routeEta?.originLng) ? routeEta!.originLng : null);

  const hasDriverGps = isValidCoordinate(driverLat, driverLng);
  const hasPickup = isValidCoordinate(donation.pickupLat, donation.pickupLng);
  const hasNgo = isValidCoordinate(donation.ngo?.latitude, donation.ngo?.longitude);

  const ngoName = donation.ngo?.name || 'Verified NGO';
  const ngoAddress = donation.ngo?.address || null;
  const pickupAddress = donation.pickupAddress || null;

  let leg1: RouteLegDto;
  let leg2: RouteLegDto;

  if (!isPostPickup) {
    if (hasDriverGps && hasPickup) {
      leg1 = await fetchOsrmLeg(
        1,
        'LEG 1: TO DONOR PICKUP',
        'ACTIVE',
        driverLat as number,
        driverLng as number,
        donation.pickupLat as number,
        donation.pickupLng as number,
        'Donor Pickup',
        pickupAddress
      );
    } else {
      leg1 = {
        legNumber: 1,
        label: 'LEG 1: TO DONOR PICKUP',
        legStatus: hasDriverGps ? 'UNAVAILABLE' : 'WAITING_GPS',
        originLat: driverLat,
        originLng: driverLng,
        destinationLat: donation.pickupLat ?? null,
        destinationLng: donation.pickupLng ?? null,
        destinationName: 'Donor Pickup',
        destinationAddress: pickupAddress,
        provider: 'NONE',
        routingStatus: hasDriverGps ? 'MISSING_COORDINATES' : 'DRIVER_OFFLINE',
        statusMessage: hasDriverGps ? 'Pickup coordinates unavailable.' : 'Waiting for driver GPS location...',
        routeCoordinates: [],
        steps: [],
      };
    }

    if (hasPickup && hasNgo) {
      leg2 = await fetchOsrmLeg(
        2,
        'LEG 2: TO VERIFIED NGO',
        'UPCOMING',
        donation.pickupLat as number,
        donation.pickupLng as number,
        donation.ngo!.latitude as number,
        donation.ngo!.longitude as number,
        ngoName,
        ngoAddress
      );
    } else {
      leg2 = {
        legNumber: 2,
        label: 'LEG 2: TO VERIFIED NGO',
        legStatus: 'UNAVAILABLE',
        originLat: donation.pickupLat ?? null,
        originLng: donation.pickupLng ?? null,
        destinationLat: donation.ngo?.latitude ?? null,
        destinationLng: donation.ngo?.longitude ?? null,
        destinationName: ngoName,
        destinationAddress: ngoAddress,
        provider: 'NONE',
        routingStatus: 'MISSING_COORDINATES',
        statusMessage: 'Pickup or NGO coordinates unavailable for Leg 2 routing.',
        routeCoordinates: [],
        steps: [],
      };
    }
  } else {
    leg1 = {
      legNumber: 1,
      label: 'LEG 1: TO DONOR PICKUP',
      legStatus: 'COMPLETED',
      originLat: donation.pickupLat ?? null,
      originLng: donation.pickupLng ?? null,
      destinationLat: donation.pickupLat ?? null,
      destinationLng: donation.pickupLng ?? null,
      destinationName: 'Donor Pickup',
      destinationAddress: pickupAddress,
      roadDistanceKm: 0,
      roadDistanceMeters: 0,
      durationMinutes: 0,
      durationSeconds: 0,
      provider: 'NONE',
      routingStatus: 'DELIVERY_COMPLETED',
      statusMessage: 'Donor pickup completed',
      routeCoordinates: [],
      steps: [],
    };

    if (hasDriverGps && hasNgo) {
      leg2 = await fetchOsrmLeg(
        2,
        'LEG 2: TO VERIFIED NGO',
        'ACTIVE',
        driverLat as number,
        driverLng as number,
        donation.ngo!.latitude as number,
        donation.ngo!.longitude as number,
        ngoName,
        ngoAddress
      );
    } else {
      leg2 = {
        legNumber: 2,
        label: 'LEG 2: TO VERIFIED NGO',
        legStatus: hasDriverGps ? 'UNAVAILABLE' : 'WAITING_GPS',
        originLat: driverLat,
        originLng: driverLng,
        destinationLat: donation.ngo?.latitude ?? null,
        destinationLng: donation.ngo?.longitude ?? null,
        destinationName: ngoName,
        destinationAddress: ngoAddress,
        provider: 'NONE',
        routingStatus: hasDriverGps ? 'MISSING_COORDINATES' : 'DRIVER_OFFLINE',
        statusMessage: hasDriverGps ? 'NGO coordinates unavailable.' : 'Waiting for driver GPS location...',
        routeCoordinates: [],
        steps: [],
      };
    }
  }

  const combinedSteps: RouteStepDto[] = [];
  let seq = 1;
  if (!isPostPickup && leg1.steps?.length) {
    for (const s of leg1.steps) combinedSteps.push({ ...s, stepNumber: seq++ });
  }
  if (leg2.steps?.length) {
    for (const s of leg2.steps) combinedSteps.push({ ...s, stepNumber: seq++ });
  }

  const totalDistanceKm =
    leg1.roadDistanceKm != null || leg2.roadDistanceKm != null
      ? Math.round(((leg1.roadDistanceKm ?? 0) + (leg2.roadDistanceKm ?? 0)) * 10) / 10
      : null;
  const totalDurationMinutes =
    leg1.durationMinutes != null || leg2.durationMinutes != null
      ? (leg1.durationMinutes ?? 0) + (leg2.durationMinutes ?? 0)
      : null;

  return {
    deliveryId: delivery.id,
    donationId: donation.id,
    deliveryStatus: delivery.status,
    donationStatus: donation.status,
    activeLeg: isPostPickup ? 2 : 1,
    leg1Completed: isPostPickup,
    driverLat: driverLat ?? null,
    driverLng: driverLng ?? null,
    driverLastLocationAt: delivery.lastLocationAt ?? null,
    staleGps: false,
    pickupAddress,
    pickupLat: donation.pickupLat ?? null,
    pickupLng: donation.pickupLng ?? null,
    ngoName,
    ngoAddress,
    ngoLat: donation.ngo?.latitude ?? null,
    ngoLng: donation.ngo?.longitude ?? null,
    totalDistanceKm,
    totalDurationMinutes,
    remainingDistanceKm: isPostPickup ? leg2.roadDistanceKm ?? null : totalDistanceKm,
    remainingDurationMinutes: isPostPickup ? leg2.durationMinutes ?? null : totalDurationMinutes,
    calculatedAt: new Date().toISOString(),
    trafficAware: false,
    provider: leg1.provider === 'OSRM' || leg2.provider === 'OSRM' ? 'OSRM' : 'NONE',
    leg1,
    leg2,
    steps: combinedSteps,
  };
}
