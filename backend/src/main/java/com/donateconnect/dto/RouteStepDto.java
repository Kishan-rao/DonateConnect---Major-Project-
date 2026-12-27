package com.donateconnect.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class RouteStepDto {
    private int stepNumber;
    private int leg; // 1 = To Donor Pickup, 2 = To Verified NGO
    private String instruction;
    private String maneuverType;
    private String maneuverModifier;
    private String streetName;
    private double distanceMeters;
    private double durationSeconds;
    private Double lat;
    private Double lng;
}
