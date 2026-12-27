package com.donateconnect.service.impl;

import com.donateconnect.dto.DonationResponseDto;
import com.donateconnect.dto.NGOProfileDto;
import com.donateconnect.dto.UserResponseDto;
import com.donateconnect.dto.VolunteerTaskDto;
import com.donateconnect.entity.*;
import com.donateconnect.exception.ResourceNotFoundException;
import com.donateconnect.repository.*;
import com.donateconnect.service.VolunteerService;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;

@Service
@RequiredArgsConstructor
public class VolunteerServiceImpl implements VolunteerService {

    private final VolunteerTaskRepository volunteerTaskRepository;
    private final DonationRepository donationRepository;
    private final UserRepository userRepository;
    private final DeliveryRepository deliveryRepository;
    private final com.donateconnect.service.GeocodingService geocodingService;
    private final StatusHistoryRepository statusHistoryRepository;
    private final com.donateconnect.service.NotificationService notificationService;

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private org.springframework.messaging.simp.SimpMessagingTemplate messagingTemplate;

    @Override
    @Transactional(readOnly = true)
    public Page<DonationResponseDto> getAvailablePickups(Pageable pageable) {
        return donationRepository.findAvailableForPickup(pageable)
                .map(this::mapDonationToDto);
    }

    @Override
    @Transactional
    public List<VolunteerTaskDto> getMyTasks(UUID volunteerId, boolean activeOnly) {
        List<VolunteerTask> tasks = activeOnly
                ? volunteerTaskRepository.findByVolunteerIdAndStatusInOrderByClaimedAtDesc(
                        volunteerId,
                        List.of(VolunteerTask.TaskStatus.CLAIMED, VolunteerTask.TaskStatus.IN_TRANSIT))
                : volunteerTaskRepository.findByVolunteerIdOrderByClaimedAtDesc(volunteerId);

        return tasks.stream()
                .filter(task -> {
                    Donation d = task.getDonation();
                    Delivery delivery = deliveryRepository.findByDonationId(d.getId()).orElse(null);

                    boolean isDelivered = d.getStatus() == DonationStatus.DELIVERED
                            || (delivery != null && delivery.getStatus() == DeliveryStatus.DELIVERED);
                    if (isDelivered && task.getStatus() != VolunteerTask.TaskStatus.COMPLETED) {
                        task.setStatus(VolunteerTask.TaskStatus.COMPLETED);
                        volunteerTaskRepository.save(task);
                        if (activeOnly) {
                            return false;
                        }
                    }

                    boolean isCancelled = d.getStatus() == DonationStatus.REJECTED;
                    if (isCancelled && task.getStatus() != VolunteerTask.TaskStatus.CANCELLED) {
                        task.setStatus(VolunteerTask.TaskStatus.CANCELLED);
                        volunteerTaskRepository.save(task);
                        if (activeOnly) {
                            return false;
                        }
                    }

                    return true;
                })
                .map(this::mapTaskToDto)
                .collect(Collectors.toList());
    }

    @Override
    @Transactional
    public List<VolunteerTaskDto> getMyTasks(UUID volunteerId) {
        return getMyTasks(volunteerId, true);
    }

    @Override
    @Transactional
    public VolunteerTaskDto claimPickup(UUID volunteerId, UUID donationId) {
        Donation donation = donationRepository.findById(donationId)
                .orElseThrow(() -> new ResourceNotFoundException("Donation not found with id: " + donationId));

        // Validate the donation is in a claimable state
        if (donation.getStatus() != DonationStatus.ACCEPTED) {
            throw new IllegalArgumentException(
                "Cannot claim pickup: donation must be in ACCEPTED status, but is " + donation.getStatus());
        }

        // Prevent race condition: ensure no other volunteer has already claimed it
        volunteerTaskRepository.findByDonationIdAndStatusNot(donationId, VolunteerTask.TaskStatus.CANCELLED)
                .ifPresent(existingTask -> {
                    throw new IllegalArgumentException(
                        "This pickup has already been claimed by another volunteer");
                });

        // Trigger optimistic lock bump on Donation
        donation.setUpdatedAt(java.time.LocalDateTime.now());
        donationRepository.save(donation);

        User volunteer = userRepository.findById(volunteerId)
                .orElseThrow(() -> new ResourceNotFoundException("Volunteer user not found with id: " + volunteerId));

        VolunteerTask task = VolunteerTask.builder()
                .donation(donation)
                .volunteer(volunteer)
                .status(VolunteerTask.TaskStatus.CLAIMED)
                .routeNotes("Assigned to volunteer for pickup dispatch.")
                .build();
        task = volunteerTaskRepository.save(task);

        Delivery delivery = deliveryRepository.findByDonationId(donation.getId())
                .orElseGet(() -> {
                    Delivery d = new Delivery();
                    d.setDonation(donation);
                    d.setAssignedAt(java.time.LocalDateTime.now());
                    return d;
                });

        if (delivery.getVolunteer() != null && delivery.getStatus() != DeliveryStatus.ASSIGNED) {
            throw new org.springframework.dao.DataIntegrityViolationException("Delivery already exists for donation");
        }

        delivery.setVolunteer(volunteer);
        delivery.setStatus(DeliveryStatus.ACCEPTED_BY_VOLUNTEER);
        if (delivery.getDeliveryOtp() == null) {
            delivery.setDeliveryOtp(String.format("%06d", new java.security.SecureRandom().nextInt(1000000)));
            delivery.setDeliveryOtpExpiry(java.time.LocalDateTime.now().plusHours(24));
            delivery.setDeliveryOtpAttempts(0);
        }
        deliveryRepository.save(delivery);

        return mapTaskToDto(task);
    }

