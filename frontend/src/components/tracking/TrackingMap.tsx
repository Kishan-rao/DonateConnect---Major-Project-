import React, { useEffect, useRef } from 'react';
import { MapContainer, TileLayer, Marker, Popup, Polyline, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { MapControls } from '../MapControls';
import { isValidCoordinate } from '../../utils/trackingHelpers';

// Fix default Leaflet icons fallback
delete (L.Icon.Default.prototype as any)._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
  iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
  shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
});

const createBadgeIcon = (bgClass: string, borderClass: string, label: string, pulse = false) =>
  L.divIcon({
    className: 'donateconnect-custom-marker',
    html: `<div style="position:relative;display:flex;align-items:center;justify-content:center;width:36px;height:36px;">
      ${pulse ? `<span style="position:absolute;inset:0;border-radius:9999px;background:${bgClass};opacity:0.35;animation:ping 1.5s cubic-bezier(0,0,0.2,1) infinite;"></span>` : ''}
      <div style="position:relative;width:32px;height:32px;border-radius:9999px;background:${bgClass};border:3px solid ${borderClass};color:#ffffff;font-weight:800;font-size:12px;display:flex;align-items:center;justify-content:center;box-shadow:0 4px 12px rgba(15,23,42,0.28);">${label}</div>
    </div>`,
    iconSize: [36, 36],
    iconAnchor: [18, 18],
    popupAnchor: [0, -18],
  });

const driverIcon = createBadgeIcon('#7567E8', '#ffffff', '🚚', true);
const pickupIcon = createBadgeIcon('#F59E0B', '#ffffff', 'P', false);
const ngoIcon = createBadgeIcon('#059669', '#ffffff', 'N', false);

const MapAutoBoundsController: React.FC<{
  points: [number, number][];
  followPoint: [number, number] | null;
  followDriver: boolean;
  fitKey: string;
}> = ({ points, followPoint, followDriver, fitKey }) => {
  const map = useMap();
  const lastFitKeyRef = useRef<string>('');

  useEffect(() => {
    if (!map) return;
    if (fitKey && fitKey !== lastFitKeyRef.current && points.length > 0) {
      lastFitKeyRef.current = fitKey;
      try {
        if (points.length === 1 && typeof map.setView === 'function') {
          map.setView(points[0], 14);
        } else if (typeof (map as any).fitBounds === 'function') {
          const bounds = L.latLngBounds(points);
          (map as any).fitBounds(bounds, { padding: [48, 48], maxZoom: 15 });
        }
      } catch {
        // Ignore in mocked/headless map environments
      }
    }
  }, [map, fitKey, points]);

  useEffect(() => {
    if (followDriver && followPoint && typeof map.panTo === 'function') {
      map.panTo(followPoint, { animate: true });
    }
  }, [map, followDriver, followPoint?.[0], followPoint?.[1]]);

  return null;
};

export interface TrackingMapProps {
  driverLoc: { lat: number; lng: number } | null;
  pickupPoint: [number, number] | null;
  pickupAddress?: string | null;
  ngoPoint: [number, number] | null;
  ngoName?: string | null;
  ngoAddress?: string | null;
  /** Single-leg route polyline (used by Donor / NGO simplified view) */
  activeRouteCoordinates?: [number, number][];
  activeRouteIsFallback?: boolean;
  /** Two-leg route polylines (used exclusively by Delivery Partner / Admin) */
  isTwoLeg?: boolean;
  leg1Coordinates?: [number, number][];
  leg1Status?: string;
  leg1IsFallback?: boolean;
  leg2Coordinates?: [number, number][];
  leg2Status?: string;
  leg2IsFallback?: boolean;
  /** Traveled GPS history breadcrumbs */
  traveledPath?: [number, number][];
  /** Fullscreen support */
  isFullscreen: boolean;
  onFullscreenChange: (fs: boolean) => void;
  /** Fullscreen HUD details */
  hudTitle: string;
  hudBadgeText: string;
  hudSubtitle: string;
  /** Overlay status pill when waiting for GPS */
  waitingMessage?: string | null;
  /** Height class when not fullscreen */
  heightClassName?: string;
  /** Smoothly pan to driver location (e.g. during active simulation) */
  followDriver?: boolean;
}

