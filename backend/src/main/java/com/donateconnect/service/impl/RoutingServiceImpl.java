package com.donateconnect.service.impl;

import com.donateconnect.dto.RouteEtaDto;
import com.donateconnect.dto.RouteLegDto;
import com.donateconnect.dto.RouteStepDto;
import com.donateconnect.dto.TwoLegNavigationDto;
import com.donateconnect.entity.Delivery;
import com.donateconnect.entity.DeliveryStatus;
import com.donateconnect.entity.Donation;
import com.donateconnect.entity.DonationStatus;
import com.donateconnect.exception.ResourceNotFoundException;
import com.donateconnect.repository.DeliveryRepository;
import com.donateconnect.service.RoutingService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.*;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestTemplate;

import java.time.Duration;
import java.time.LocalDateTime;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;

@Slf4j
@Service
public class RoutingServiceImpl implements RoutingService {

    private static final long CACHE_TTL_MS = 30_000L; // 30 seconds target TTL
    private static final long STATIC_LEG_CACHE_TTL_MS = 600_000L; // 10 minutes for fixed Donor->NGO leg before pickup
    private static final double MAX_CACHE_DRIFT_METERS = 30.0; // Invalidate cache if driver moved > 30m
    private static final int OSRM_CONNECT_TIMEOUT_MS = 2500;
    private static final int OSRM_READ_TIMEOUT_MS = 3500;

    private final DeliveryRepository deliveryRepository;
    private final RestTemplate restTemplate;
    private final ObjectMapper objectMapper;

    // Thread-safe in-memory cache keyed by deliveryId:destinationType
    private final Map<String, CachedRouteEta> etaCache = new ConcurrentHashMap<>();
    // Thread-safe cache for 2-leg navigation legs keyed by deliveryId:leg:<n>:<mode>
    private final Map<String, CachedRouteLeg> legCache = new ConcurrentHashMap<>();
    // Synchronization locks to prevent duplicate simultaneous calls
    private final Map<String, Object> keyLocks = new ConcurrentHashMap<>();

    @Autowired
    public RoutingServiceImpl(DeliveryRepository deliveryRepository, ObjectMapper objectMapper) {
        this.deliveryRepository = deliveryRepository;
        this.objectMapper = objectMapper != null ? objectMapper : new ObjectMapper();

        SimpleClientHttpRequestFactory requestFactory = new SimpleClientHttpRequestFactory();
        requestFactory.setConnectTimeout(OSRM_CONNECT_TIMEOUT_MS);
        requestFactory.setReadTimeout(OSRM_READ_TIMEOUT_MS);
        this.restTemplate = new RestTemplate(requestFactory);
    }

    // Constructor for testing with mocked RestTemplate
    public RoutingServiceImpl(DeliveryRepository deliveryRepository, ObjectMapper objectMapper, RestTemplate restTemplate) {
        this.deliveryRepository = deliveryRepository;
        this.objectMapper = objectMapper != null ? objectMapper : new ObjectMapper();
        this.restTemplate = restTemplate;
    }

