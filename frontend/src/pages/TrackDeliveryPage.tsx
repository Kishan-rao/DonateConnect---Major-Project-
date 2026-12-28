import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Navigation } from 'lucide-react';
import {
  completeDelivery,
  getDeliveryProofPhoto,
  getDonationById,
  updateDeliveryStatus,
} from '../api/donationApi';
import { DeliveryStatus } from '../types';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useDeliveryTracking } from '../context/DeliveryTrackingContext';
import { useLiveDeliveryTracking } from '../hooks/useLiveDeliveryTracking';
import { capturePhotoWithCamera } from '../utils/cameraService';
import { PhotoViewerModal } from '../components/PhotoViewerModal';
import { DeliveryPartnerTrackingView } from '../components/tracking/DeliveryPartnerTrackingView';
import { SimplifiedLiveTrackingView } from '../components/tracking/SimplifiedLiveTrackingView';

export const TrackDeliveryPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { token, user } = useAuth();
  const { showSuccess, showError } = useToast();
  const { stopTracking } = useDeliveryTracking();

  const isVolunteer = user?.role === 'VOLUNTEER';
  const isAdmin = user?.role === 'ADMIN';
  const canUseTwoLegNavigation = isVolunteer || isAdmin;

  const {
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
    navigation,
    navLoading,
    navError,
    refreshRoutingNow,
    stopPolling,
  } = useLiveDeliveryTracking({
    donationId: id,
    token,
    includeTwoLegNavigation: canUseTwoLegNavigation,
  });

  // Delivery stage transition state (Volunteer)
  const [updatingStage, setUpdatingStage] = useState(false);

  // Proof of delivery state (Camera-Only)
  const [otp, setOtp] = useState('');
  const [proofImage, setProofImage] = useState<File | null>(null);
  const [proofPreviewUrl, setProofPreviewUrl] = useState<string | null>(null);
  const [submittingProof, setSubmittingProof] = useState(false);
  const [proofError, setProofError] = useState<string | null>(null);
  const [capturingProof, setCapturingProof] = useState(false);
  const [proofViewError, setProofViewError] = useState<string | null>(null);
  const [proofViewerPhoto, setProofViewerPhoto] = useState<string | null>(null);
  const [loadingProofPhoto, setLoadingProofPhoto] = useState(false);
  const submittingProofRef = useRef(false);
  const capturingProofRef = useRef(false);

  const proofViewerPhotos = useMemo(
    () => (proofViewerPhoto ? [proofViewerPhoto] : []),
    [proofViewerPhoto]
  );

  useEffect(() => {
    return () => {
      if (proofPreviewUrl?.startsWith('blob:')) {
        URL.revokeObjectURL(proofPreviewUrl);
      }
    };
  }, [proofPreviewUrl]);

  const handleStageTransition = async (nextStatus: DeliveryStatus) => {
    if (!delivery || updatingStage) return;
    setUpdatingStage(true);
    try {
      const updatedDelivery = await updateDeliveryStatus(delivery.id, nextStatus);
      setDelivery(updatedDelivery);
      if (nextStatus === 'PICKED_UP') {
        setDonation((curr) => (curr ? { ...curr, status: 'PICKED_UP' } : curr));
        showSuccess('Pickup confirmed! Leg 1 completed — now navigating Leg 2 to the verified NGO.');
      } else {
        showSuccess(`Delivery status updated to ${nextStatus.replace(/_/g, ' ')}.`);
      }
      refreshRoutingNow();
    } catch (err: any) {
      showError(err?.response?.data?.message || err?.message || 'Failed to update delivery status.');
    } finally {
      setUpdatingStage(false);
    }
  };

  const handleCaptureProof = async () => {
    if (capturingProofRef.current) return;
    capturingProofRef.current = true;
    setCapturingProof(true);
    setProofError(null);
    try {
      const result = await capturePhotoWithCamera('delivery-proof');
      if (!result) return;
      setProofImage(result.file);
      setProofPreviewUrl(result.previewUrl);
    } catch (err) {
      setProofError(err instanceof Error ? err.message : 'Failed to capture proof of delivery photo.');
    } finally {
      capturingProofRef.current = false;
      setCapturingProof(false);
    }
  };

  const handleRemoveProof = () => {
    setProofImage(null);
    setProofPreviewUrl(null);
    setProofError(null);
  };

  const handleCompleteDelivery = async () => {
    if (submittingProofRef.current) return;
    if (!delivery || !otp || !proofImage) {
      setProofError('OTP and Proof Image are required');
      return;
    }
    if (otp.length !== 6) {
      setProofError('OTP must be 6 digits');
      return;
    }
    try {
      submittingProofRef.current = true;
      setSubmittingProof(true);
      setProofError(null);
      const completedDelivery = await completeDelivery(delivery.id, otp, proofImage);
      stopTracking();
      stopPolling();
      setDelivery(completedDelivery);
      setDonation((current) => (current ? { ...current, status: 'DELIVERED' } : current));
      try {
        const updatedDonation = await getDonationById(id as string);
        setDonation(updatedDonation);
      } catch (refreshError) {
        console.warn('Delivery completed, but donation details could not be refreshed:', refreshError);
      }
      showSuccess('Delivery completed and verified successfully! Returning to task list...');
      setTimeout(() => {
        navigate('/driver-dashboard?tab=my-tasks');
      }, 1500);
    } catch (err: any) {
      setProofError(err.response?.data?.message || err.message || 'Failed to complete delivery');
    } finally {
      submittingProofRef.current = false;
      setSubmittingProof(false);
    }
  };

  const handleViewProofPhoto = async () => {
    if (!delivery?.proofImageUrl || loadingProofPhoto) return;
    setLoadingProofPhoto(true);
    setProofViewError(null);
    try {
      setProofViewerPhoto(await getDeliveryProofPhoto(delivery.id));
    } catch (err) {
      setProofViewError(err instanceof Error ? err.message : 'Could not load the proof photo.');
    } finally {
      setLoadingProofPhoto(false);
    }
  };

  if (loading) {
    return (
      <div className="p-12 text-center flex flex-col items-center justify-center space-y-3">
        <Navigation className="w-10 h-10 text-indigo-600 animate-spin" />
        <p className="text-slate-600 font-medium">Initializing live map tracker...</p>
      </div>
    );
  }

  return (
    <>
      {canUseTwoLegNavigation ? (
        <DeliveryPartnerTrackingView
          donation={donation}
          delivery={delivery}
          currentLoc={currentLoc}
          path={path}
          lastUpdated={lastUpdated}
          isOffline={isOffline}
          routeEta={routeEta}
          etaLoading={etaLoading}
          navigation={navigation}
          navLoading={navLoading}
          navError={navError}
          onRetryNavigation={refreshRoutingNow}
          onBack={() => navigate(-1)}
          onNavigateToTasks={() => navigate('/driver-dashboard?tab=my-tasks')}
          onShowError={showError}
          onShowSuccess={showSuccess}
          onStageTransition={handleStageTransition}
          updatingStage={updatingStage}
          otp={otp}
          onOtpChange={setOtp}
          proofImage={proofImage}
          proofPreviewUrl={proofPreviewUrl}
          capturingProof={capturingProof}
          submittingProof={submittingProof}
          proofError={proofError}
          onCaptureProof={handleCaptureProof}
          onRemoveProof={handleRemoveProof}
          onCompleteDelivery={handleCompleteDelivery}
          isVolunteer={isVolunteer}
        />
      ) : (
        <SimplifiedLiveTrackingView
          role={user?.role || 'DONOR'}
          donation={donation}
          delivery={delivery}
          currentLoc={currentLoc}
          path={path}
          lastUpdated={lastUpdated}
          isOffline={isOffline}
          routeEta={routeEta}
          etaLoading={etaLoading}
          onBack={() => navigate(-1)}
          onViewProofPhoto={handleViewProofPhoto}
          loadingProofPhoto={loadingProofPhoto}
          proofViewError={proofViewError}
        />
      )}

      <PhotoViewerModal
        isOpen={proofViewerPhotos.length > 0}
        photos={proofViewerPhotos}
        title="Proof of Delivery"
        onClose={() => setProofViewerPhoto(null)}
      />
    </>
  );
};