export const TrackingMap: React.FC<TrackingMapProps> = ({
  driverLoc,
  pickupPoint,
  pickupAddress,
  ngoPoint,
  ngoName,
  ngoAddress,
  activeRouteCoordinates = [],
  activeRouteIsFallback = false,
  isTwoLeg = false,
  leg1Coordinates = [],
  leg1Status = 'ACTIVE',
  leg1IsFallback = false,
  leg2Coordinates = [],
  leg2Status = 'UPCOMING',
  leg2IsFallback = false,
  traveledPath = [],
  isFullscreen,
  onFullscreenChange,
  hudTitle,
  hudBadgeText,
  hudSubtitle,
  waitingMessage,
  heightClassName = 'h-[520px]',
  followDriver = false,
}) => {
  const mapContainerRef = useRef<HTMLDivElement>(null);

  const boundsPoints: [number, number][] = [];
  if (driverLoc && isValidCoordinate(driverLoc.lat, driverLoc.lng)) {
    boundsPoints.push([driverLoc.lat, driverLoc.lng]);
  }
  if (pickupPoint) boundsPoints.push(pickupPoint);
  if (ngoPoint) boundsPoints.push(ngoPoint);

  const fallbackCenter: [number, number] =
    (driverLoc && isValidCoordinate(driverLoc.lat, driverLoc.lng) ? [driverLoc.lat, driverLoc.lng] : null) ||
    pickupPoint ||
    ngoPoint ||
    [12.9716, 77.5946];

  const fitKey = [
    isTwoLeg ? '2leg' : '1leg',
    pickupPoint ? `${pickupPoint[0].toFixed(3)},${pickupPoint[1].toFixed(3)}` : 'np',
    ngoPoint ? `${ngoPoint[0].toFixed(3)},${ngoPoint[1].toFixed(3)}` : 'nn',
    leg1Status,
    leg2Status,
  ].join('|');

  return (
    <div
      ref={mapContainerRef}
      data-testid="track-map-wrapper"
      className={
        isFullscreen
          ? 'fixed inset-0 z-[9999] w-screen h-screen m-0 p-0 bg-slate-100 flex flex-col pt-[env(safe-area-inset-top,0px)] pb-[env(safe-area-inset-bottom,0px)] pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)]'
          : `${heightClassName} w-full z-0 relative bg-slate-100`
      }
    >
      {isFullscreen && (
        <div className="absolute top-3 left-3 sm:top-4 sm:left-4 z-[1000] bg-white/95 backdrop-blur-md border border-[#E5E7EB] rounded-2xl p-2.5 sm:p-3 shadow-xl max-w-[280px] sm:max-w-sm flex flex-col gap-1 pointer-events-auto">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-[#111827] truncate">{hudTitle}</span>
            <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-[#7567E8] text-white shrink-0">
              {hudBadgeText}
            </span>
          </div>
          <div className="text-[10px] sm:text-[11px] text-[#4B5563] truncate">{hudSubtitle}</div>
        </div>
      )}

      {isTwoLeg && (
        <div className="absolute bottom-3 left-3 sm:bottom-4 sm:left-4 z-[999] bg-white/95 backdrop-blur-sm border border-[#E5E7EB] rounded-xl px-3 py-2 shadow-md flex flex-wrap items-center gap-3 text-[11px] font-semibold text-[#374151] pointer-events-auto">
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-4 h-1 rounded-full bg-indigo-600" />
            Leg 1: To Donor Pickup
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-4 h-1 rounded-full bg-emerald-600" />
            Leg 2: To Verified NGO
          </span>
        </div>
      )}

      <MapContainer
        center={fallbackCenter}
        zoom={13}
        style={{ height: '100%', width: '100%' }}
        zoomControl={false}
      >
        <MapControls
          containerRef={mapContainerRef}
          isFullscreen={isFullscreen}
          onFullscreenChange={onFullscreenChange}
        />
        <MapAutoBoundsController
          points={boundsPoints}
          followPoint={driverLoc ? [driverLoc.lat, driverLoc.lng] : null}
          followDriver={followDriver}
          fitKey={fitKey}
        />
        <TileLayer
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        />

        {/* Donor Pickup Marker */}
        {pickupPoint && (
          <Marker position={pickupPoint} icon={pickupIcon}>
            <Popup>
              <div className="p-1">
                <p className="font-bold text-slate-900">Donor Pickup Location</p>
                <p className="text-xs text-slate-600">{pickupAddress || 'Address not provided'}</p>
              </div>
            </Popup>
          </Marker>
        )}

        {/* Verified NGO Destination Marker */}
        {ngoPoint && (
          <Marker position={ngoPoint} icon={ngoIcon}>
            <Popup>
              <div className="p-1">
                <p className="font-bold text-slate-900">{ngoName || 'Verified NGO Hub'}</p>
                <p className="text-xs text-slate-600">{ngoAddress || 'Address not provided'}</p>
              </div>
            </Popup>
          </Marker>
        )}

        {/* Two-Leg Routes (Delivery Partner / Admin ONLY) */}
        {isTwoLeg && leg1Coordinates.length > 0 && (
          <Polyline
            positions={leg1Coordinates}
            color="#4F46E5"
            weight={leg1Status === 'ACTIVE' ? 6 : 4}
            opacity={leg1Status === 'COMPLETED' ? 0.35 : 0.9}
            dashArray={leg1Status === 'COMPLETED' || leg1IsFallback ? '8, 8' : undefined}
          />
        )}
        {isTwoLeg && leg2Coordinates.length > 0 && (
          <Polyline
            positions={leg2Coordinates}
            color="#059669"
            weight={leg2Status === 'ACTIVE' ? 6 : 5}
            opacity={leg2Status === 'ACTIVE' ? 0.92 : 0.7}
            dashArray={leg2Status === 'UPCOMING' || leg2IsFallback ? '8, 8' : undefined}
          />
        )}

        {/* Single-Leg Route (Donor / NGO Simplified View) */}
        {!isTwoLeg && activeRouteCoordinates.length > 0 && (
          <Polyline
            positions={activeRouteCoordinates}
            color="#6366f1"
            weight={6}
            opacity={0.85}
            dashArray={activeRouteIsFallback ? '8, 8' : undefined}
          />
        )}

        {/* Traveled GPS History Path */}
        {traveledPath.length > 1 && (
          <Polyline
            positions={traveledPath}
            color={isTwoLeg ? '#64748b' : '#10b981'}
            weight={3}
            opacity={0.65}
            dashArray="4, 6"
          />
        )}

        {/* Delivery Partner Live Marker */}
        {driverLoc && isValidCoordinate(driverLoc.lat, driverLoc.lng) && (
          <Marker position={[driverLoc.lat, driverLoc.lng]} icon={driverIcon}>
            <Popup>
              <div className="p-1">
                <p className="font-bold text-slate-900">Delivery Partner</p>
                <p className="text-xs text-slate-600">Current live location</p>
              </div>
            </Popup>
          </Marker>
        )}
      </MapContainer>

      {waitingMessage && (
        <div className="absolute bottom-14 sm:bottom-4 left-1/2 -translate-x-1/2 z-[1000] bg-white/95 backdrop-blur-sm border border-[#E5E7EB] text-[#111827] px-4 py-2 rounded-xl text-xs font-medium shadow-lg max-w-[90%] text-center">
          {waitingMessage}
        </div>
      )}
    </div>
  );
};