    @Override
    public RouteEtaDto calculateDeliveryRouteEta(UUID donationId, UUID requestingUserId, String userRole) {
        Delivery delivery = deliveryRepository.findByDonationId(donationId)
                .orElseThrow(() -> new ResourceNotFoundException("Active delivery not found for donation ID: " + donationId));

        validateAuthorization(delivery, requestingUserId, userRole);

        Donation donation = delivery.getDonation();
        LocalDateTime now = LocalDateTime.now();

        // 1. Check if delivery or donation is terminal / completed
        if (delivery.getStatus() == DeliveryStatus.DELIVERED ||
                donation.getStatus() == DonationStatus.DELIVERED ||
                donation.getStatus() == DonationStatus.REJECTED) {
            evictDeliveryCache(delivery.getId());
            return RouteEtaDto.builder()
                    .deliveryId(delivery.getId())
                    .donationId(donation.getId())
                    .deliveryStatus(delivery.getStatus().name())
                    .destinationType(delivery.getStatus() == DeliveryStatus.DELIVERED ? "NGO_HUB" : "UNKNOWN")
                    .originLat(delivery.getLastLat())
                    .originLng(delivery.getLastLng())
                    .driverLastLocationAt(delivery.getLastLocationAt())
                    .staleGps(isGpsStale(delivery.getLastLocationAt(), now))
                    .roadDistanceKm(0.0)
                    .roadDistanceMeters(0.0)
                    .durationMinutes(0)
                    .durationSeconds(0)
                    .calculatedAt(now)
                    .trafficAware(false)
                    .provider("NONE")
                    .routingStatus("DELIVERY_COMPLETED")
                    .statusMessage("Delivery is completed or closed. Active tracking is not available.")
                    .routeCoordinates(Collections.emptyList())
                    .build();
        }

        // 2. Authoritative Destination Selection based on delivery stage
        boolean isPostPickup = isPostPickupStage(delivery, donation);

        String destinationType = isPostPickup ? "NGO_HUB" : "PICKUP";
        String destinationAddress = isPostPickup
                ? (donation.getNgo() != null ? donation.getNgo().getAddress() : null)
                : donation.getPickupAddress();
        Double destLat = isPostPickup
                ? (donation.getNgo() != null ? donation.getNgo().getLatitude() : null)
                : donation.getPickupLat();
        Double destLng = isPostPickup
                ? (donation.getNgo() != null ? donation.getNgo().getLongitude() : null)
                : donation.getPickupLng();

        // 3. Driver GPS Check (Origin)
        Double originLat = delivery.getLastLat();
        Double originLng = delivery.getLastLng();
        boolean hasValidOrigin = isValidCoordinate(originLat, originLng);
        boolean staleGps = isGpsStale(delivery.getLastLocationAt(), now);

        if (!hasValidOrigin) {
            return RouteEtaDto.builder()
                    .deliveryId(delivery.getId())
                    .donationId(donation.getId())
                    .deliveryStatus(delivery.getStatus().name())
                    .destinationType(destinationType)
                    .destinationAddress(destinationAddress)
                    .destinationLat(destLat)
                    .destinationLng(destLng)
                    .originLat(originLat)
                    .originLng(originLng)
                    .driverLastLocationAt(delivery.getLastLocationAt())
                    .staleGps(true)
                    .calculatedAt(now)
                    .trafficAware(false)
                    .provider("NONE")
                    .routingStatus("DRIVER_OFFLINE")
                    .statusMessage("Delivery partner location is not available yet. Waiting for live GPS fix.")
                    .routeCoordinates(Collections.emptyList())
                    .build();
        }

        // 4. Destination Coordinates Check
        boolean hasValidDest = isValidCoordinate(destLat, destLng);
        if (!hasValidDest) {
            return RouteEtaDto.builder()
                    .deliveryId(delivery.getId())
                    .donationId(donation.getId())
                    .deliveryStatus(delivery.getStatus().name())
                    .destinationType(destinationType)
                    .destinationAddress(destinationAddress)
                    .destinationLat(destLat)
                    .destinationLng(destLng)
                    .originLat(originLat)
                    .originLng(originLng)
                    .driverLastLocationAt(delivery.getLastLocationAt())
                    .staleGps(staleGps)
                    .calculatedAt(now)
                    .trafficAware(false)
                    .provider("NONE")
                    .routingStatus("MISSING_COORDINATES")
                    .statusMessage("Target coordinates for " + destinationType + " are not configured or invalid.")
                    .routeCoordinates(Collections.emptyList())
                    .build();
        }

        // 5. Caching & Request Deduplication
        String cacheKey = delivery.getId().toString() + ":" + destinationType;
        CachedRouteEta cached = etaCache.get(cacheKey);
        long nowEpochMs = System.currentTimeMillis();

        if (cached != null) {
            boolean isTtlValid = (nowEpochMs - cached.cachedAtEpochMs) < CACHE_TTL_MS;
            boolean isStageMatching = delivery.getStatus().name().equals(cached.deliveryStatus);
            double driftMeters = calculateHaversineDistanceMeters(originLat, originLng, cached.originLat, cached.originLng);
            boolean isPositionClose = driftMeters < MAX_CACHE_DRIFT_METERS;

            if (isTtlValid && isStageMatching && isPositionClose) {
                // Return fresh copy with current driver lastLocationAt and updated staleGps flag
                return copyWithFreshMetadata(cached.dto, originLat, originLng, delivery.getLastLocationAt(), staleGps);
            }
        }

        // Lock per cacheKey to avoid simultaneous duplicate OSRM requests
        Object lock = keyLocks.computeIfAbsent(cacheKey, k -> new Object());
        synchronized (lock) {
            // Double check cache under lock
            cached = etaCache.get(cacheKey);
            if (cached != null) {
                boolean isTtlValid = (System.currentTimeMillis() - cached.cachedAtEpochMs) < CACHE_TTL_MS;
                boolean isStageMatching = delivery.getStatus().name().equals(cached.deliveryStatus);
                double driftMeters = calculateHaversineDistanceMeters(originLat, originLng, cached.originLat, cached.originLng);
                if (isTtlValid && isStageMatching && driftMeters < MAX_CACHE_DRIFT_METERS) {
                    return copyWithFreshMetadata(cached.dto, originLat, originLng, delivery.getLastLocationAt(), staleGps);
                }
            }

            // 6. Execute Routing Request (OSRM)
            RouteEtaDto result = fetchOsrmRoute(
                    delivery.getId(),
                    donation.getId(),
                    delivery.getStatus().name(),
                    destinationType,
                    destinationAddress,
                    originLat,
                    originLng,
                    delivery.getLastLocationAt(),
                    staleGps,
                    destLat,
                    destLng,
                    now
            );

            // Store in cache
            etaCache.put(cacheKey, new CachedRouteEta(
                    result,
                    System.currentTimeMillis(),
                    originLat,
                    originLng,
                    delivery.getStatus().name()
            ));

            return result;
        }
    }

