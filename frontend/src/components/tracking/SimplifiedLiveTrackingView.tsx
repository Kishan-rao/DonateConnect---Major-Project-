import React, { useState } from 'react';
import {
  ArrowLeft,
  Navigation,
  Compass,
  Clock,
  ShieldCheck,
  AlertTriangle,
  CheckCircle,
  MapPin,
} from 'lucide-react';
import { DeliveryDto, Donation, Role, RouteEtaDto } from '../../types';
import { TrackingMap } from './TrackingMap';
import { getDeliveryStageLabel, isPostPickupStatus, isTerminalStatus, isValidCoordinate } from '../../utils/trackingHelpers';

interface SimplifiedLiveTrackingViewProps {
  role: Role;
  donation: Donation | null;
  delivery: DeliveryDto | null;
  currentLoc: { lat: number; lng: number } | null;
  path: [number, number][];
  lastUpdated: Date | null;
  isOffline: boolean;
  routeEta: RouteEtaDto | null;
  etaLoading: boolean;
  onBack: () => void;
  onViewProofPhoto: () => void;
  loadingProofPhoto: boolean;
  proofViewError: string | null;
}

/**
 * Simplified Live Tracking View strictly for Donor and NGO portals.
 * Intentionally excludes turn-by-turn guidance, 2-leg navigation routes,
 * simulation tools, and Google Maps navigation controls.
 */
