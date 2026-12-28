import { useEffect, useState, useRef, useCallback } from 'react';
import { Client } from '@stomp/stompjs';
import SockJS from 'sockjs-client';
import {
  getDonationById,
  getLiveLocation,
  getDeliveryByDonationId,
  getDeliveryRouteEta,
  getTwoLegNavigation,
} from '../api/donationApi';
import { Donation, DeliveryDto, RouteEtaDto, TwoLegNavigationDto } from '../types';
import { getWsUrl } from '../utils/urlUtils';
import { getBaseUrl } from '../api/client';
import { getDriftDistanceMeters, isTerminalStatus, isValidCoordinate } from '../utils/trackingHelpers';
import { fetchOsrmTwoLegFallback } from '../utils/osrmClientFallback';

interface UseLiveDeliveryTrackingOptions {
  donationId?: string;
  token: string | null;
  includeTwoLegNavigation: boolean;
}

export function useLiveDeliveryTracking({
  donationId,
  token,
  includeTwoLegNavigation,
}: UseLiveDeliveryTrackingOptions) {
  const [donation, setDonation] = useState<Donation | null>(null);
  const [delivery, setDelivery] = useState<DeliveryDto | null>(null);
  const [currentLoc, setCurrentLoc] = useState<{ lat: number; lng: number } | null>(null);
  const [path, setPath] = useState<[number, number][]>([]);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [isOffline, setIsOffline] = useState(false);
  const [loading, setLoading] = useState(true);

  const [routeEta, setRouteEta] = useState<RouteEtaDto | null>(null);
  const [etaLoading, setEtaLoading] = useState(false);
  const [etaError, setEtaError] = useState<string | null>(null);

  const [navigation, setNavigation] = useState<TwoLegNavigationDto | null>(null);
  const [navLoading, setNavLoading] = useState(false);
  const [navError, setNavError] = useState<string | null>(null);

  const lastEtaFetchTime = useRef<number>(0);
  const lastEtaOrigin = useRef<{ lat: number; lng: number } | null>(null);
  const latestEtaRequestId = useRef<number>(0);

  const lastNavFetchTime = useRef<number>(0);
  const lastNavOrigin = useRef<{ lat: number; lng: number } | null>(null);
  const latestNavRequestId = useRef<number>(0);

  const pollInterval = useRef<ReturnType<typeof setInterval> | null>(null);
  const donationRef = useRef<Donation | null>(null);
  const deliveryRef = useRef<DeliveryDto | null>(null);
  const currentLocRef = useRef<{ lat: number; lng: number } | null>(null);
  const routeEtaRef = useRef<RouteEtaDto | null>(null);
  const navigationRef = useRef<TwoLegNavigationDto | null>(null);

  useEffect(() => { donationRef.current = donation; }, [donation]);
  useEffect(() => { deliveryRef.current = delivery; }, [delivery]);
  useEffect(() => { currentLocRef.current = currentLoc; }, [currentLoc]);
  useEffect(() => { routeEtaRef.current = routeEta; }, [routeEta]);
  useEffect(() => { navigationRef.current = navigation; }, [navigation]);

  const fetchRouteEta = useCallback(async () => {
    if (!donationId) return;
    if (isTerminalStatus(donationRef.current?.status, deliveryRef.current?.status)) return;

    const reqId = ++latestEtaRequestId.current;
    try {
      setEtaLoading(true);
      setEtaError(null);
      const data = await getDeliveryRouteEta(donationId);
      if (reqId === latestEtaRequestId.current) {
        setRouteEta(data);
        lastEtaFetchTime.current = Date.now();
        if (isValidCoordinate(data.originLat, data.originLng)) {
          lastEtaOrigin.current = { lat: data.originLat as number, lng: data.originLng as number };
        }
      }
    } catch (err: any) {
      if (reqId === latestEtaRequestId.current) {
        setEtaError(err?.message || 'Route ETA unavailable');
      }
    } finally {
      if (reqId === latestEtaRequestId.current) {
        setEtaLoading(false);
      }
    }
  }, [donationId]);

  const fetchNavigation = useCallback(async () => {
    if (!donationId || !includeTwoLegNavigation) return;
    if (isTerminalStatus(donationRef.current?.status, deliveryRef.current?.status)) return;

    const reqId = ++latestNavRequestId.current;
    let backendError: string | null = null;
    try {
      setNavLoading(true);
      setNavError(null);
      const data = await getTwoLegNavigation(donationId);
      if (reqId !== latestNavRequestId.current) return;

      // Use backend authoritative navigation when it contains steps or is explicitly offline
      const hasSteps = Array.isArray(data?.steps) && data.steps.length > 0;
      const isExplicitlyOffline =
        data?.leg1?.routingStatus === 'DRIVER_OFFLINE' &&
        data?.leg2?.routingStatus === 'DRIVER_OFFLINE';

      if (hasSteps || isExplicitlyOffline) {
        setNavigation(data);
        lastNavFetchTime.current = Date.now();
        if (isValidCoordinate(data.driverLat, data.driverLng)) {
          lastNavOrigin.current = { lat: data.driverLat as number, lng: data.driverLng as number };
        }
        return;
      }

      // Otherwise keep backend metadata while trying OSRM fallback for missing steps
      setNavigation(data);
    } catch (err: any) {
      backendError = err?.response?.data?.message || err?.message || 'Two-leg navigation endpoint unavailable';
    }

    // Resilient fallback: query OpenStreetMap OSRM directly using real coordinates
    // when the backend /navigation endpoint is unavailable (e.g. pending deploy) or returned 0 steps.
    try {
      const fallbackNav = await fetchOsrmTwoLegFallback({
        donation: donationRef.current,
        delivery: deliveryRef.current,
        currentLoc: currentLocRef.current,
        routeEta: routeEtaRef.current,
      });
      if (reqId === latestNavRequestId.current) {
        if (fallbackNav && (fallbackNav.steps.length > 0 || !navigationRef.current)) {
          setNavigation(fallbackNav);
          lastNavFetchTime.current = Date.now();
          if (isValidCoordinate(fallbackNav.driverLat, fallbackNav.driverLng)) {
            lastNavOrigin.current = {
              lat: fallbackNav.driverLat as number,
              lng: fallbackNav.driverLng as number,
            };
          }
          setNavError(null);
        } else if (backendError) {
          setNavError(backendError);
        }
      }
    } catch (fallbackErr: any) {
      if (reqId === latestNavRequestId.current && backendError) {
        setNavError(backendError || fallbackErr?.message || 'Two-leg navigation unavailable');
      }
    } finally {
      if (reqId === latestNavRequestId.current) {
        setNavLoading(false);
      }
    }
  }, [donationId, includeTwoLegNavigation]);

  const fetchRouteEtaRef = useRef(fetchRouteEta);
  useEffect(() => { fetchRouteEtaRef.current = fetchRouteEta; }, [fetchRouteEta]);

  const fetchNavigationRef = useRef(fetchNavigation);
  useEffect(() => { fetchNavigationRef.current = fetchNavigation; }, [fetchNavigation]);

  const refreshRoutingNow = useCallback(() => {
    fetchRouteEtaRef.current();
    if (includeTwoLegNavigation) {
      fetchNavigationRef.current();
    }
  }, [includeTwoLegNavigation]);

  const triggerLocationBasedRefresh = useCallback((loc: { lat: number; lng: number }) => {
    const now = Date.now();

    // ETA refresh check
    const timeSinceEta = now - lastEtaFetchTime.current;
    const etaOffline = !routeEtaRef.current ||
      routeEtaRef.current.routingStatus === 'DRIVER_OFFLINE' ||
      routeEtaRef.current.routingStatus === 'MISSING_COORDINATES';
    const etaMoved = lastEtaOrigin.current
      ? getDriftDistanceMeters(loc.lat, loc.lng, lastEtaOrigin.current.lat, lastEtaOrigin.current.lng) >= 30
      : true;
    if ((etaOffline && timeSinceEta > 2000) || (etaMoved && timeSinceEta > 5000) || timeSinceEta > 30000) {
      fetchRouteEtaRef.current();
    }

    // Two-leg navigation refresh check (volunteer/admin only)
    if (includeTwoLegNavigation) {
      const timeSinceNav = now - lastNavFetchTime.current;
      const navOffline = !navigationRef.current ||
        navigationRef.current.leg1?.routingStatus === 'DRIVER_OFFLINE' ||
        navigationRef.current.leg2?.routingStatus === 'DRIVER_OFFLINE';
      const navMoved = lastNavOrigin.current
        ? getDriftDistanceMeters(loc.lat, loc.lng, lastNavOrigin.current.lat, lastNavOrigin.current.lng) >= 30
        : true;
      if ((navOffline && timeSinceNav > 2000) || (navMoved && timeSinceNav > 5000) || timeSinceNav > 30000) {
        fetchNavigationRef.current();
      }
    }
  }, [includeTwoLegNavigation]);

  // Initial load + WebSocket + fallback polling
  useEffect(() => {
    if (!donationId) return;

    getDonationById(donationId).then((d) => setDonation(d)).catch(console.error);
    getDeliveryByDonationId(donationId).then((d) => {
      setDelivery(d);
      if (isValidCoordinate(d.lastLat, d.lastLng)) {
        setCurrentLoc((prev) => prev || { lat: d.lastLat as number, lng: d.lastLng as number });
        setPath((prev) => (prev.length === 0 ? [[d.lastLat as number, d.lastLng as number]] : prev));
        if (d.lastLocationAt) {
          setLastUpdated((prev) => prev || new Date(d.lastLocationAt!));
        }
      }
    }).catch(console.error);

    const fetchLoc = async () => {
      try {
        const loc = await getLiveLocation(donationId);
        if (loc && isValidCoordinate(loc.lat, loc.lng)) {
          setCurrentLoc({ lat: loc.lat, lng: loc.lng });
          setPath((prev) => {
            const last = prev[prev.length - 1];
            if (last && last[0] === loc.lat && last[1] === loc.lng) return prev;
            return [...prev, [loc.lat, loc.lng]];
          });
          setLastUpdated(loc.timestamp ? new Date(loc.timestamp) : new Date());
        }
      } catch {
        // Deferred to delivery state
      } finally {
        setLoading(false);
      }
    };
    fetchLoc();

    // Periodic status refresh to detect stage transitions across all portals
    const statusPollInterval = setInterval(async () => {
      if (isTerminalStatus(donationRef.current?.status, deliveryRef.current?.status)) return;
      try {
        const [dRes, delivRes] = await Promise.all([
          getDonationById(donationId),
          getDeliveryByDonationId(donationId),
        ]);
        let changed = false;
        if (dRes && dRes.status !== donationRef.current?.status) {
          setDonation(dRes);
          changed = true;
        }
        if (delivRes && delivRes.status !== deliveryRef.current?.status) {
          setDelivery(delivRes);
          changed = true;
        }
        if (changed) {
          refreshRoutingNow();
        }
      } catch {
        // Quiet fallback
      }
    }, 10000);

    // STOMP WebSocket subscription for live GPS + status events
    const client = new Client({
      webSocketFactory: () => new SockJS(getWsUrl(getBaseUrl())),
      connectHeaders: {
        Authorization: `Bearer ${token}`,
      },
      debug: () => {},
      onConnect: () => {
        getDeliveryByDonationId(donationId).then((d) => {
          setDelivery(d);
          if (isValidCoordinate(d.lastLat, d.lastLng)) {
            setCurrentLoc((prev) => prev || { lat: d.lastLat as number, lng: d.lastLng as number });
          }
        }).catch(() => {});

        client.subscribe(`/topic/donation/${donationId}`, (msg) => {
          try {
            const payload = JSON.parse(msg.body);
            if (payload.eventType === 'STATUS_UPDATE' || payload.deliveryStatus || payload.donationStatus) {
              if (payload.deliveryStatus && payload.deliveryStatus !== deliveryRef.current?.status) {
                setDelivery((prev) => prev ? { ...prev, status: payload.deliveryStatus } : prev);
              }
              if (payload.donationStatus && payload.donationStatus !== donationRef.current?.status) {
                setDonation((prev) => prev ? { ...prev, status: payload.donationStatus } : prev);
              }
              if (payload.eventType === 'STATUS_UPDATE') {
                refreshRoutingNow();
              }
            }
            if (isValidCoordinate(payload.lat, payload.lng)) {
              setCurrentLoc({ lat: payload.lat, lng: payload.lng });
              setPath((prev) => {
                const last = prev[prev.length - 1];
                if (last && last[0] === payload.lat && last[1] === payload.lng) return prev;
                return [...prev, [payload.lat, payload.lng]];
              });
              setLastUpdated(new Date());
              setIsOffline(false);
              triggerLocationBasedRefresh({ lat: payload.lat, lng: payload.lng });
            }
          } catch (e) {
            console.error('Failed to parse incoming tracking update', e);
          }
        });
      },
      onStompError: (frame) => {
        console.error('Broker reported error: ' + frame.headers['message']);
      },
    });

    client.activate();

    // REST polling fallback if WebSocket drops
    pollInterval.current = setInterval(async () => {
      if (!client.connected) {
        if (isTerminalStatus(donationRef.current?.status, deliveryRef.current?.status)) {
          if (pollInterval.current) clearInterval(pollInterval.current);
          return;
        }
        try {
          const loc = await getLiveLocation(donationId);
          if (loc && isValidCoordinate(loc.lat, loc.lng)) {
            setCurrentLoc({ lat: loc.lat, lng: loc.lng });
            setPath((prev) => {
              const last = prev[prev.length - 1];
              if (last && last[0] === loc.lat && last[1] === loc.lng) return prev;
              return [...prev, [loc.lat, loc.lng]];
            });
            setLastUpdated(new Date());
            triggerLocationBasedRefresh({ lat: loc.lat, lng: loc.lng });
          }
        } catch (e: any) {
          if (e?.response?.status === 400 && pollInterval.current) {
            clearInterval(pollInterval.current);
          }
        }
      }
    }, 10000);

    return () => {
      client.deactivate();
      if (pollInterval.current) clearInterval(pollInterval.current);
      clearInterval(statusPollInterval);
    };
  }, [donationId, token, refreshRoutingNow, triggerLocationBasedRefresh]);

  // Offline / stale GPS checker
  useEffect(() => {
    const checkOffline = setInterval(() => {
      setLastUpdated((prev) => {
        if (prev) {
          const diff = (Date.now() - prev.getTime()) / 1000;
          setIsOffline(diff > 30);
        }
        return prev;
      });
    }, 5000);
    return () => clearInterval(checkOffline);
  }, []);

  // Periodic routing & navigation refresh (30s cache TTL)
  useEffect(() => {
    if (!donationId) return;
    if (isTerminalStatus(donation?.status, delivery?.status)) return;

    fetchRouteEta();
    if (includeTwoLegNavigation) {
      fetchNavigation();
    }

    const interval = setInterval(() => {
      fetchRouteEta();
      if (includeTwoLegNavigation) {
        fetchNavigation();
      }
    }, 30000);

    return () => clearInterval(interval);
  }, [donationId, donation?.status, delivery?.status, includeTwoLegNavigation, fetchRouteEta, fetchNavigation]);

  // Retry 2-leg navigation once coordinates arrive if steps are still empty
  useEffect(() => {
    if (!includeTwoLegNavigation || !donation || !delivery) return;
    if (isTerminalStatus(donation.status, delivery.status)) return;
    if (navigationRef.current && navigationRef.current.steps.length > 0) return;
    if (!currentLoc && !isValidCoordinate(delivery.lastLat, delivery.lastLng) && !isValidCoordinate(routeEta?.originLat, routeEta?.originLng)) {
      return;
    }
    const timeSinceNav = Date.now() - lastNavFetchTime.current;
    if (timeSinceNav > 2000) {
      fetchNavigationRef.current();
    }
  }, [includeTwoLegNavigation, donation, delivery, currentLoc?.lat, currentLoc?.lng, routeEta?.originLat, routeEta?.originLng]);

  const stopPolling = useCallback(() => {
    if (pollInterval.current) {
      clearInterval(pollInterval.current);
      pollInterval.current = null;
    }
  }, []);

  return {
    donation,
    setDonation,
    delivery,
    setDelivery,
    currentLoc,
    path,
    lastUpdated,
    isOffline,
    loading,
    routeEta,
    etaLoading,
    etaError,
    navigation,
    navLoading,
    navError,
    refreshRoutingNow,
    stopPolling,
  };
}