    @Override
    public TwoLegNavigationDto calculateTwoLegNavigation(UUID donationId, UUID requestingUserId, String userRole) {
        Delivery delivery = deliveryRepository.findByDonationId(donationId)
                .orElseThrow(() -> new ResourceNotFoundException("Active delivery not found for donation ID: " + donationId));

        validateNavigationAuthorization(delivery, requestingUserId, userRole);

        Donation donation = delivery.getDonation();
        LocalDateTime now = LocalDateTime.now();

        Double driverLat = delivery.getLastLat();
        Double driverLng = delivery.getLastLng();
        boolean hasDriverGps = isValidCoordinate(driverLat, driverLng);
        boolean staleGps = isGpsStale(delivery.getLastLocationAt(), now);

        Double pickupLat = donation.getPickupLat();
        Double pickupLng = donation.getPickupLng();
        String pickupAddress = donation.getPickupAddress();
        boolean hasPickup = isValidCoordinate(pickupLat, pickupLng);

        String ngoName = donation.getNgo() != null ? donation.getNgo().getName() : "Verified NGO";
        String ngoAddress = donation.getNgo() != null ? donation.getNgo().getAddress() : null;
        Double ngoLat = donation.getNgo() != null ? donation.getNgo().getLatitude() : null;
        Double ngoLng = donation.getNgo() != null ? donation.getNgo().getLongitude() : null;
        boolean hasNgo = isValidCoordinate(ngoLat, ngoLng);

        boolean isCompleted = delivery.getStatus() == DeliveryStatus.DELIVERED
                || donation.getStatus() == DonationStatus.DELIVERED
                || donation.getStatus() == DonationStatus.REJECTED;
        boolean isPostPickup = isPostPickupStage(delivery, donation) || delivery.getStatus() == DeliveryStatus.DELIVERED;
        int activeLeg = isPostPickup ? 2 : 1;

        RouteLegDto leg1;
        RouteLegDto leg2;

        if (isCompleted) {
            evictDeliveryCache(delivery.getId());
            leg1 = buildStaticLeg(1, "LEG 1: TO DONOR PICKUP", "COMPLETED",
                    driverLat, driverLng, pickupLat, pickupLng, "Donor Pickup", pickupAddress,
                    "DELIVERY_COMPLETED", "Pickup completed");
            leg2 = buildStaticLeg(2, "LEG 2: TO VERIFIED NGO", "COMPLETED",
                    pickupLat, pickupLng, ngoLat, ngoLng, ngoName, ngoAddress,
                    "DELIVERY_COMPLETED", "Delivery completed");
        } else if (!isPostPickup) {
            // Leg 1 is ACTIVE: Driver -> Donor Pickup
            if (!hasDriverGps) {
                leg1 = buildStaticLeg(1, "LEG 1: TO DONOR PICKUP", "WAITING_GPS",
                        null, null, pickupLat, pickupLng, "Donor Pickup", pickupAddress,
                        "DRIVER_OFFLINE", "Waiting for driver GPS location...");
            } else if (!hasPickup) {
                leg1 = buildStaticLeg(1, "LEG 1: TO DONOR PICKUP", "UNAVAILABLE",
                        driverLat, driverLng, null, null, "Donor Pickup", pickupAddress,
                        "MISSING_COORDINATES", "Donor pickup coordinates are unavailable for routing.");
            } else {
                String leg1Key = delivery.getId() + ":leg1:active";
                leg1 = getOrFetchLeg(leg1Key, CACHE_TTL_MS, true, delivery.getStatus().name(),
                        1, "LEG 1: TO DONOR PICKUP", "ACTIVE",
                        driverLat, driverLng, pickupLat, pickupLng, "Donor Pickup", pickupAddress);
            }

            // Leg 2 is UPCOMING: Donor Pickup -> Verified NGO
            if (!hasPickup || !hasNgo) {
                leg2 = buildStaticLeg(2, "LEG 2: TO VERIFIED NGO", "UNAVAILABLE",
                        pickupLat, pickupLng, ngoLat, ngoLng, ngoName, ngoAddress,
                        "MISSING_COORDINATES", "Pickup or NGO coordinates are unavailable for Leg 2 routing.");
            } else {
                String leg2Key = delivery.getId() + ":leg2:upcoming";
                leg2 = getOrFetchLeg(leg2Key, STATIC_LEG_CACHE_TTL_MS, false, delivery.getStatus().name(),
                        2, "LEG 2: TO VERIFIED NGO", "UPCOMING",
                        pickupLat, pickupLng, ngoLat, ngoLng, ngoName, ngoAddress);
            }
        } else {
            // Post-pickup: Leg 1 is COMPLETED, Leg 2 is ACTIVE (Driver -> Verified NGO)
            leg1 = buildStaticLeg(1, "LEG 1: TO DONOR PICKUP", "COMPLETED",
                    pickupLat, pickupLng, pickupLat, pickupLng, "Donor Pickup", pickupAddress,
                    "DELIVERY_COMPLETED", "Donor pickup completed");
            leg1.setRoadDistanceKm(0.0);
            leg1.setRoadDistanceMeters(0.0);
            leg1.setDurationMinutes(0);
            leg1.setDurationSeconds(0);

            if (!hasDriverGps) {
                leg2 = buildStaticLeg(2, "LEG 2: TO VERIFIED NGO", "WAITING_GPS",
                        null, null, ngoLat, ngoLng, ngoName, ngoAddress,
                        "DRIVER_OFFLINE", "Waiting for driver GPS location...");
            } else if (!hasNgo) {
                leg2 = buildStaticLeg(2, "LEG 2: TO VERIFIED NGO", "UNAVAILABLE",
                        driverLat, driverLng, null, null, ngoName, ngoAddress,
                        "MISSING_COORDINATES", "Verified NGO coordinates are unavailable for routing.");
            } else {
                String leg2Key = delivery.getId() + ":leg2:active";
                leg2 = getOrFetchLeg(leg2Key, CACHE_TTL_MS, true, delivery.getStatus().name(),
                        2, "LEG 2: TO VERIFIED NGO", "ACTIVE",
                        driverLat, driverLng, ngoLat, ngoLng, ngoName, ngoAddress);
            }
        }

        // Combine numbered turn-by-turn steps across legs (active leg first or sequential Leg 1 -> Leg 2)
        List<RouteStepDto> combinedSteps = new ArrayList<>();
        int stepCounter = 1;
        if (!isPostPickup && leg1.getSteps() != null) {
            for (RouteStepDto s : leg1.getSteps()) {
                combinedSteps.add(copyWithStepNumber(s, stepCounter++));
            }
        }
        if (leg2.getSteps() != null) {
            for (RouteStepDto s : leg2.getSteps()) {
                combinedSteps.add(copyWithStepNumber(s, stepCounter++));
            }
        }

        Double totalDist = sumNullableDoubles(leg1.getRoadDistanceKm(), leg2.getRoadDistanceKm());
        Integer totalDur = sumNullableInts(leg1.getDurationMinutes(), leg2.getDurationMinutes());
        Double remainingDist = isCompleted ? Double.valueOf(0.0) : (isPostPickup ? leg2.getRoadDistanceKm() : totalDist);
        Integer remainingDur = isCompleted ? Integer.valueOf(0) : (isPostPickup ? leg2.getDurationMinutes() : totalDur);

        String overallProvider = determineOverallProvider(leg1.getProvider(), leg2.getProvider());

        return TwoLegNavigationDto.builder()
                .deliveryId(delivery.getId())
                .donationId(donation.getId())
                .deliveryStatus(delivery.getStatus().name())
                .donationStatus(donation.getStatus().name())
                .activeLeg(activeLeg)
                .leg1Completed(isPostPickup)
                .driverLat(driverLat)
                .driverLng(driverLng)
                .driverLastLocationAt(delivery.getLastLocationAt())
                .staleGps(staleGps)
                .pickupAddress(pickupAddress)
                .pickupLat(pickupLat)
                .pickupLng(pickupLng)
                .ngoName(ngoName)
                .ngoAddress(ngoAddress)
                .ngoLat(ngoLat)
                .ngoLng(ngoLng)
                .totalDistanceKm(totalDist != null ? Math.round(totalDist * 10.0) / 10.0 : null)
                .totalDurationMinutes(totalDur)
                .remainingDistanceKm(remainingDist != null ? Math.round(remainingDist * 10.0) / 10.0 : null)
                .remainingDurationMinutes(remainingDur)
                .calculatedAt(now)
                .trafficAware(false)
                .provider(overallProvider)
                .leg1(leg1)
                .leg2(leg2)
                .steps(combinedSteps)
                .build();
    }

