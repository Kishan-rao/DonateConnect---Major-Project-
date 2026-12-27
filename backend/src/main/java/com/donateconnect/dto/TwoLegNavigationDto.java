package com.donateconnect.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class TwoLegNavigationDto {
    private UUID deliveryId;
    private UUID donationId;

    private String deliveryStatus;
    private String donationStatus;
    private int activeLeg; // 1 or 2
    private boolean leg1Completed;

    // Driver GPS
    private Double driverLat;
    private Double driverLng;
    private LocalDateTime driverLastLocationAt;
    private boolean staleGps;

    // Donor Pickup
    private String pickupAddress;
    private Double pickupLat;
    private Double pickupLng;

    // Verified NGO
    private String ngoName;
    private String ngoAddress;
    private Double ngoLat;
    private Double ngoLng;

    // Aggregated metrics
    private Double totalDistanceKm;
    private Integer totalDurationMinutes;
    private Double remainingDistanceKm;
    private Integer remainingDurationMinutes;

    private LocalDateTime calculatedAt;
    private boolean trafficAware;
    private String provider;

    private RouteLegDto leg1;
    private RouteLegDto leg2;
    private List<RouteStepDto> steps;
}