    @Override
    @Transactional
    public VolunteerTaskDto updateTaskStatus(UUID volunteerId, boolean isAdmin, UUID taskId, VolunteerTask.TaskStatus newStatus) {
        VolunteerTask task = volunteerTaskRepository.findById(taskId)
                .orElseThrow(() -> new ResourceNotFoundException("Volunteer task not found with id: " + taskId));

        // Ownership check: only the assigned volunteer (or admin) can update
        if (!isAdmin && !task.getVolunteer().getId().equals(volunteerId)) {
            throw new AccessDeniedException(
                "Forbidden: You are not authorized to update this volunteer task");
        }

        // State machine validation
        validateStatusTransition(task.getStatus(), newStatus);

        if (newStatus == VolunteerTask.TaskStatus.COMPLETED) {
            throw new IllegalArgumentException("Cannot complete task directly. Use the Delivery OTP endpoint.");
        }

        task.setStatus(newStatus);
        task = volunteerTaskRepository.save(task);

        if (newStatus == VolunteerTask.TaskStatus.IN_TRANSIT) {
            Delivery delivery = deliveryRepository.findByDonationId(task.getDonation().getId()).orElse(null);
            if (delivery != null) {
                delivery.setStatus(DeliveryStatus.PICKED_UP);
                delivery.setPickedUpAt(java.time.LocalDateTime.now());
                if (delivery.getDeliveryOtp() == null) {
                    delivery.setDeliveryOtp(String.format("%06d", new java.security.SecureRandom().nextInt(1000000)));
                    delivery.setDeliveryOtpExpiry(java.time.LocalDateTime.now().plusHours(24));
                    delivery.setDeliveryOtpAttempts(0);
                }
                deliveryRepository.save(delivery);
            }
            Donation donation = task.getDonation();
            donation.setStatus(DonationStatus.PICKED_UP);
            donationRepository.save(donation);

            if (statusHistoryRepository != null) {
                statusHistoryRepository.save(StatusHistory.builder()
                        .donation(donation)
                        .status(DonationStatus.PICKED_UP)
                        .build());
            }

            if (notificationService != null) {
                UUID donationId = donation.getId();
                notificationService.notifyUser(donation.getDonor(), "Your donation has been picked up and is en route!", donationId, true);
                if (donation.getNgo() != null && donation.getNgo().getUser() != null) {
                    notificationService.notifyUser(donation.getNgo().getUser(), "A donation is on its way to your hub.", donationId, true);
                }
            }
            if (delivery != null) {
                broadcastStatusUpdate(delivery, donation);
            }
        } else if (newStatus == VolunteerTask.TaskStatus.CANCELLED) {
            Delivery delivery = deliveryRepository.findByDonationId(task.getDonation().getId()).orElse(null);
            if (delivery != null) {
                delivery.setVolunteer(null);
                delivery.setStatus(DeliveryStatus.ASSIGNED);
                delivery.setPickedUpAt(null);
                deliveryRepository.save(delivery);
            }
            Donation donation = task.getDonation();
            donation.setStatus(DonationStatus.ACCEPTED);
            donationRepository.save(donation);

            if (statusHistoryRepository != null) {
                statusHistoryRepository.save(StatusHistory.builder()
                        .donation(donation)
                        .status(DonationStatus.ACCEPTED)
                        .build());
            }

            if (notificationService != null && donation.getNgo() != null && donation.getNgo().getUser() != null) {
                notificationService.notifyUser(donation.getNgo().getUser(), "A delivery claim was cancelled by the volunteer and returned to the pickup pool.", donation.getId(), false);
            }
            if (delivery != null) {
                broadcastStatusUpdate(delivery, donation);
            }
        }

        return mapTaskToDto(task);
    }