    private RouteLegDto getOrFetchLeg(
            String cacheKey,
            long ttlMs,
            boolean checkOriginDrift,
            String deliveryStatus,
            int legNumber,
            String label,
            String legStatus,
            Double originLat,
            Double originLng,
            Double destLat,
            Double destLng,
            String destinationName,
            String destinationAddress
    ) {
        CachedRouteLeg cached = legCache.get(cacheKey);
        long nowMs = System.currentTimeMillis();
        if (isCachedLegValid(cached, nowMs, ttlMs, checkOriginDrift, deliveryStatus, originLat, originLng, destLat, destLng)) {
            return cached.dto;
        }

        Object lock = keyLocks.computeIfAbsent(cacheKey, k -> new Object());
        synchronized (lock) {
            cached = legCache.get(cacheKey);
            nowMs = System.currentTimeMillis();
            if (isCachedLegValid(cached, nowMs, ttlMs, checkOriginDrift, deliveryStatus, originLat, originLng, destLat, destLng)) {
                return cached.dto;
            }

            RouteLegDto fetched = fetchOsrmLegWithSteps(
                    legNumber, label, legStatus,
                    originLat, originLng, destLat, destLng,
                    destinationName, destinationAddress
            );

            legCache.put(cacheKey, new CachedRouteLeg(
                    fetched, nowMs, originLat, originLng, destLat, destLng, deliveryStatus
            ));
            return fetched;
        }
    }

    private boolean isCachedLegValid(
            CachedRouteLeg cached,
            long nowMs,
            long ttlMs,
            boolean checkOriginDrift,
            String deliveryStatus,
            double originLat,
            double originLng,
            double destLat,
            double destLng
    ) {
        if (cached == null) return false;
        if ((nowMs - cached.cachedAtEpochMs) >= ttlMs) return false;
        if (!deliveryStatus.equals(cached.deliveryStatus)) return false;
        double destDrift = calculateHaversineDistanceMeters(destLat, destLng, cached.destLat, cached.destLng);
        if (destDrift >= MAX_CACHE_DRIFT_METERS) return false;
        double originDrift = calculateHaversineDistanceMeters(originLat, originLng, cached.originLat, cached.originLng);
        return originDrift < MAX_CACHE_DRIFT_METERS;
    }

