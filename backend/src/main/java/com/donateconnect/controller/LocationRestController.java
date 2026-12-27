package com.donateconnect.controller;

import com.donateconnect.dto.ApiResponse;
import com.donateconnect.dto.LocationUpdateDto;
import com.donateconnect.dto.RouteEtaDto;
import com.donateconnect.dto.TwoLegNavigationDto;
import com.donateconnect.entity.Delivery;
import com.donateconnect.entity.User;
import com.donateconnect.exception.ResourceNotFoundException;
import com.donateconnect.repository.DeliveryRepository;
import com.donateconnect.repository.UserRepository;
import com.donateconnect.service.RoutingService;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.Authentication;
import org.springframework.lang.NonNull;
import org.springframework.web.bind.annotation.*;

import java.util.UUID;

@RestController
@RequestMapping("/api/deliveries")
public class LocationRestController {

    private final DeliveryRepository deliveryRepository;
    private final SimpMessagingTemplate messagingTemplate;
    private final UserRepository userRepository;
    private final RoutingService routingService;

    public LocationRestController(
            DeliveryRepository deliveryRepository,
            SimpMessagingTemplate messagingTemplate,
            UserRepository userRepository,
            RoutingService routingService
    ) {
        this.deliveryRepository = deliveryRepository;
        this.messagingTemplate = messagingTemplate;
        this.userRepository = userRepository;
        this.routingService = routingService;
    }

