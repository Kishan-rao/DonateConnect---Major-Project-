import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Navigation,
  ExternalLink,
  Play,
  Square,
  MapPin,
  ShieldCheck,
  CheckCircle2,
  Clock,
  AlertTriangle,
  RefreshCw,
  Camera,
  X,
  Compass,
} from 'lucide-react';
import { DeliveryDto, DeliveryStatus, Donation, RouteEtaDto, TwoLegNavigationDto } from '../../types';
import { LiveLocationTracker } from '../LiveLocationTracker';
import { OtpInput } from '../OtpInput';
import { TrackingMap } from './TrackingMap';
import { TurnByTurnPanel } from './TurnByTurnPanel';
import { openGoogleMapsTwoLegRoute } from '../../utils/googleMaps';
import {
  findNearestStepIndex,
  getDeliveryStageLabel,
  getDriftDistanceMeters,
  isPostPickupStatus,
  isTerminalStatus,
  isValidCoordinate,
} from '../../utils/trackingHelpers';

interface DeliveryPartnerTrackingViewProps {
  donation: Donation | null;
  delivery: DeliveryDto | null;
  currentLoc: { lat: number; lng: number } | null;
  path: [number, number][];
  lastUpdated: Date | null;
  isOffline: boolean;
  routeEta: RouteEtaDto | null;
  etaLoading: boolean;
  navigation: TwoLegNavigationDto | null;
  navLoading: boolean;
  navError?: string | null;
  onRetryNavigation?: () => void;
  onBack: () => void;
  onNavigateToTasks: () => void;
  onShowError: (msg: string) => void;
  onShowSuccess: (msg: string) => void;
  onStageTransition: (nextStatus: DeliveryStatus) => Promise<void>;
  updatingStage: boolean;
  // Proof of delivery props
  otp: string;
  onOtpChange: (val: string) => void;
  proofImage: File | null;
  proofPreviewUrl: string | null;
  capturingProof: boolean;
  submittingProof: boolean;
  proofError: string | null;
  onCaptureProof: () => void;
  onRemoveProof: () => void;
  onCompleteDelivery: () => void;
  isVolunteer: boolean;
}

