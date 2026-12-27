package com.donateconnect.service;

import com.donateconnect.dto.RouteEtaDto;
import com.donateconnect.dto.TwoLegNavigationDto;

import java.util.UUID;

public interface RoutingService {
    /**
     * Calculates the authoritative road distance and duration (ETA) for an active delivery.
     *
     * @param donationId        The ID of the donation associated with the delivery.
     * @param requestingUserId  The authenticated user requesting the ETA.
     * @param userRole          The role of the requesting user (e.g. ROLE_DONOR, ROLE_NGO, ROLE_ADMIN, ROLE_VOLUNTEER).
     * @return Authoritative RouteEtaDto containing road distance, duration, destination stage, and polyline coordinates.
     */
    RouteEtaDto calculateDeliveryRouteEta(UUID donationId, UUID requestingUserId, String userRole);

    /**
     * Calculates the full two-leg navigation route (Driver -> Donor Pickup -> Verified NGO)
     * with OSRM turn-by-turn maneuver instructions.
     * Strictly restricted to the assigned delivery partner (ROLE_VOLUNTEER) or ROLE_ADMIN.
     *
     * @param donationId        The ID of the donation associated with the delivery.
     * @param requestingUserId  The authenticated user requesting navigation.
     * @param userRole          The role of the requesting user.
     * @return TwoLegNavigationDto containing both legs, route polylines, distances, ETAs, and turn-by-turn steps.
     */
    TwoLegNavigationDto calculateTwoLegNavigation(UUID donationId, UUID requestingUserId, String userRole);
}