    private RouteLegDto fetchOsrmLegWithSteps(
            int legNumber,
            String label,
            String legStatus,
            Double originLat,
            Double originLng,
            Double destLat,
            Double destLng,
            String destinationName,
            String destinationAddress
    ) {
        String url = String.format(
                Locale.US,
                "https://router.project-osrm.org/route/v1/driving/%.6f,%.6f;%.6f,%.6f?overview=full&geometries=geojson&steps=true",
                originLng, originLat, destLng, destLat
        );

        try {
            HttpHeaders headers = new HttpHeaders();
            headers.set("User-Agent", "DonateConnectApp/1.0 (delivery-tracking@donateconnect.org)");
            headers.set("Accept", MediaType.APPLICATION_JSON_VALUE);
            HttpEntity<Void> entity = new HttpEntity<>(headers);

            ResponseEntity<String> response = restTemplate.exchange(url, HttpMethod.GET, entity, String.class);

            if (response.getStatusCode().is2xxSuccessful() && response.getBody() != null) {
                JsonNode root = objectMapper.readTree(response.getBody());
                if ("Ok".equalsIgnoreCase(root.path("code").asText())
                        && root.has("routes") && root.get("routes").isArray() && !root.get("routes").isEmpty()) {
                    JsonNode route = root.get("routes").get(0);
                    double distanceMeters = route.path("distance").asDouble();
                    double durationSecondsRaw = route.path("duration").asDouble();
                    double roadDistanceKm = Math.round((distanceMeters / 1000.0) * 10.0) / 10.0;
                    int durationSeconds = (int) Math.round(durationSecondsRaw);
                    int durationMinutes = Math.max(1, (int) Math.round(durationSeconds / 60.0));

                    List<List<Double>> coords = new ArrayList<>();
                    JsonNode coordsNode = route.path("geometry").path("coordinates");
                    if (coordsNode.isArray()) {
                        for (JsonNode pt : coordsNode) {
                            if (pt.isArray() && pt.size() >= 2) {
                                coords.add(List.of(pt.get(1).asDouble(), pt.get(0).asDouble()));
                            }
                        }
                    }

                    List<RouteStepDto> steps = new ArrayList<>();
                    JsonNode legsNode = route.path("legs");
                    if (legsNode.isArray() && !legsNode.isEmpty()) {
                        JsonNode stepsNode = legsNode.get(0).path("steps");
                        if (stepsNode.isArray()) {
                            int idx = 1;
                            for (JsonNode step : stepsNode) {
                                JsonNode maneuver = step.path("maneuver");
                                String type = maneuver.path("type").asText("continue");
                                String modifier = maneuver.path("modifier").asText("");
                                String name = step.path("name").asText("");
                                int exit = maneuver.has("exit") ? maneuver.path("exit").asInt(-1) : -1;
                                double stepDist = step.path("distance").asDouble(0.0);
                                double stepDur = step.path("duration").asDouble(0.0);
                                Double sLat = null;
                                Double sLng = null;
                                JsonNode locNode = maneuver.path("location");
                                if (locNode.isArray() && locNode.size() >= 2) {
                                    sLng = locNode.get(0).asDouble();
                                    sLat = locNode.get(1).asDouble();
                                }
                                String instruction = formatManeuverInstruction(type, modifier, name, exit, destinationName);
                                steps.add(RouteStepDto.builder()
                                        .stepNumber(idx++)
                                        .leg(legNumber)
                                        .instruction(instruction)
                                        .maneuverType(type)
                                        .maneuverModifier(modifier.isEmpty() ? null : modifier)
                                        .streetName(name.isEmpty() ? null : name)
                                        .distanceMeters(Math.round(stepDist * 10.0) / 10.0)
                                        .durationSeconds(Math.round(stepDur * 10.0) / 10.0)
                                        .lat(sLat)
                                        .lng(sLng)
                                        .build());
                            }
                        }
                    }

                    return RouteLegDto.builder()
                            .legNumber(legNumber)
                            .label(label)
                            .legStatus(legStatus)
                            .originLat(originLat)
                            .originLng(originLng)
                            .destinationLat(destLat)
                            .destinationLng(destLng)
                            .destinationName(destinationName)
                            .destinationAddress(destinationAddress)
                            .roadDistanceKm(roadDistanceKm)
                            .roadDistanceMeters(distanceMeters)
                            .durationMinutes(durationMinutes)
                            .durationSeconds(durationSeconds)
                            .provider("OSRM")
                            .routingStatus("SUCCESS")
                            .statusMessage("Route calculated via OpenStreetMap road routing.")
                            .routeCoordinates(coords)
                            .steps(steps)
                            .build();
                }
            }
        } catch (Exception ex) {
            log.warn("[RoutingService] OSRM 2-leg request failed for leg {}: {}", legNumber, ex.getMessage());
        }

        // Resilient fallback: approximate circuity distance without fabricating ETA or fake turn steps
        double straightKm = calculateHaversineDistanceKm(originLat, originLng, destLat, destLng);
        double estKm = Math.round((straightKm * 1.3) * 10.0) / 10.0;
        return RouteLegDto.builder()
                .legNumber(legNumber)
                .label(label)
                .legStatus(legStatus)
                .originLat(originLat)
                .originLng(originLng)
                .destinationLat(destLat)
                .destinationLng(destLng)
                .destinationName(destinationName)
                .destinationAddress(destinationAddress)
                .roadDistanceKm(estKm)
                .roadDistanceMeters(estKm * 1000.0)
                .durationMinutes(null)
                .durationSeconds(null)
                .provider("ESTIMATED_FALLBACK")
                .routingStatus("FALLBACK_ESTIMATE")
                .statusMessage("Road routing service is currently unavailable. Displaying approximate distance; turn-by-turn guidance and ETA are unavailable.")
                .routeCoordinates(List.of(List.of(originLat, originLng), List.of(destLat, destLng)))
                .steps(Collections.emptyList())
                .build();
    }

