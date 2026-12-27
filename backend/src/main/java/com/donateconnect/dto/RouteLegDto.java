package com.donateconnect.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.List;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class RouteLegDto {
    private int legNumber; // 1 or 2
    private String label; // "LEG 1: TO DONOR PICKUP" or "LEG 2: TO VERIFIED NGO"
    private String legStatus; // "ACTIVE", "COMPLETED", "UPCOMING", "WAITING_GPS", "UNAVAILABLE"

    private Double originLat;
    private Double originLng;
    private Double destinationLat;
    private Double destinationLng;
    private String destinationName;
    private String destinationAddress;

    private Double roadDistanceKm;
    private Double roadDistanceMeters;
    private Integer durationMinutes;
    private Integer durationSeconds;

    private String provider; // "OSRM", "ESTIMATED_FALLBACK", "NONE"
    private String routingStatus; // "SUCCESS", "FALLBACK_ESTIMATE", "DRIVER_OFFLINE", "MISSING_COORDINATES", "DELIVERY_COMPLETED"
    private String statusMessage;

    private List<List<Double>> routeCoordinates; // [[lat, lng], ...]
    private List<RouteStepDto> steps;
}