export const DeliveryPartnerTrackingView: React.FC<DeliveryPartnerTrackingViewProps> = ({
  donation,
  delivery,
  currentLoc,
  path,
  lastUpdated,
  isOffline,
  routeEta,
  etaLoading,
  navigation,
  navLoading,
  navError = null,
  onRetryNavigation,
  onBack,
  onNavigateToTasks,
  onShowError,
  onShowSuccess,
  onStageTransition,
  updatingStage,
  otp,
  onOtpChange,
  proofImage,
  proofPreviewUrl,
  capturingProof,
  submittingProof,
  proofError,
  onCaptureProof,
  onRemoveProof,
  onCompleteDelivery,
  isVolunteer,
}) => {
  const [isMapFullscreen, setIsMapFullscreen] = useState(false);

  // Client-side 2-leg live driving simulation along REAL OSRM route coordinates only
  const [isSimulating, setIsSimulating] = useState(false);
  const [simLoc, setSimLoc] = useState<{ lat: number; lng: number } | null>(null);
  const [simLeg, setSimLeg] = useState<1 | 2>(1);
  const [simStepIndex, setSimStepIndex] = useState(0);
  const simTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopSimulation = () => {
    if (simTimerRef.current) {
      clearInterval(simTimerRef.current);
      simTimerRef.current = null;
    }
    setIsSimulating(false);
    setSimLoc(null);
    setSimStepIndex(0);
  };

  useEffect(() => {
    return () => {
      if (simTimerRef.current) clearInterval(simTimerRef.current);
    };
  }, []);

  const isCompleted = isTerminalStatus(donation?.status, delivery?.status);
  const isPostPickup = isPostPickupStatus(donation?.status, delivery?.status) || Boolean(navigation?.leg1Completed);
  const activeLeg: 1 | 2 = isSimulating ? simLeg : (isPostPickup ? 2 : 1);

  useEffect(() => {
    if ((isPostPickup || isCompleted) && isSimulating) {
      stopSimulation();
    }
  }, [isPostPickup, isCompleted, isSimulating]);

  const pickupPoint: [number, number] | null = isValidCoordinate(donation?.pickupLat, donation?.pickupLng)
    ? [donation!.pickupLat as number, donation!.pickupLng as number]
    : isValidCoordinate(navigation?.pickupLat, navigation?.pickupLng)
    ? [navigation!.pickupLat as number, navigation!.pickupLng as number]
    : null;

  const ngoPoint: [number, number] | null = isValidCoordinate(donation?.ngo?.latitude, donation?.ngo?.longitude)
    ? [donation!.ngo!.latitude as number, donation!.ngo!.longitude as number]
    : isValidCoordinate(navigation?.ngoLat, navigation?.ngoLng)
    ? [navigation!.ngoLat as number, navigation!.ngoLng as number]
    : null;

  const leg1Coords = navigation?.leg1?.routeCoordinates || (!isPostPickup && routeEta?.routeCoordinates ? routeEta.routeCoordinates : []);
  const leg2Coords = navigation?.leg2?.routeCoordinates || (isPostPickup && routeEta?.routeCoordinates ? routeEta.routeCoordinates : []);

  const handleToggleSimulation = () => {
    if (isSimulating) {
      stopSimulation();
      return;
    }

    const waypoints: { lat: number; lng: number; leg: 1 | 2 }[] = [];
    if (!isPostPickup && leg1Coords.length > 0) {
      for (const pt of leg1Coords) {
        waypoints.push({ lat: pt[0], lng: pt[1], leg: 1 });
      }
    }
    if (leg2Coords.length > 0) {
      for (const pt of leg2Coords) {
        waypoints.push({ lat: pt[0], lng: pt[1], leg: 2 });
      }
    }

    if (waypoints.length < 2) {
      onShowError('Actual road route coordinates are not available yet. Start GPS tracking or wait for route calculation.');
      return;
    }

    // Downsample if polyline is very dense so preview completes smoothly (~30–60 ticks)
    const stride = Math.max(1, Math.floor(waypoints.length / 45));
    const sampled = waypoints.filter((_, idx) => idx === 0 || idx === waypoints.length - 1 || idx % stride === 0);

    let cursor = 0;
    setIsSimulating(true);
    setSimLeg(sampled[0].leg);
    setSimLoc({ lat: sampled[0].lat, lng: sampled[0].lng });

    simTimerRef.current = setInterval(() => {
      cursor += 1;
      if (cursor >= sampled.length) {
        stopSimulation();
        onShowSuccess('2-leg route preview simulation finished.');
        return;
      }
      const next = sampled[cursor];
      setSimLeg(next.leg);
      setSimLoc({ lat: next.lat, lng: next.lng });
      if (navigation?.steps?.length) {
        const nearest = findNearestStepIndex(navigation.steps, next.lat, next.lng);
        setSimStepIndex(nearest);
      }
    }, 650);
  };

  const effectiveDriverLoc = isSimulating && simLoc ? simLoc : currentLoc;

  const handleOpenGoogleMaps = () => {
    // Always use the real live GPS origin (never simulated preview coordinates)
    const result = openGoogleMapsTwoLegRoute({
      origin: { lat: currentLoc?.lat, lng: currentLoc?.lng },
      pickup: { lat: pickupPoint?.[0], lng: pickupPoint?.[1] },
      destination: { lat: ngoPoint?.[0], lng: ngoPoint?.[1] },
    });
    if (!result.opened) {
      onShowError(result.error);
    }
  };

  const ngoName = navigation?.ngoName || donation?.ngo?.name || 'Verified NGO';
  const ngoAddress = navigation?.ngoAddress || donation?.ngo?.address || 'Address not provided';
  const pickupAddress = navigation?.pickupAddress || donation?.pickupAddress || 'Pickup address not provided';

  const leg1Status = isCompleted || isPostPickup || (isSimulating && simLeg === 2)
    ? 'COMPLETED'
    : navigation?.leg1?.legStatus || (effectiveDriverLoc ? 'ACTIVE' : 'WAITING_GPS');

  const leg2Status = isCompleted
    ? 'COMPLETED'
    : isPostPickup || (isSimulating && simLeg === 2)
    ? 'ACTIVE'
    : navigation?.leg2?.legStatus || 'UPCOMING';

  // Compute displayed metrics per leg (fallback to routeEta active leg if navigation still loading)
  const leg1DistanceKm =
    leg1Status === 'COMPLETED'
      ? 0
      : navigation?.leg1?.roadDistanceKm ?? (!isPostPickup ? routeEta?.roadDistanceKm : null);
  const leg1DurationMin =
    leg1Status === 'COMPLETED'
      ? 0
      : navigation?.leg1?.durationMinutes ?? (!isPostPickup ? routeEta?.durationMinutes : null);

  const leg2DistanceKm =
    isCompleted
      ? 0
      : navigation?.leg2?.roadDistanceKm ?? (isPostPickup ? routeEta?.roadDistanceKm : null);
  const leg2DurationMin =
    isCompleted
      ? 0
      : navigation?.leg2?.durationMinutes ?? (isPostPickup ? routeEta?.durationMinutes : null);

  const navSteps = useMemo(() => {
    if (!navigation?.steps?.length) return [];
    if (isPostPickup) return navigation.steps.filter((s) => s.leg === 2);
    return navigation.steps;
  }, [navigation?.steps, isPostPickup]);

  const activeStepIndex = useMemo(() => {
    if (!navSteps.length) return 0;
    if (isSimulating) return Math.min(simStepIndex, navSteps.length - 1);
    return findNearestStepIndex(navSteps, effectiveDriverLoc?.lat, effectiveDriverLoc?.lng);
  }, [navSteps, isSimulating, simStepIndex, effectiveDriverLoc?.lat, effectiveDriverLoc?.lng]);

  // Estimate remaining distance during simulation along actual polyline
  const simRemainingKm = useMemo(() => {
    if (!isSimulating || !simLoc) return null;
    const activeCoords = simLeg === 1 ? leg1Coords : leg2Coords;
    if (!activeCoords.length) return null;
    let nearestIdx = 0;
    let best = Infinity;
    for (let i = 0; i < activeCoords.length; i++) {
      const d = getDriftDistanceMeters(simLoc.lat, simLoc.lng, activeCoords[i][0], activeCoords[i][1]);
      if (d < best) {
        best = d;
        nearestIdx = i;
      }
    }
    let meters = 0;
    for (let i = nearestIdx; i < activeCoords.length - 1; i++) {
      meters += getDriftDistanceMeters(
        activeCoords[i][0],
        activeCoords[i][1],
        activeCoords[i + 1][0],
        activeCoords[i + 1][1]
      );
    }
    return Math.round((meters / 1000) * 10) / 10;
  }, [isSimulating, simLoc, simLeg, leg1Coords, leg2Coords]);

  const showProofForm = isVolunteer && isPostPickup && !isCompleted;

  const getNextStageAction = (): { label: string; status: DeliveryStatus; className: string } | null => {
    if (!isVolunteer || !delivery || isCompleted) return null;
    switch (delivery.status) {
      case 'ACCEPTED_BY_VOLUNTEER':
        return {
          label: 'Start Heading to Donor',
          status: 'EN_ROUTE_TO_PICKUP',
          className: 'bg-indigo-600 hover:bg-indigo-700 text-white',
        };
      case 'EN_ROUTE_TO_PICKUP':
        return {
          label: 'Arrived at Donor Pickup',
          status: 'ARRIVED_AT_DONOR',
          className: 'bg-amber-600 hover:bg-amber-700 text-white',
        };
      case 'ARRIVED_AT_DONOR':
        return {
          label: 'Confirm Pickup (Start Leg 2)',
          status: 'PICKED_UP',
          className: 'bg-emerald-600 hover:bg-emerald-700 text-white',
        };
      case 'PICKED_UP':
        return {
          label: 'Start Heading to NGO',
          status: 'EN_ROUTE_TO_NGO',
          className: 'bg-emerald-600 hover:bg-emerald-700 text-white',
        };
      case 'EN_ROUTE_TO_NGO':
        return {
          label: 'Arrived at Verified NGO',
          status: 'ARRIVED_AT_NGO',
          className: 'bg-teal-600 hover:bg-teal-700 text-white',
        };
      default:
        return null;
    }
  };

  const nextStageAction = getNextStageAction();
  const displayActiveDistKm = activeLeg === 1 ? (simRemainingKm ?? leg1DistanceKm) : (simRemainingKm ?? leg2DistanceKm);
  const displayActiveEtaMin = activeLeg === 1 ? leg1DurationMin : leg2DurationMin;

  return (
    <div className="py-6 space-y-5 max-w-6xl mx-auto px-3 sm:px-4">
      {/* A. Page Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-start sm:items-center gap-3.5 min-w-0">
          <button
            type="button"
            onClick={onBack}
            aria-label="Go back"
            className="p-2.5 bg-white border border-[#E5E7EB] rounded-2xl hover:bg-[#F4F2FA] transition-colors shadow-sm shrink-0"
          >
            <ArrowLeft className="w-5 h-5 text-[#111827]" />
          </button>
          <div className="min-w-0">
            <h1 className="text-xl sm:text-2xl font-extrabold text-[#111827] flex items-center gap-2 tracking-tight">
              <Navigation className="w-6 h-6 text-[#7567E8] shrink-0" />
              <span>Live 2-Leg Delivery Route &amp; GPS Tracker</span>
            </h1>
            <p className="text-xs sm:text-sm text-[#4B5563] mt-0.5 truncate">
              Volunteer <span className="text-[#7567E8] font-semibold">→</span> Donor Pickup{' '}
              <span className="text-emerald-600 font-semibold">→</span>{' '}
              <span className="font-semibold text-[#111827]">{ngoName}</span>
            </p>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0">
          <button
            type="button"
            data-testid="simulate-driving-btn"
            onClick={handleToggleSimulation}
            disabled={isCompleted}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-2 shadow-sm border active:scale-95 disabled:opacity-50 ${
              isSimulating
                ? 'bg-rose-600 hover:bg-rose-700 text-white border-rose-600'
                : 'bg-white hover:bg-[#F4F2FA] text-[#111827] border-[#E5E7EB]'
            }`}
          >
            {isSimulating ? <Square className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 text-[#7567E8] fill-current" />}
            <span>{isSimulating ? 'Stop Simulation' : 'Simulate Live Driving (2-Leg Journey)'}</span>
          </button>

          <button
            type="button"
            data-testid="open-google-maps-btn"
            onClick={handleOpenGoogleMaps}
            className="px-4 py-2.5 rounded-xl bg-[#7567E8] hover:bg-[#6050e0] text-white text-xs font-bold transition-all flex items-center justify-center gap-2 shadow-sm active:scale-95"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>Open in Google Maps</span>
          </button>
        </div>
      </div>

      {isSimulating && (
        <div className="bg-indigo-50 border border-indigo-200 text-indigo-800 px-4 py-2.5 rounded-2xl text-xs flex items-center justify-between gap-2">
          <span className="font-semibold">
            Preview Simulation Active — Animating along real OpenStreetMap route coordinates (Leg {simLeg}). Real backend GPS is unchanged.
          </span>
          <button onClick={stopSimulation} className="underline font-bold shrink-0">
            Stop
          </button>
        </div>
      )}

      {/* B. Two Horizontally Arranged Route Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Card 1 - LEG 1: TO DONOR PICKUP */}
        <div
          data-testid="leg-1-card"
          className={`bg-white rounded-2xl p-4 sm:p-5 border shadow-sm transition-all ${
            leg1Status === 'COMPLETED'
              ? 'border-emerald-200 bg-emerald-50/30'
              : activeLeg === 1
              ? 'border-indigo-300 ring-2 ring-indigo-100'
              : 'border-[#E5E7EB]'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center font-extrabold text-sm shrink-0 ${
                  leg1Status === 'COMPLETED'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-indigo-600 text-white'
                }`}
              >
                {leg1Status === 'COMPLETED' ? <CheckCircle2 className="w-5 h-5" /> : '1'}
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-600">
                  LEG 1: TO DONOR PICKUP
                </p>
                <p className="text-sm font-bold text-[#111827] flex items-center gap-1 mt-0.5 truncate">
                  <MapPin className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                  <span className="truncate">{pickupAddress}</span>
                </p>
              </div>
            </div>

            <span
              className={`text-[10px] font-extrabold uppercase tracking-wider px-2.5 py-1 rounded-full border shrink-0 ${
                leg1Status === 'COMPLETED'
                  ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                  : leg1Status === 'ACTIVE'
                  ? 'bg-indigo-100 text-indigo-800 border-indigo-200'
                  : 'bg-amber-50 text-amber-700 border-amber-200'
              }`}
            >
              {leg1Status === 'WAITING_GPS' ? 'Waiting GPS' : leg1Status}
            </span>
          </div>

          <div className="mt-4 pt-3 border-t border-[#F3F4F6] flex flex-wrap items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold bg-indigo-50 text-indigo-800 border border-indigo-100 px-3 py-1 rounded-lg">
              <Compass className="w-3.5 h-3.5" />
              {leg1Status === 'COMPLETED'
                ? '0 km'
                : simLeg === 1 && isSimulating && simRemainingKm !== null
                ? `${simRemainingKm} km`
                : leg1DistanceKm != null
                ? `${leg1DistanceKm} km`
                : navLoading || etaLoading
                ? 'Calculating...'
                : '—'}
            </span>
            <span className="inline-flex items-center gap-1.5 text-xs font-bold bg-slate-50 text-[#111827] border border-[#E5E7EB] px-3 py-1 rounded-lg">
              <Clock className="w-3.5 h-3.5 text-indigo-600" />
              {leg1Status === 'COMPLETED'
                ? 'Completed'
                : leg1DurationMin != null
                ? `${leg1DurationMin} min`
                : navigation?.leg1?.routingStatus === 'FALLBACK_ESTIMATE'
                ? 'ETA unavailable'
                : navLoading || etaLoading
                ? 'Calculating...'
                : '—'}
            </span>
          </div>
        </div>

        {/* Card 2 - LEG 2: TO VERIFIED NGO */}
        <div
          data-testid="leg-2-card"
          className={`bg-white rounded-2xl p-4 sm:p-5 border shadow-sm transition-all ${
            leg2Status === 'COMPLETED'
              ? 'border-emerald-200 bg-emerald-50/30'
              : activeLeg === 2
              ? 'border-emerald-400 ring-2 ring-emerald-100'
              : 'border-[#E5E7EB]'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center font-extrabold text-sm shrink-0 ${
                  leg2Status === 'COMPLETED'
                    ? 'bg-emerald-600 text-white'
                    : activeLeg === 2
                    ? 'bg-emerald-600 text-white'
                    : 'bg-emerald-100 text-emerald-800'
                }`}
              >
                {leg2Status === 'COMPLETED' ? <CheckCircle2 className="w-5 h-5" /> : '2'}
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-700">
                  LEG 2: TO VERIFIED NGO
                </p>
                <p className="text-sm font-bold text-[#111827] flex items-center gap-1 mt-0.5 truncate">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span className="truncate">{ngoName}</span>
                </p>
                <p className="text-[11px] text-[#6B7280] truncate">{ngoAddress}</p>
              </div>
            </div>

            <span
              className={`text-[10px] font-extrabold uppercase tracking-wider px-2.5 py-1 rounded-full border shrink-0 ${
                leg2Status === 'COMPLETED'
                  ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                  : leg2Status === 'ACTIVE'
                  ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                  : 'bg-slate-100 text-slate-600 border-slate-200'
              }`}
            >
              {leg2Status === 'WAITING_GPS' ? 'Waiting GPS' : leg2Status}
            </span>
          </div>

          <div className="mt-4 pt-3 border-t border-[#F3F4F6] flex flex-wrap items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold bg-emerald-50 text-emerald-800 border border-emerald-100 px-3 py-1 rounded-lg">
              <Compass className="w-3.5 h-3.5" />
              {leg2Status === 'COMPLETED'
                ? '0 km'
                : simLeg === 2 && isSimulating && simRemainingKm !== null
                ? `${simRemainingKm} km`
                : leg2DistanceKm != null
                ? `${leg2DistanceKm} km`
                : navLoading || etaLoading
                ? 'Calculating...'
                : '—'}
            </span>
            <span className="inline-flex items-center gap-1.5 text-xs font-bold bg-slate-50 text-[#111827] border border-[#E5E7EB] px-3 py-1 rounded-lg">
              <Clock className="w-3.5 h-3.5 text-emerald-600" />
              {leg2Status === 'COMPLETED'
                ? 'Delivered'
                : leg2DurationMin != null
                ? `${leg2DurationMin} min`
                : navigation?.leg2?.routingStatus === 'FALLBACK_ESTIMATE'
                ? 'ETA unavailable'
                : navLoading || etaLoading
                ? 'Calculating...'
                : '—'}
            </span>
          </div>
        </div>
      </div>

      {/* Stale GPS Warning Banner */}
      {(navigation?.staleGps || routeEta?.staleGps || isOffline) && !isCompleted && !isSimulating && (
        <div className="bg-amber-50 border border-amber-200 text-amber-800 px-4 py-3 rounded-2xl text-xs flex items-center gap-2.5 shadow-sm">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <span className="font-medium">
            Warning: Location update is delayed (Driver offline). Displayed position and ETA may not reflect real-time conditions.
          </span>
        </div>
      )}

      {/* Route Provider Status Notice */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 bg-white border border-[#E5E7EB] px-4 py-2.5 rounded-2xl text-xs text-[#4B5563]">
        <div className="flex flex-wrap items-center gap-2">
          <Navigation className="w-4 h-4 text-[#7567E8] shrink-0" />
          <span className="font-semibold text-[#111827]">
            {getDeliveryStageLabel(delivery?.status, donation?.status)}
          </span>
          <span className="text-[#6B7280]">
            &bull;{' '}
            {navigation?.provider === 'OSRM' || routeEta?.provider === 'OSRM'
              ? 'OpenStreetMap road routing active (live traffic unavailable)'
              : navigation?.provider === 'ESTIMATED_FALLBACK' || routeEta?.provider === 'ESTIMATED_FALLBACK'
              ? 'Road routing unavailable — showing approximate distance'
              : 'Waiting for GPS fix & road routing'}
          </span>
        </div>
        {(navigation?.calculatedAt || routeEta?.calculatedAt) && (
          <span className="text-[11px] text-[#6B7280] font-mono shrink-0">
            Updated: {new Date((navigation?.calculatedAt || routeEta?.calculatedAt)!).toLocaleTimeString()}
          </span>
        )}
      </div>

      {/* C. Large Live Map - Two-Leg Journey */}
      <div className="bg-white rounded-3xl border border-[#E5E7EB] shadow-xl overflow-hidden flex flex-col">
        <div className="bg-white border-b border-[#E5E7EB] px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span
              className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                isCompleted
                  ? 'bg-emerald-600'
                  : isOffline && !isSimulating
                  ? 'bg-amber-500'
                  : effectiveDriverLoc
                  ? 'bg-emerald-500 animate-pulse'
                  : 'bg-slate-400'
              }`}
            />
            <div className="min-w-0">
              <p className="text-xs font-bold text-[#111827]">
                Active Leg {activeLeg} of 2 &bull; {donation?.category || 'Donation'}
              </p>
              <p className="text-[11px] text-[#6B7280] font-mono truncate">
                {isCompleted
                  ? 'Delivery completed and verified.'
                  : isSimulating
                  ? 'Simulating movement along actual road route...'
                  : effectiveDriverLoc && lastUpdated
                  ? `Last GPS Signal: ${lastUpdated.toLocaleTimeString()}`
                  : 'Waiting for driver GPS signal...'}
              </p>
            </div>
          </div>

          {nextStageAction && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="advance-stage-btn"
                onClick={() => onStageTransition(nextStageAction.status)}
                disabled={updatingStage}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all shadow-xs disabled:opacity-60 ${nextStageAction.className}`}
              >
                {updatingStage ? 'Updating...' : nextStageAction.label}
              </button>
              {delivery?.status === 'EN_ROUTE_TO_PICKUP' && (
                <button
                  type="button"
                  data-testid="confirm-pickup-btn"
                  onClick={() => onStageTransition('PICKED_UP')}
                  disabled={updatingStage}
                  className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all shadow-xs disabled:opacity-60"
                >
                  Confirm Pickup
                </button>
              )}
            </div>
          )}
        </div>

        <TrackingMap
          driverLoc={effectiveDriverLoc}
          pickupPoint={pickupPoint}
          pickupAddress={pickupAddress}
          ngoPoint={ngoPoint}
          ngoName={ngoName}
          ngoAddress={ngoAddress}
          isTwoLeg={true}
          leg1Coordinates={leg1Coords}
          leg1Status={leg1Status}
          leg1IsFallback={navigation?.leg1?.routingStatus === 'FALLBACK_ESTIMATE'}
          leg2Coordinates={leg2Coords}
          leg2Status={leg2Status}
          leg2IsFallback={navigation?.leg2?.routingStatus === 'FALLBACK_ESTIMATE'}
          traveledPath={path}
          isFullscreen={isMapFullscreen}
          onFullscreenChange={setIsMapFullscreen}
          hudTitle={`${donation?.category ? `${donation.category} ` : ''}2-Leg Route`}
          hudBadgeText={isCompleted ? 'Delivered' : `Leg ${activeLeg}${displayActiveEtaMin != null ? ` • ${displayActiveEtaMin}m` : ''}`}
          hudSubtitle={`${displayActiveDistKm != null ? `${displayActiveDistKm} km • ` : ''}${effectiveDriverLoc ? 'Live GPS' : 'Signal pending'}`}
          waitingMessage={
            !effectiveDriverLoc && !isCompleted
              ? 'Waiting for live GPS coordinates from delivery partner...'
              : null
          }
          followDriver={isSimulating}
        />
      </div>

      {/* D. Turn-by-Turn 2-Leg Maneuver Guidance (EXCLUSIVELY Delivery Partner / Admin) */}
      <TurnByTurnPanel
        steps={navSteps}
        activeStepIndex={activeStepIndex}
        activeLeg={activeLeg}
        leg1Completed={isPostPickup}
        loading={navLoading}
        errorMessage={navError}
        onRetry={onRetryNavigation}
        emptyMessage={
          navigation?.leg1?.routingStatus === 'DRIVER_OFFLINE' && !isPostPickup
            ? 'Start GPS tracking to load turn-by-turn directions from your location to the donor pickup.'
            : navigation?.provider === 'ESTIMATED_FALLBACK'
            ? 'Turn-by-turn directions are temporarily unavailable while road routing is offline.'
            : 'No turn-by-turn directions available for this delivery yet.'
        }
      />

      {/* Delivery Completed Banner */}
      {isCompleted && (
        <div className="bg-emerald-50 rounded-2xl p-5 border border-emerald-200 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <CheckCircle2 className="w-6 h-6 text-emerald-600 shrink-0" />
            <div>
              <h3 className="text-sm font-bold text-emerald-900">Delivery Completed &amp; Verified</h3>
              <p className="text-xs text-emerald-700">
                Both legs completed. This donation pickup and dropoff has been verified by the recipient NGO.
              </p>
            </div>
          </div>
          {isVolunteer && (
            <button
              onClick={onNavigateToTasks}
              className="w-full sm:w-auto px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl transition-all shadow-xs shrink-0"
            >
              Back to My Tasks
            </button>
          )}
        </div>
      )}

      {/* Volunteer Live GPS Sharing Controller (Preserves Start Trip, End Trip, Privacy Notice) */}
      {isVolunteer && delivery && !isCompleted && (
        <div className="bg-white rounded-3xl p-5 border border-[#E5E7EB] shadow-[0_10px_15px_-3px_rgba(17,24,39,0.04)]">
          <LiveLocationTracker deliveryId={delivery.id} status={delivery.status} donation={donation || undefined} />
        </div>
      )}

      {/* Camera-Only Proof of Delivery Verification Form */}
      {showProofForm && (
        <div className="bg-white rounded-3xl p-6 text-[#111827] shadow-[0_10px_15px_-3px_rgba(17,24,39,0.04)] border border-[#E5E7EB]">
          <div className="flex flex-col md:flex-row gap-8 items-start md:items-center justify-between">
            <div className="space-y-2 flex-1">
              <h2 className="text-xl font-bold flex items-center gap-2 text-[#111827]">
                <CheckCircle2 className="text-emerald-600 w-6 h-6" />
                Complete Delivery
              </h2>
              <p className="text-[#4B5563] text-sm">
                You have picked up the donation! Upon reaching the verified NGO, enter the NGO receiver&apos;s OTP and capture a live photo of the handed-over items.
              </p>
            </div>

            <div className="bg-[#F9FAFB] rounded-2xl p-5 border border-[#E5E7EB] shadow-sm w-full md:w-[400px] text-[#111827]">
              <h3 className="font-bold mb-4 text-[#111827] border-b border-[#E5E7EB] pb-2">Verification Form</h3>

              {proofError && (
                <div className="mb-4 p-3 bg-rose-50 text-rose-700 text-sm rounded-xl border border-rose-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                  <span>{proofError}</span>
                </div>
              )}

              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-bold text-[#4B5563] uppercase tracking-wider mb-2">Enter NGO OTP</label>
                  <div className="flex justify-center bg-white rounded-xl p-3 border border-[#E5E7EB] shadow-xs">
                    <OtpInput value={otp} onChange={onOtpChange} length={6} />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-bold text-[#4B5563] uppercase tracking-wider">
                      Delivery Proof Photo *
                    </label>
                    <span className="text-[11px] text-[#6B7280]">Camera only</span>
                  </div>

                  {!proofImage ? (
                    <button
                      type="button"
                      data-testid="capture-proof-btn"
                      onClick={onCaptureProof}
                      disabled={capturingProof}
                      className="flex flex-col items-center justify-center w-full py-5 px-4 border-2 border-[#E5E7EB] border-dashed rounded-xl hover:bg-[#F4F2FA] hover:border-[#7567E8] active:border-[#7567E8] transition-colors bg-white text-center group focus:outline-none focus:ring-2 focus:ring-[#7567E8]"
                    >
                      <div className="w-10 h-10 rounded-full bg-[#7567E8]/10 group-hover:bg-[#7567E8]/20 flex items-center justify-center text-[#7567E8] mb-2 transition-colors">
                        <Camera className="w-5 h-5" />
                      </div>
                      <p className="text-sm font-bold text-[#111827] group-hover:text-[#7567E8] transition-colors">
                        {capturingProof ? 'Opening camera...' : 'Capture Proof of Delivery'}
                      </p>
                      <p className="text-[11px] text-[#6B7280] mt-0.5">
                        Take a live photo of the handed-over items
                      </p>
                    </button>
                  ) : (
                    <div className="relative rounded-xl overflow-hidden border border-[#E5E7EB] bg-black/5 p-3 flex items-center gap-3">
                      {proofPreviewUrl && (
                        <img
                          src={proofPreviewUrl}
                          alt="Delivery proof preview"
                          className="w-16 h-16 object-cover rounded-lg border border-[#E5E7EB] shrink-0"
                        />
                      )}
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-bold text-[#111827] truncate">{proofImage.name}</p>
                        <p className="text-[11px] text-emerald-600 font-medium">
                          ✓ Photo captured ({(proofImage.size / 1024).toFixed(1)} KB)
                        </p>
                        <div className="flex items-center gap-2 mt-2">
                          <button
                            type="button"
                            data-testid="retake-proof-btn"
                            onClick={onCaptureProof}
                            disabled={capturingProof}
                            className="px-2.5 py-1 text-xs font-bold rounded-lg border border-[#7567E8] text-[#7567E8] bg-[#7567E8]/5 hover:bg-[#7567E8]/15 transition-colors flex items-center gap-1"
                          >
                            <Camera className="w-3 h-3" />
                            {capturingProof ? 'Opening...' : 'Retake'}
                          </button>
                          <button
                            type="button"
                            data-testid="remove-proof-btn"
                            onClick={onRemoveProof}
                            className="px-2.5 py-1 text-xs font-bold rounded-lg border border-rose-200 text-rose-600 bg-rose-50 hover:bg-rose-100 transition-colors flex items-center gap-1"
                          >
                            <X className="w-3 h-3" />
                            Cancel photo
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <button
                  onClick={onCompleteDelivery}
                  disabled={submittingProof || !otp || !proofImage || otp.length !== 6}
                  className="w-full py-3 bg-[#7567E8] hover:bg-[#7567E8]/90 disabled:bg-gray-200 disabled:text-gray-400 text-white rounded-xl font-bold shadow-sm transition-all flex items-center justify-center gap-2"
                >
                  {submittingProof ? (
                    <RefreshCw className="w-5 h-5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-5 h-5" />
                  )}
                  {submittingProof ? 'Verifying...' : 'Complete Delivery'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