    private RouteLegDto buildStaticLeg(
            int legNumber,
            String label,
            String legStatus,
            Double originLat,
            Double originLng,
            Double destLat,
            Double destLng,
            String destinationName,
            String destinationAddress,
            String routingStatus,
            String statusMessage
    ) {
        return RouteLegDto.builder()
                .legNumber(legNumber)
                .label(label)
                .legStatus(legStatus)
                .originLat(originLat)
                .originLng(originLng)
                .destinationLat(destLat)
                .destinationLng(destLng)
                .destinationName(destinationName)
                .destinationAddress(destinationAddress)
                .provider("NONE")
                .routingStatus(routingStatus)
                .statusMessage(statusMessage)
                .routeCoordinates(Collections.emptyList())
                .steps(Collections.emptyList())
                .build();
    }

    private RouteStepDto copyWithStepNumber(RouteStepDto s, int stepNumber) {
        return RouteStepDto.builder()
                .stepNumber(stepNumber)
                .leg(s.getLeg())
                .instruction(s.getInstruction())
                .maneuverType(s.getManeuverType())
                .maneuverModifier(s.getManeuverModifier())
                .streetName(s.getStreetName())
                .distanceMeters(s.getDistanceMeters())
                .durationSeconds(s.getDurationSeconds())
                .lat(s.getLat())
                .lng(s.getLng())
                .build();
    }

    private String formatManeuverInstruction(String type, String modifier, String streetName, int exit, String destinationName) {
        String road = (streetName != null && !streetName.isBlank()) ? " onto " + streetName : "";
        String onRoad = (streetName != null && !streetName.isBlank()) ? " on " + streetName : "";
        String mod = (modifier != null && !modifier.isBlank()) ? modifier.replace("-", " ") : "";

        return switch (type.toLowerCase(Locale.US)) {
            case "depart" -> mod.isEmpty() ? "Start" + onRoad : "Head " + mod + onRoad;
            case "arrive" -> "Arrive at " + (destinationName != null && !destinationName.isBlank() ? destinationName : "destination");
            case "turn" -> (mod.isEmpty() ? "Turn" : "Turn " + mod) + road;
            case "new name" -> "Continue" + road;
            case "continue" -> (mod.isEmpty() ? "Continue" : "Continue " + mod) + onRoad;
            case "merge" -> (mod.isEmpty() ? "Merge" : "Merge " + mod) + road;
            case "on ramp" -> (mod.isEmpty() ? "Take the ramp" : "Take the ramp " + mod) + road;
            case "off ramp" -> (mod.isEmpty() ? "Take the exit" : "Take the exit " + mod) + road;
            case "fork" -> (mod.isEmpty() ? "Keep at the fork" : "Keep " + mod + " at the fork") + road;
            case "end of road" -> (mod.isEmpty() ? "At the end of the road, turn" : "Turn " + mod) + road;
            case "roundabout", "rotary" -> exit > 0
                    ? "At the roundabout, take exit " + exit + road
                    : "Enter the roundabout" + road;
            case "roundabout turn" -> (mod.isEmpty() ? "At the roundabout, turn" : "At the roundabout, turn " + mod) + road;
            case "exit roundabout", "exit rotary" -> "Exit the roundabout" + road;
            default -> (mod.isEmpty() ? "Continue" : "Continue " + mod) + onRoad;
        };
    }

    private boolean isPostPickupStage(Delivery delivery, Donation donation) {
        return delivery.getStatus() == DeliveryStatus.PICKED_UP
                || delivery.getStatus() == DeliveryStatus.EN_ROUTE_TO_NGO
                || delivery.getStatus() == DeliveryStatus.ARRIVED_AT_NGO
                || donation.getStatus() == DonationStatus.PICKED_UP;
    }

    private void validateNavigationAuthorization(Delivery delivery, UUID requestingUserId, String userRole) {
        if ("ROLE_ADMIN".equals(userRole)) {
            return;
        }
        UUID volunteerId = delivery.getVolunteer() != null ? delivery.getVolunteer().getId() : null;
        if (!"ROLE_VOLUNTEER".equals(userRole) || volunteerId == null || !requestingUserId.equals(volunteerId)) {
            throw new AccessDeniedException("Turn-by-turn navigation is restricted to the assigned delivery partner.");
        }
    }

    private Double sumNullableDoubles(Double a, Double b) {
        if (a == null && b == null) return null;
        return (a != null ? a : 0.0) + (b != null ? b : 0.0);
    }

    private Integer sumNullableInts(Integer a, Integer b) {
        if (a == null && b == null) return null;
        return (a != null ? a : 0) + (b != null ? b : 0);
    }

    private String determineOverallProvider(String p1, String p2) {
        if ("OSRM".equals(p1) || "OSRM".equals(p2)) return "OSRM";
        if ("ESTIMATED_FALLBACK".equals(p1) || "ESTIMATED_FALLBACK".equals(p2)) return "ESTIMATED_FALLBACK";
        return "NONE";
    }

    private void evictDeliveryCache(UUID deliveryId) {
        if (deliveryId == null) return;
        String prefix = deliveryId.toString() + ":";
        etaCache.keySet().removeIf(k -> k.startsWith(prefix));
        legCache.keySet().removeIf(k -> k.startsWith(prefix));
        keyLocks.keySet().removeIf(k -> k.startsWith(prefix));
    }