export const SimplifiedLiveTrackingView: React.FC<SimplifiedLiveTrackingViewProps> = ({
  role,
  donation,
  delivery,
  currentLoc,
  path,
  lastUpdated,
  isOffline,
  routeEta,
  etaLoading,
  onBack,
  onViewProofPhoto,
  loadingProofPhoto,
  proofViewError,
}) => {
  const [isMapFullscreen, setIsMapFullscreen] = useState(false);

  const isDonor = role === 'DONOR';
  const isNgo = role === 'NGO';
  const isCompleted = isTerminalStatus(donation?.status, delivery?.status);
  const isPostPickup = isPostPickupStatus(donation?.status, delivery?.status);

  const pickupPoint: [number, number] | null = isValidCoordinate(donation?.pickupLat, donation?.pickupLng)
    ? [donation!.pickupLat as number, donation!.pickupLng as number]
    : null;
  const ngoPoint: [number, number] | null = isValidCoordinate(donation?.ngo?.latitude, donation?.ngo?.longitude)
    ? [donation!.ngo!.latitude as number, donation!.ngo!.longitude as number]
    : null;

  const targetDestinationType = routeEta?.destinationType || (isPostPickup ? 'NGO_HUB' : 'PICKUP');
  const stageLabel = getDeliveryStageLabel(delivery?.status, donation?.status);
  const ngoName = donation?.ngo?.name || 'Assigned NGO Hub';

  // Role-specific destination markers & route visibility
  const mapPickupPoint = isDonor ? pickupPoint : (!isPostPickup ? pickupPoint : null);
  const mapNgoPoint = isNgo ? ngoPoint : (isPostPickup ? ngoPoint : null);
  const mapRouteCoords =
    isNgo && !isPostPickup
      ? [] // NGO sees partner heading to donor before pickup; route to NGO activates post-pickup
      : routeEta?.routeCoordinates || [];

  return (
    <div className="py-6 space-y-6 max-w-5xl mx-auto px-4">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={onBack}
            aria-label="Go back"
            className="p-2.5 bg-white border border-slate-200 rounded-2xl hover:bg-slate-50 transition-colors shadow-sm"
          >
            <ArrowLeft className="w-5 h-5 text-slate-700" />
          </button>
          <div>
            <h1 className="text-2xl font-extrabold text-slate-900 flex items-center gap-2">
              <Navigation className="w-6 h-6 text-indigo-600" />
              Live Delivery Tracking
            </h1>
            <p className="text-sm text-slate-500">
              Donation Category: <span className="font-semibold text-slate-700">{donation?.category}</span>
            </p>
          </div>
        </div>

        <span className="self-start sm:self-auto text-xs font-bold px-3 py-1.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
          {stageLabel}
        </span>
      </div>

      {/* Role-specific status notice */}
      {!isCompleted && (
        <div
          className={`px-4 py-3 rounded-2xl border text-xs sm:text-sm flex items-center gap-2.5 ${
            isPostPickup
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-indigo-50 border-indigo-200 text-indigo-900'
          }`}
        >
          <MapPin className={`w-4 h-4 shrink-0 ${isPostPickup ? 'text-emerald-600' : 'text-indigo-600'}`} />
          <span className="font-medium">
            {isDonor && !isPostPickup && 'Your delivery partner is on the way to your pickup location.'}
            {isDonor && isPostPickup && `Your donation has been picked up and is being transported to ${ngoName}.`}
            {isNgo && !isPostPickup && 'The delivery partner is currently travelling towards the donor pickup location.'}
            {isNgo && isPostPickup && 'The donation has been picked up and is now en route to your verified NGO destination.'}
            {!isDonor && !isNgo && stageLabel}
          </span>
        </div>
      )}

      {/* Stats Summary Cards (Distance, ETA, Target Destination) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600 shrink-0">
            <Compass className="w-5 h-5" />
          </div>
          <div>
            <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
              {routeEta?.routingStatus === 'FALLBACK_ESTIMATE' ? 'Estimated distance (approx.)' : 'Road distance remaining'}
            </p>
            <p className="text-xl font-black text-slate-900">
              {routeEta?.roadDistanceKm !== undefined && routeEta?.roadDistanceKm !== null
                ? `${routeEta.roadDistanceKm} km`
                : etaLoading
                ? 'Calculating...'
                : '—'}
            </p>
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-100 flex items-center justify-center text-emerald-600 shrink-0">
            <Clock className="w-5 h-5" />
          </div>
          <div>
            <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Estimated arrival</p>
            <p className="text-xl font-black text-slate-900">
              {isCompleted || routeEta?.routingStatus === 'DELIVERY_COMPLETED'
                ? 'Delivered'
                : routeEta?.routingStatus === 'DRIVER_OFFLINE'
                ? '—'
                : routeEta?.durationMinutes !== undefined && routeEta?.durationMinutes !== null
                ? `${routeEta.durationMinutes} min`
                : routeEta?.routingStatus === 'FALLBACK_ESTIMATE'
                ? 'Unavailable'
                : etaLoading
                ? 'Calculating...'
                : '—'}
            </p>
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-purple-50 border border-purple-100 flex items-center justify-center text-purple-600 shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div className="overflow-hidden">
            <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Target Destination</p>
            <p className="text-sm font-bold text-slate-900 truncate">
              {targetDestinationType === 'PICKUP' ? 'Pickup Location' : ngoName}
            </p>
            <p className="text-[11px] text-slate-500 truncate">
              {routeEta?.destinationAddress ||
                (targetDestinationType === 'PICKUP' ? donation?.pickupAddress : donation?.ngo?.address) ||
                'Address not provided'}
            </p>
          </div>
        </div>
      </div>

      {/* Route Information Banner */}
      {routeEta && (
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 bg-slate-50 border border-slate-200 px-4 py-2.5 rounded-2xl text-xs text-slate-600">
          <div className="flex items-center gap-2">
            <Navigation className="w-4 h-4 text-indigo-600 shrink-0" />
            <div className="flex flex-wrap items-center gap-2">
              <span>
                {routeEta.routingStatus === 'FALLBACK_ESTIMATE'
                  ? 'Estimated distance based on urban road network factor (OSRM route unavailable)'
                  : routeEta.routingStatus === 'DRIVER_OFFLINE'
                  ? 'Waiting for driver GPS location...'
                  : routeEta.routingStatus === 'MISSING_COORDINATES'
                  ? 'Destination coordinates unavailable for road routing'
                  : routeEta.routingStatus === 'DELIVERY_COMPLETED'
                  ? 'Delivery completed'
                  : routeEta.statusMessage || 'Road routing active'}
              </span>
              {!routeEta.trafficAware && (
                <span className="text-slate-500 font-normal">
                  &bull; ETA based on road routing — live traffic not available
                </span>
              )}
            </div>
          </div>
          {routeEta.calculatedAt && (
            <span className="text-[11px] text-slate-400 font-mono shrink-0">
              Updated: {new Date(routeEta.calculatedAt).toLocaleTimeString()}
            </span>
          )}
        </div>
      )}

      {/* Stale GPS Warning Banner */}
      {(routeEta?.staleGps || isOffline) && !isCompleted && (
        <div className="bg-amber-50 border border-amber-200 text-amber-800 px-4 py-3 rounded-2xl text-xs flex items-center gap-2.5 shadow-sm">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <span className="font-medium">
            Warning: Location update is delayed (Driver offline). Displayed position and ETA may not reflect real-time conditions.
          </span>
        </div>
      )}

      {/* Delivery Completed Banner */}
      {isCompleted && (
        <div className="bg-emerald-50 rounded-2xl p-5 border border-emerald-200 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <CheckCircle className="w-6 h-6 text-emerald-600 shrink-0" />
            <div>
              <h3 className="text-sm font-bold text-emerald-900">Delivery Completed &amp; Verified</h3>
              <p className="text-xs text-emerald-700">
                This donation pickup and dropoff has been finalized and verified by the recipient NGO.
              </p>
            </div>
          </div>
          {delivery?.proofImageUrl && (isDonor || isNgo) && (
            <div className="flex flex-col items-end gap-2">
              <button
                type="button"
                onClick={onViewProofPhoto}
                disabled={loadingProofPhoto}
                className="px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-bold rounded-xl transition-all"
              >
                {loadingProofPhoto ? 'Loading proof photo...' : 'View proof photo'}
              </button>
              {proofViewError && (
                <p role="alert" className="text-xs text-rose-700">
                  {proofViewError}
                </p>
              )}
            </div>
          )}
          {!delivery?.proofImageUrl && (isDonor || isNgo) && (
            <p className="text-xs text-slate-600">No proof photo is available for this delivery.</p>
          )}
        </div>
      )}

      {/* Live Map Card */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-xl overflow-hidden flex flex-col">
        <div className="bg-white border-b border-[#E5E7EB] p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div>
            <h3 className="font-bold text-[#111827] flex items-center gap-2">
              <span>{stageLabel}</span>
              {isCompleted ? (
                <span className="text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200 px-2 py-0.5 rounded-full flex items-center gap-1">
                  <ShieldCheck className="w-3 h-3" /> Delivered
                </span>
              ) : isOffline ? (
                <span className="text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200 px-2 py-0.5 rounded-full flex items-center gap-1">
                  <AlertTriangle className="w-3 h-3" /> Offline
                </span>
              ) : currentLoc ? (
                <span className="text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200 px-2 py-0.5 rounded-full flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 animate-pulse" /> Live GPS
                </span>
              ) : (
                <span className="text-[10px] font-bold bg-gray-100 text-gray-700 border border-gray-200 px-2 py-0.5 rounded-full flex items-center gap-1">
                  <Clock className="w-3 h-3" /> Pending Signal
                </span>
              )}
            </h3>
            <p className="text-xs text-[#6B7280] font-mono mt-1">
              {isCompleted
                ? 'Delivery completed and verified.'
                : currentLoc && lastUpdated
                ? `Last GPS Signal: ${lastUpdated.toLocaleTimeString()}`
                : delivery?.status === 'ASSIGNED'
                ? 'Accepted by NGO. Pickup open for volunteer claiming.'
                : 'Waiting for driver to initiate GPS broadcast...'}
            </p>
          </div>
          <div className="text-xs font-semibold text-[#4B5563] flex items-center gap-1.5">
            {targetDestinationType === 'PICKUP' ? (
              <>
                <MapPin className="w-4 h-4 text-amber-500" />
                <span>Pickup Location</span>
              </>
            ) : (
              <>
                <ShieldCheck className="w-4 h-4 text-emerald-600" />
                <span>{ngoName}</span>
              </>
            )}
          </div>
        </div>

        <TrackingMap
          driverLoc={currentLoc}
          pickupPoint={mapPickupPoint}
          pickupAddress={donation?.pickupAddress}
          ngoPoint={mapNgoPoint}
          ngoName={ngoName}
          ngoAddress={donation?.ngo?.address}
          isTwoLeg={false}
          activeRouteCoordinates={mapRouteCoords}
          activeRouteIsFallback={routeEta?.routingStatus === 'FALLBACK_ESTIMATE'}
          traveledPath={path}
          isFullscreen={isMapFullscreen}
          onFullscreenChange={setIsMapFullscreen}
          hudTitle={donation?.category ? `${donation.category} Donation` : 'Live Delivery'}
          hudBadgeText={
            isCompleted
              ? 'Delivered'
              : routeEta?.durationMinutes != null
              ? `ETA: ${routeEta.durationMinutes}m`
              : 'Tracking'
          }
          hudSubtitle={`${
            targetDestinationType === 'NGO_HUB' ? 'NGO Hub' : 'Pickup'
          }${routeEta?.roadDistanceKm != null ? ` • ${routeEta.roadDistanceKm.toFixed(1)} km` : ''} • ${
            currentLoc ? 'Live GPS' : 'Signal pending'
          }`}
          waitingMessage={
            !currentLoc && !isCompleted
              ? delivery?.status === 'ASSIGNED'
                ? 'Pickup open — Waiting for a volunteer delivery partner to claim.'
                : 'Waiting for live GPS coordinates from delivery partner...'
              : null
          }
        />
      </div>
    </div>
  );
};
