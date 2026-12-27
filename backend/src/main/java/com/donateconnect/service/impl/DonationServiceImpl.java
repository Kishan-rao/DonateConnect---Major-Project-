package com.donateconnect.service.impl;

import com.donateconnect.dto.CreateDonationRequest;
import com.donateconnect.dto.DonationResponseDto;
import com.donateconnect.dto.NGOProfileDto;
import com.donateconnect.dto.UserResponseDto;
import com.donateconnect.entity.*;
import com.donateconnect.exception.ResourceNotFoundException;
import com.donateconnect.repository.DonationRepository;
import com.donateconnect.repository.DeliveryRepository;
import com.donateconnect.repository.NGOProfileRepository;
import com.donateconnect.repository.StatusHistoryRepository;
import com.donateconnect.repository.UserRepository;
import com.donateconnect.service.DonationService;
import com.donateconnect.service.NotificationService;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;

import com.donateconnect.service.GeocodingService;

@Service
@RequiredArgsConstructor
public class DonationServiceImpl implements DonationService {

    private final DonationRepository donationRepository;
    private final NGOProfileRepository ngoProfileRepository;
    private final UserRepository userRepository;
    private final StatusHistoryRepository statusHistoryRepository;
    private final NotificationService notificationService;
    private final GeocodingService geocodingService;
    private final DeliveryRepository deliveryRepository;
    private final com.donateconnect.repository.NgoUrgentNeedRepository urgentNeedRepository;

    @Override
    @Transactional
    public DonationResponseDto createDonation(UUID donorUserId, CreateDonationRequest request) {
        User donor = userRepository.findById(donorUserId)
                .orElseThrow(() -> new ResourceNotFoundException("Donor user not found with id: " + donorUserId));

        NGOProfile ngo = ngoProfileRepository.findById(request.getNgoId())
                .orElseThrow(() -> new ResourceNotFoundException("NGO profile not found with id: " + request.getNgoId()));

        if (!ngo.isVerified()) {
            throw new IllegalArgumentException("Cannot donate to an unverified NGO");
        }

        String lowerAddress = request.getPickupAddress().toLowerCase();
        if (!lowerAddress.contains("bengaluru") && !lowerAddress.contains("bangalore")) {
            throw new IllegalArgumentException("We currently only accept donations originating from the Bengaluru region.");
        }

        NgoUrgentNeed linkedUrgentNeed = null;
        Integer donationQty = request.getQuantity();

        if (request.getUrgentNeedId() != null) {
            linkedUrgentNeed = urgentNeedRepository.findByIdWithLock(request.getUrgentNeedId())
                    .orElseThrow(() -> new ResourceNotFoundException("Urgent requirement not found with id: " + request.getUrgentNeedId()));

            if (linkedUrgentNeed.getStatus() == UrgentNeedStatus.COMPLETED || !linkedUrgentNeed.isActive()) {
                throw new IllegalArgumentException("This urgent requirement has already been completed and can no longer accept donations.");
            }

            if (donationQty == null || donationQty <= 0) {
                throw new IllegalArgumentException("Donation quantity must be greater than zero for urgent requirements.");
            }

            if (!linkedUrgentNeed.getNgo().getId().equals(request.getNgoId())) {
                throw new IllegalArgumentException("Target NGO does not match the urgent requirement's NGO.");
            }

            int reqQty = linkedUrgentNeed.getQuantity() != null ? linkedUrgentNeed.getQuantity() : 0;
            int fulQty = linkedUrgentNeed.getFulfilledQuantity() != null ? linkedUrgentNeed.getFulfilledQuantity() : 0;
            int remQty = Math.max(0, reqQty - fulQty);

            if (reqQty > 0 && donationQty > remQty) {
                throw new IllegalArgumentException("Submitted quantity (" + donationQty + ") exceeds the remaining requested quantity (" + remQty + ").");
            }
        }

        Donation donation = Donation.builder()
                .donor(donor)
                .ngo(ngo)
                .urgentNeed(linkedUrgentNeed)
                .quantity(donationQty != null && donationQty > 0 ? donationQty : (linkedUrgentNeed != null ? 1 : null))
                .category(request.getCategory())
                .description(request.getDescription())
                .photoUrls(request.getPhotoUrls() != null ? request.getPhotoUrls() : List.of())
                .status(DonationStatus.REQUESTED)
                .pickupDate(request.getPickupDate())
                .pickupTimeSlot(request.getPickupTimeSlot())
                .pickupAddress(request.getPickupAddress())
                .pickupLat(request.getPickupLat())
                .pickupLng(request.getPickupLng())
                .build();

        Donation saved = donationRepository.save(donation);

        // Record Status History Audit Trail
        StatusHistory history = StatusHistory.builder()
                .donation(saved)
                .status(DonationStatus.REQUESTED)
                .build();
        statusHistoryRepository.save(history);

        // Send Notification to NGO User
        notificationService.createNotification(
                ngo.getUser(),
                "New donation request received for category: " + saved.getCategory(),
                saved.getId()
        );

        return mapToDto(saved);
    }