    private RouteEtaDto fetchOsrmRoute(
            UUID deliveryId,
            UUID donationId,
            String deliveryStatus,
            String destinationType,
            String destinationAddress,
            Double originLat,
            Double originLng,
            LocalDateTime driverLastLocationAt,
            boolean staleGps,
            Double destLat,
            Double destLng,
            LocalDateTime now
    ) {
        String url = String.format(
                Locale.US,
                "https://router.project-osrm.org/route/v1/driving/%.6f,%.6f;%.6f,%.6f?overview=full&geometries=geojson",
                originLng, originLat, destLng, destLat
        );

        try {
            HttpHeaders headers = new HttpHeaders();
            headers.set("User-Agent", "DonateConnectApp/1.0 (delivery-tracking@donateconnect.org)");
            headers.set("Accept", MediaType.APPLICATION_JSON_VALUE);
            HttpEntity<Void> entity = new HttpEntity<>(headers);

            ResponseEntity<String> response = restTemplate.exchange(url, HttpMethod.GET, entity, String.class);

            if (response.getStatusCode().is2xxSuccessful() && response.getBody() != null) {
                JsonNode root = objectMapper.readTree(response.getBody());
                String code = root.path("code").asText();

                if ("Ok".equalsIgnoreCase(code) && root.has("routes") && root.get("routes").isArray() && !root.get("routes").isEmpty()) {
                    JsonNode route = root.get("routes").get(0);
                    double distanceMeters = route.path("distance").asDouble();
                    double durationSecondsRaw = route.path("duration").asDouble();

                    double roadDistanceKm = Math.round((distanceMeters / 1000.0) * 10.0) / 10.0;
                    int durationSeconds = (int) Math.round(durationSecondsRaw);
                    int durationMinutes = Math.max(1, (int) Math.round(durationSeconds / 60.0));

                    List<List<Double>> routeCoordinates = new ArrayList<>();
                    JsonNode coordinatesNode = route.path("geometry").path("coordinates");
                    if (coordinatesNode.isArray()) {
                        for (JsonNode point : coordinatesNode) {
                            if (point.isArray() && point.size() >= 2) {
                                double pLng = point.get(0).asDouble();
                                double pLat = point.get(1).asDouble();
                                routeCoordinates.add(List.of(pLat, pLng)); // [lat, lng] for Leaflet
                            }
                        }
                    }

                    return RouteEtaDto.builder()
                            .deliveryId(deliveryId)
                            .donationId(donationId)
                            .deliveryStatus(deliveryStatus)
                            .destinationType(destinationType)
                            .destinationAddress(destinationAddress)
                            .originLat(originLat)
                            .originLng(originLng)
                            .driverLastLocationAt(driverLastLocationAt)
                            .staleGps(staleGps)
                            .destinationLat(destLat)
                            .destinationLng(destLng)
                            .roadDistanceKm(roadDistanceKm)
                            .roadDistanceMeters(distanceMeters)
                            .durationMinutes(durationMinutes)
                            .durationSeconds(durationSeconds)
                            .calculatedAt(now)
                            .trafficAware(false) // OSRM public server does NOT provide live traffic
                            .provider("OSRM")
                            .routingStatus("SUCCESS")
                            .statusMessage("Route calculated via OpenStreetMap road routing.")
                            .routeCoordinates(routeCoordinates)
                            .build();
                }
            }
        } catch (Exception ex) {
            log.warn("[RoutingService] OSRM route request failed for delivery {}: {}", deliveryId, ex.getMessage());
        }

        // Resilient Fallback: Haversine straight-line * 1.3 urban circuity factor
        return calculateFallbackRoute(
                deliveryId,
                donationId,
                deliveryStatus,
                destinationType,
                destinationAddress,
                originLat,
                originLng,
                driverLastLocationAt,
                staleGps,
                destLat,
                destLng,
                now
        );
    }

    private RouteEtaDto calculateFallbackRoute(
            UUID deliveryId,
            UUID donationId,
            String deliveryStatus,
            String destinationType,
            String destinationAddress,
            Double originLat,
            Double originLng,
            LocalDateTime driverLastLocationAt,
            boolean staleGps,
            Double destLat,
            Double destLng,
            LocalDateTime now
    ) {
        double straightDistanceKm = calculateHaversineDistanceKm(originLat, originLng, destLat, destLng);
        // Multiply by 1.3 to account for standard urban road network circuity
        double estimatedRoadDistanceKm = Math.round((straightDistanceKm * 1.3) * 10.0) / 10.0;
        double estimatedRoadDistanceMeters = estimatedRoadDistanceKm * 1000.0;

        List<List<Double>> straightPolyline = List.of(
                List.of(originLat, originLng),
                List.of(destLat, destLng)
        );

        return RouteEtaDto.builder()
                .deliveryId(deliveryId)
                .donationId(donationId)
                .deliveryStatus(deliveryStatus)
                .destinationType(destinationType)
                .destinationAddress(destinationAddress)
                .originLat(originLat)
                .originLng(originLng)
                .driverLastLocationAt(driverLastLocationAt)
                .staleGps(staleGps)
                .destinationLat(destLat)
                .destinationLng(destLng)
                .roadDistanceKm(estimatedRoadDistanceKm)
                .roadDistanceMeters(estimatedRoadDistanceMeters)
                .durationMinutes(null)
                .durationSeconds(null)
                .calculatedAt(now)
                .trafficAware(false)
                .provider("ESTIMATED_FALLBACK")
                .routingStatus("FALLBACK_ESTIMATE")
                .statusMessage("Road routing service is currently unavailable. Displaying approximate straight-line circuity distance; driving ETA is unavailable.")
                .routeCoordinates(straightPolyline)
                .build();
    }