    private void broadcastStatusUpdate(Delivery delivery, Donation donation) {
        if (messagingTemplate == null || donation == null) {
            return;
        }
        try {
            com.donateconnect.dto.LocationUpdateDto event = new com.donateconnect.dto.LocationUpdateDto();
            event.setDeliveryId(delivery.getId());
            event.setLat(delivery.getLastLat());
            event.setLng(delivery.getLastLng());
            event.setTimestamp(java.time.LocalDateTime.now());
            event.setDeliveryStatus(delivery.getStatus().name());
            event.setDonationStatus(donation.getStatus().name());
            event.setEventType("STATUS_UPDATE");
            String topic = "/topic/donation/" + donation.getId();
            if (org.springframework.transaction.support.TransactionSynchronizationManager.isSynchronizationActive()) {
                org.springframework.transaction.support.TransactionSynchronizationManager.registerSynchronization(
                        new org.springframework.transaction.support.TransactionSynchronization() {
                            @Override
                            public void afterCommit() {
                                try {
                                    messagingTemplate.convertAndSend(topic, event);
                                } catch (Exception ignored) {
                                    // Non-blocking broadcast
                                }
                            }
                        }
                );
            } else {
                messagingTemplate.convertAndSend(topic, event);
            }
        } catch (Exception ignored) {
            // Non-blocking broadcast
        }
    }

    /**
     * Validates that the state transition is legal.
     * Allowed: CLAIMED → IN_TRANSIT → COMPLETED
     *          CLAIMED → CANCELLED
     *          IN_TRANSIT → CANCELLED
     */
    private void validateStatusTransition(VolunteerTask.TaskStatus current, VolunteerTask.TaskStatus next) {
        boolean valid = switch (current) {
            case CLAIMED -> next == VolunteerTask.TaskStatus.IN_TRANSIT || next == VolunteerTask.TaskStatus.CANCELLED;
            case IN_TRANSIT -> next == VolunteerTask.TaskStatus.COMPLETED || next == VolunteerTask.TaskStatus.CANCELLED;
            case COMPLETED, CANCELLED -> false;
        };
        if (!valid) {
            throw new IllegalArgumentException(
                "Invalid status transition from " + current + " to " + next);
        }
    }

    private DonationResponseDto mapDonationToDto(Donation d) {
        User donor = d.getDonor();
        UserResponseDto donorDto = UserResponseDto.builder()
                .id(donor.getId())
                .email(donor.getEmail())
                .fullName(donor.getFullName())
                .role(donor.getRole())
                .createdAt(donor.getCreatedAt())
                .build();

        NGOProfile ngo = d.getNgo();
        if (ngo != null && (ngo.getLatitude() == null || ngo.getLongitude() == null)) {
            NGOProfile geocoded = geocodingService.geocodeAndCacheNgoAddress(ngo);
            if (geocoded != null) {
                ngo = geocoded;
            }
        }

        User ngoUser = ngo != null ? ngo.getUser() : null;
        UserResponseDto ngoUserDto = ngoUser != null ? UserResponseDto.builder()
                .id(ngoUser.getId())
                .email(ngoUser.getEmail())
                .fullName(ngoUser.getFullName())
                .role(ngoUser.getRole())
                .createdAt(ngoUser.getCreatedAt())
                .build() : null;

        NGOProfileDto ngoDto = ngo != null ? NGOProfileDto.builder()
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
                .build() : null;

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
                .createdAt(d.getCreatedAt())
                .updatedAt(d.getUpdatedAt())
                .build();
    }

    private VolunteerTaskDto mapTaskToDto(VolunteerTask t) {
        DonationResponseDto donationDto = mapDonationToDto(t.getDonation());

        User v = t.getVolunteer();
        UserResponseDto volunteerDto = UserResponseDto.builder()
                .id(v.getId())
                .email(v.getEmail())
                .fullName(v.getFullName())
                .role(v.getRole())
                .createdAt(v.getCreatedAt())
                .build();

        Delivery delivery = deliveryRepository.findByDonationId(t.getDonation().getId()).orElse(null);

        return VolunteerTaskDto.builder()
                .id(t.getId())
                .donation(donationDto)
                .volunteer(volunteerDto)
                .status(t.getStatus())
                .routeNotes(t.getRouteNotes())
                .claimedAt(t.getClaimedAt())
                .deliveryId(delivery != null ? delivery.getId() : null)
                .deliveryStatus(delivery != null ? delivery.getStatus() : null)
                .build();
    }
}