    @Override
    @Transactional(readOnly = true)
    public Page<DonationResponseDto> getDonationsByDonor(UUID donorUserId, Pageable pageable) {
        return donationRepository.findByDonorIdOrderByCreatedAtDesc(donorUserId, pageable)
                .map(this::mapToDto);
    }

    @Override
    @Transactional(readOnly = true)
    public DonationResponseDto getDonationByDonorAndId(UUID donorUserId, UUID donationId) {
        // findByIdAndDonorId returns empty if the donation does not exist OR belongs
        // to a different donor — both are surfaced as 404 to avoid leaking ownership.
        Donation donation = donationRepository.findByIdAndDonorId(donationId, donorUserId)
                .orElseThrow(() -> new ResourceNotFoundException(
                        "Donation not found or does not belong to the current user"));
        return mapToDto(donation);
    }
    @Override
    @Transactional(readOnly = true)
    public DonationResponseDto getDonationById(UUID donationId, com.donateconnect.entity.User user) {
        Donation donation = donationRepository.findById(donationId)
                .orElseThrow(() -> new ResourceNotFoundException("Donation not found"));

        boolean isOwner = false;
        if (user.getRole() == com.donateconnect.entity.Role.ADMIN) {
            isOwner = true;
        } else if (user.getRole() == com.donateconnect.entity.Role.DONOR && donation.getDonor().getId().equals(user.getId())) {
            isOwner = true;
        } else if (user.getRole() == com.donateconnect.entity.Role.NGO && donation.getNgo() != null && donation.getNgo().getUser().getId().equals(user.getId())) {
            isOwner = true;
        } else if (user.getRole() == com.donateconnect.entity.Role.VOLUNTEER) {
            java.util.Optional<com.donateconnect.entity.Delivery> optionalDelivery = deliveryRepository.findByDonationId(donationId);
            if (optionalDelivery.isPresent() && optionalDelivery.get().getVolunteer() != null && optionalDelivery.get().getVolunteer().getId().equals(user.getId())) {
                isOwner = true;
            }
        }

        if (!isOwner) {
            throw new org.springframework.security.access.AccessDeniedException("Access denied");
        }

        return mapToDto(donation);
    }

    @Override
    @Transactional(readOnly = true)
    public Page<DonationResponseDto> getDonationsByNgoUser(UUID ngoUserId, Pageable pageable) {
        NGOProfile ngoProfile = ngoProfileRepository.findByUserId(ngoUserId)
                .orElseThrow(() -> new ResourceNotFoundException("NGO profile not found for user id: " + ngoUserId));

        return donationRepository.findByNgoIdOrderByCreatedAtDesc(ngoProfile.getId(), pageable)
                .map(this::mapToDto);
    }

    @Override
    @Transactional
    public DonationResponseDto updateDonationStatus(UUID ngoUserId, UUID donationId, DonationStatus newStatus) {
        NGOProfile ngoProfile = ngoProfileRepository.findByUserId(ngoUserId)
                .orElseThrow(() -> new ResourceNotFoundException("NGO profile not found for user id: " + ngoUserId));

        Donation donation = donationRepository.findById(donationId)
                .orElseThrow(() -> new ResourceNotFoundException("Donation not found with id: " + donationId));

        if (!donation.getNgo().getId().equals(ngoProfile.getId())) {
            throw new AccessDeniedException("Forbidden: You are not authorized to update status for another NGO's donation");
        }

        if (newStatus != DonationStatus.ACCEPTED && newStatus != DonationStatus.REJECTED) {
            throw new org.springframework.web.server.ResponseStatusException(
                    org.springframework.http.HttpStatus.BAD_REQUEST,
                    "NGOs can only update donation status to ACCEPTED or REJECTED"
            );
        }

        if (donation.getStatus() == DonationStatus.DELIVERED || donation.getStatus() == DonationStatus.PICKED_UP) {
            throw new org.springframework.web.server.ResponseStatusException(
                    org.springframework.http.HttpStatus.CONFLICT,
                    "Cannot modify status of a donation that has already been picked up or delivered"
            );
        }

        if (newStatus == DonationStatus.REJECTED && deliveryRepository != null) {
            boolean hasActiveDelivery = deliveryRepository.existsByDonationIdAndStatusIn(donationId, 
                List.of(DeliveryStatus.ACCEPTED_BY_VOLUNTEER, DeliveryStatus.EN_ROUTE_TO_PICKUP, DeliveryStatus.ARRIVED_AT_DONOR, DeliveryStatus.PICKED_UP, DeliveryStatus.EN_ROUTE_TO_NGO, DeliveryStatus.ARRIVED_AT_NGO));
            if (hasActiveDelivery) {
                throw new org.springframework.web.server.ResponseStatusException(org.springframework.http.HttpStatus.CONFLICT, "Cannot reject a donation that has already been accepted by a volunteer courier");
            }
        }

        donation.setStatus(newStatus);
        Donation updated = donationRepository.save(donation);

        // Ensure Delivery entity is initialized when donation is accepted by NGO
        if (deliveryRepository != null) {
            if (newStatus == DonationStatus.ACCEPTED) {
                if (deliveryRepository.findByDonationId(updated.getId()).isEmpty()) {
                    com.donateconnect.entity.Delivery delivery = com.donateconnect.entity.Delivery.builder()
                            .donation(updated)
                            .volunteer(null)
                            .status(DeliveryStatus.ASSIGNED)
                            .assignedAt(java.time.LocalDateTime.now())
                            .build();
                    deliveryRepository.save(delivery);
                }
            } else if (newStatus == DonationStatus.REJECTED) {
                deliveryRepository.findByDonationId(updated.getId()).ifPresent(del -> {
                    if (del.getStatus() == DeliveryStatus.ASSIGNED) {
                        deliveryRepository.delete(del);
                    }
                });
            }
        }

        // Record Status History Audit Trail
        StatusHistory history = StatusHistory.builder()
                .donation(updated)
                .status(newStatus)
                .build();
        statusHistoryRepository.save(history);

        // Send Notification to Donor User
        boolean isKeyUpdate = newStatus == DonationStatus.ACCEPTED || newStatus == DonationStatus.REJECTED;
        notificationService.notifyUser(
                donation.getDonor(),
                "Your donation request (" + donation.getCategory() + ") status was updated to: " + newStatus,
                donation.getId(),
                isKeyUpdate
        );

        return mapToDto(updated);
    }