    private RouteEtaDto copyWithFreshMetadata(RouteEtaDto source, Double currentOriginLat, Double currentOriginLng, LocalDateTime driverLastLocationAt, boolean staleGps) {
        return RouteEtaDto.builder()
                .deliveryId(source.getDeliveryId())
                .donationId(source.getDonationId())
                .deliveryStatus(source.getDeliveryStatus())
                .destinationType(source.getDestinationType())
                .destinationAddress(source.getDestinationAddress())
                .originLat(currentOriginLat != null ? currentOriginLat : source.getOriginLat())
                .originLng(currentOriginLng != null ? currentOriginLng : source.getOriginLng())
                .driverLastLocationAt(driverLastLocationAt)
                .staleGps(staleGps)
                .destinationLat(source.getDestinationLat())
                .destinationLng(source.getDestinationLng())
                .roadDistanceKm(source.getRoadDistanceKm())
                .roadDistanceMeters(source.getRoadDistanceMeters())
                .durationMinutes(source.getDurationMinutes())
                .durationSeconds(source.getDurationSeconds())
                .calculatedAt(source.getCalculatedAt())
                .trafficAware(source.isTrafficAware())
                .provider(source.getProvider())
                .routingStatus(source.getRoutingStatus())
                .statusMessage(source.getStatusMessage())
                .routeCoordinates(source.getRouteCoordinates())
                .build();
    }

    private void validateAuthorization(Delivery delivery, UUID requestingUserId, String userRole) {
        if ("ROLE_ADMIN".equals(userRole)) {
            return;
        }

        UUID donorId = delivery.getDonation().getDonor() != null ? delivery.getDonation().getDonor().getId() : null;
        UUID ngoId = delivery.getDonation().getNgo() != null && delivery.getDonation().getNgo().getUser() != null
                ? delivery.getDonation().getNgo().getUser().getId()
                : null;
        UUID volunteerId = delivery.getVolunteer() != null ? delivery.getVolunteer().getId() : null;

        if (!requestingUserId.equals(donorId) && !requestingUserId.equals(ngoId) && !requestingUserId.equals(volunteerId)) {
            throw new AccessDeniedException("You are not authorized to view route ETA for this delivery.");
        }
    }

    private boolean isGpsStale(LocalDateTime lastLocationAt, LocalDateTime now) {
        if (lastLocationAt == null) return true;
        try {
            long diffSec = Duration.between(lastLocationAt, now).getSeconds();
            return diffSec > 60;
        } catch (Exception e) {
            return true;
        }
    }

    private boolean isValidCoordinate(Double lat, Double lon) {
        return lat != null && lon != null
                && !lat.isNaN() && !lat.isInfinite()
                && !lon.isNaN() && !lon.isInfinite()
                && lat >= -90.0 && lat <= 90.0
                && lon >= -180.0 && lon <= 180.0
                && !(Math.abs(lat) < 1e-6 && Math.abs(lon) < 1e-6);
    }

    private double calculateHaversineDistanceMeters(double lat1, double lon1, double lat2, double lon2) {
        return calculateHaversineDistanceKm(lat1, lon1, lat2, lon2) * 1000.0;
    }

    private double calculateHaversineDistanceKm(double lat1, double lon1, double lat2, double lon2) {
        final int R = 6371; // Radius of the Earth in km
        double latDistance = Math.toRadians(lat2 - lat1);
        double lonDistance = Math.toRadians(lon2 - lon1);
        double a = Math.sin(latDistance / 2) * Math.sin(latDistance / 2)
                + Math.cos(Math.toRadians(lat1)) * Math.cos(Math.toRadians(lat2))
                * Math.sin(lonDistance / 2) * Math.sin(lonDistance / 2);
        double c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        return R * c;
    }

    // Cache entry holder
    static class CachedRouteEta {
        final RouteEtaDto dto;
        final long cachedAtEpochMs;
        final double originLat;
        final double originLng;
        final String deliveryStatus;

        CachedRouteEta(RouteEtaDto dto, long cachedAtEpochMs, double originLat, double originLng, String deliveryStatus) {
            this.dto = dto;
            this.cachedAtEpochMs = cachedAtEpochMs;
            this.originLat = originLat;
            this.originLng = originLng;
            this.deliveryStatus = deliveryStatus;
        }
    }

    static class CachedRouteLeg {
        final RouteLegDto dto;
        final long cachedAtEpochMs;
        final double originLat;
        final double originLng;
        final double destLat;
        final double destLng;
        final String deliveryStatus;

        CachedRouteLeg(RouteLegDto dto, long cachedAtEpochMs, double originLat, double originLng, double destLat, double destLng, String deliveryStatus) {
            this.dto = dto;
            this.cachedAtEpochMs = cachedAtEpochMs;
            this.originLat = originLat;
            this.originLng = originLng;
            this.destLat = destLat;
            this.destLng = destLng;
            this.deliveryStatus = deliveryStatus;
        }
    }
}