    @PostMapping("/{id}/location")
    @PreAuthorize("hasRole('VOLUNTEER')")
    @org.springframework.transaction.annotation.Transactional
    public ResponseEntity<ApiResponse<Void>> updateLocationRest(
            Authentication authentication,
            @PathVariable @NonNull UUID id,
            @Valid @RequestBody LocationUpdateDto location
    ) {
        UUID volunteerId = getUserIdFromAuth(authentication);
        Delivery delivery = deliveryRepository.findById(id)
                .or(() -> deliveryRepository.findByDonationId(id))
                .orElseThrow(() -> new ResourceNotFoundException("Delivery not found"));
        
        if (delivery.getVolunteer() == null || !delivery.getVolunteer().getId().equals(volunteerId)) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN).build();
        }

        // Coordinate sanity check: reject (0,0), NaN, Infinite, or out-of-range coordinates
        if (location.getLat() == null || location.getLng() == null ||
            (Math.abs(location.getLat()) < 1e-6 && Math.abs(location.getLng()) < 1e-6) ||
            location.getLat().isNaN() || location.getLng().isNaN() ||
            location.getLat().isInfinite() || location.getLng().isInfinite() ||
            location.getLat() < -90.0 || location.getLat() > 90.0 ||
            location.getLng() < -180.0 || location.getLng() > 180.0) {
            return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                    .body(ApiResponse.error("Invalid GPS coordinates"));
        }

        // Active Delivery Check: Stop tracking location outside active delivery
        if (delivery.getStatus() == com.donateconnect.entity.DeliveryStatus.DELIVERED ||
            delivery.getDonation().getStatus() == com.donateconnect.entity.DonationStatus.DELIVERED ||
            delivery.getDonation().getStatus() == com.donateconnect.entity.DonationStatus.REJECTED) {
            return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                    .body(ApiResponse.error("Location updates are disabled for completed or cancelled deliveries"));
        }

        // Rate Limiting Check: Max 1 ping per 1 seconds (1000 ms)
        if (delivery.getLastLocationAt() != null) {
            long diffMs = java.time.Duration.between(delivery.getLastLocationAt(), java.time.LocalDateTime.now()).toMillis();
            if (diffMs >= 0 && diffMs < 1000) {
                return ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS)
                        .body(ApiResponse.error("Rate limit exceeded: Location updates are limited to once every 1 second"));
            }
        }

        location.setDeliveryId(delivery.getId());
        location.setDeliveryStatus(delivery.getStatus().name());
        location.setDonationStatus(delivery.getDonation().getStatus().name());
        deliveryRepository.updateLocation(delivery.getId(), location.getLat(), location.getLng(), java.time.LocalDateTime.now());

        messagingTemplate.convertAndSend("/topic/donation/" + delivery.getDonation().getId(), location);

        return ResponseEntity.ok(ApiResponse.success("Location updated successfully", null));
    }

    @GetMapping("/donations/{id}/location")
    @PreAuthorize("hasAnyRole('DONOR', 'NGO', 'ADMIN', 'VOLUNTEER')")
    public ResponseEntity<ApiResponse<LocationUpdateDto>> getLocationRest(
            Authentication authentication,
            @PathVariable("id") UUID donationId
    ) {
        UUID userId = getUserIdFromAuth(authentication);
        Delivery delivery = deliveryRepository.findByDonationId(donationId)
                .orElseThrow(() -> new ResourceNotFoundException("Delivery not found for donation"));
        
        String role = authentication.getAuthorities().iterator().next().getAuthority();
        
        if (!role.equals("ROLE_ADMIN")) {
            UUID donorId = delivery.getDonation().getDonor() != null ? delivery.getDonation().getDonor().getId() : null;
            UUID ngoId = delivery.getDonation().getNgo() != null && delivery.getDonation().getNgo().getUser() != null ? delivery.getDonation().getNgo().getUser().getId() : null;
            UUID volunteerId = delivery.getVolunteer() != null ? delivery.getVolunteer().getId() : null;
            if (!userId.equals(donorId) && !userId.equals(ngoId) && !userId.equals(volunteerId)) {
                return ResponseEntity.status(HttpStatus.FORBIDDEN).build();
            }
        }

        // Active Delivery Check: Do not leak location for completed or cancelled deliveries
        if (delivery.getStatus() == com.donateconnect.entity.DeliveryStatus.DELIVERED ||
            delivery.getDonation().getStatus() == com.donateconnect.entity.DonationStatus.DELIVERED ||
            delivery.getDonation().getStatus() == com.donateconnect.entity.DonationStatus.REJECTED) {
            return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                    .body(ApiResponse.error("Live tracking is closed. This delivery is completed or cancelled."));
        }

        LocationUpdateDto dto = new LocationUpdateDto();
        dto.setDeliveryId(delivery.getId());
        dto.setLat(delivery.getLastLat());
        dto.setLng(delivery.getLastLng());
        dto.setTimestamp(delivery.getLastLocationAt());
        dto.setDeliveryStatus(delivery.getStatus().name());
        dto.setDonationStatus(delivery.getDonation().getStatus().name());

        return ResponseEntity.ok(ApiResponse.success("Fetched latest location", dto));
    }

    @GetMapping("/donations/{id}/route-eta")
    @PreAuthorize("hasAnyRole('DONOR', 'NGO', 'ADMIN', 'VOLUNTEER')")
    public ResponseEntity<ApiResponse<RouteEtaDto>> getDeliveryRouteEta(
            Authentication authentication,
            @PathVariable("id") UUID donationId
    ) {
        UUID userId = getUserIdFromAuth(authentication);
        String role = authentication.getAuthorities().iterator().next().getAuthority();
        RouteEtaDto routeEta = routingService.calculateDeliveryRouteEta(donationId, userId, role);
        return ResponseEntity.ok(ApiResponse.success("Fetched delivery route ETA", routeEta));
    }

    @GetMapping("/donations/{id}/navigation")
    @PreAuthorize("hasAnyRole('VOLUNTEER', 'ADMIN')")
    public ResponseEntity<ApiResponse<TwoLegNavigationDto>> getTwoLegNavigation(
            Authentication authentication,
            @PathVariable("id") UUID donationId
    ) {
        UUID userId = getUserIdFromAuth(authentication);
        String role = authentication.getAuthorities().iterator().next().getAuthority();
        TwoLegNavigationDto navigation = routingService.calculateTwoLegNavigation(donationId, userId, role);
        return ResponseEntity.ok(ApiResponse.success("Fetched two-leg navigation route", navigation));
    }

    private UUID getUserIdFromAuth(Authentication authentication) {
        User user = userRepository.findByEmail(authentication.getName())
                .orElseThrow(() -> new ResourceNotFoundException("Authenticated user profile not found"));
        return user.getId();
    }
}