    @Override
    @Transactional(readOnly = true)
    public Page<DonationResponseDto> getAdminDonations(Category category, DonationStatus status, UUID ngoId, Pageable pageable) {
        Specification<Donation> spec = Specification.where(null);

        if (category != null) {
            spec = spec.and((root, query, cb) -> cb.equal(root.get("category"), category));
        }

        if (status != null) {
            spec = spec.and((root, query, cb) -> cb.equal(root.get("status"), status));
        }

        if (ngoId != null) {
            spec = spec.and((root, query, cb) -> cb.equal(root.get("ngo").get("id"), ngoId));
        }

        Page<Donation> donationPage = donationRepository.findAll(spec, pageable);
        return donationPage.map(this::mapToDto);
    }

    private DonationResponseDto mapToDto(Donation d) {
        User donor = d.getDonor();
        UserResponseDto donorDto = UserResponseDto.builder()
                .id(donor.getId())
                .email(donor.getEmail())
                .fullName(donor.getFullName())
                .role(donor.getRole())
                .createdAt(donor.getCreatedAt())
                .build();

        NGOProfile ngo = d.getNgo();
        if (ngo.getLatitude() == null || ngo.getLongitude() == null) {
            NGOProfile geocoded = geocodingService.geocodeAndCacheNgoAddress(ngo);
            if (geocoded != null) {
                ngo = geocoded;
            }
        }

        User ngoUser = ngo.getUser();
        UserResponseDto ngoUserDto = UserResponseDto.builder()
                .id(ngoUser.getId())
                .email(ngoUser.getEmail())
                .fullName(ngoUser.getFullName())
                .role(ngoUser.getRole())
                .createdAt(ngoUser.getCreatedAt())
                .build();

        NGOProfileDto ngoDto = NGOProfileDto.builder()
                .id(ngo.getId())
                .user(ngoUserDto)
                .name(ngo.getName())
                .description(ngo.getDescription())
                .address(ngo.getAddress())
                .phone(ngo.getPhone())
                .latitude(ngo.getLatitude())
                .longitude(ngo.getLongitude())
                .verified(ngo.isVerified())
                .createdAt(ngo.getCreatedAt())
                .build();

        return DonationResponseDto.builder()
                .id(d.getId())
                .donor(donorDto)
                .ngo(ngoDto)
                .category(d.getCategory())
                .description(d.getDescription())
                .photoUrls(d.getPhotoUrls())
                .status(d.getStatus())
                .pickupDate(d.getPickupDate())
                .pickupTimeSlot(d.getPickupTimeSlot())
                .pickupAddress(d.getPickupAddress())
                .pickupLat(d.getPickupLat())
                .pickupLng(d.getPickupLng())
                .urgentNeedId(d.getUrgentNeed() != null ? d.getUrgentNeed().getId() : null)
                .quantity(d.getQuantity())
                .createdAt(d.getCreatedAt())
                .updatedAt(d.getUpdatedAt())
                .build();
    }
}
