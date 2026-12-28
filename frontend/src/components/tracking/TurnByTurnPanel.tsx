import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  CornerUpLeft,
  CornerUpRight,
  ArrowUp,
  Flag,
  RotateCw,
  Navigation,
  CheckCircle2,
  RefreshCw,
} from 'lucide-react';
import { RouteStepDto } from '../../types';
import { formatStepDistance } from '../../utils/trackingHelpers';

interface TurnByTurnPanelProps {
  steps: RouteStepDto[];
  activeStepIndex: number;
  activeLeg: number;
  leg1Completed?: boolean;
  loading?: boolean;
  errorMessage?: string | null;
  emptyMessage?: string;
  onRetry?: () => void;
}

const renderManeuverIcon = (type: string, modifier?: string | null) => {
  const t = (type || '').toLowerCase();
  const m = (modifier || '').toLowerCase();

  if (t === 'arrive') return <Flag className="w-4 h-4" />;
  if (t === 'roundabout' || t === 'rotary' || t === 'roundabout turn' || t === 'exit roundabout') {
    return <RotateCw className="w-4 h-4" />;
  }
  if (m.includes('left')) return <CornerUpLeft className="w-4 h-4" />;
  if (m.includes('right')) return <CornerUpRight className="w-4 h-4" />;
  if (t === 'depart') return <Navigation className="w-4 h-4" />;
  return <ArrowUp className="w-4 h-4" />;
};

type LegFilter = 'all' | 1 | 2;

export const TurnByTurnPanel: React.FC<TurnByTurnPanelProps> = ({
  steps,
  activeStepIndex,
  activeLeg,
  leg1Completed = false,
  loading = false,
  errorMessage = null,
  emptyMessage = 'Waiting for road routing directions...',
  onRetry,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [legFilter, setLegFilter] = useState<LegFilter>('all');

  const leg1Count = useMemo(() => steps.filter((s) => s.leg === 1).length, [steps]);
  const leg2Count = useMemo(() => steps.filter((s) => s.leg === 2).length, [steps]);
  const hasBothLegs = leg1Count > 0 && leg2Count > 0;

  const safeIndex = steps.length > 0 ? Math.min(Math.max(activeStepIndex, 0), steps.length - 1) : 0;
  const nextStep = steps.length > 0 ? steps[safeIndex] : null;

  const visibleSteps = useMemo(() => {
    const withGlobalIndex = steps.map((step, globalIndex) => ({ step, globalIndex }));
    if (!hasBothLegs || legFilter === 'all') return withGlobalIndex;
    return withGlobalIndex.filter((item) => item.step.leg === legFilter);
  }, [steps, hasBothLegs, legFilter]);

  return (
    <section
      data-testid="turn-by-turn-panel"
      className="bg-white rounded-3xl border border-[#E5E7EB] shadow-[0_10px_15px_-3px_rgba(17,24,39,0.04)] overflow-hidden"
    >
      {/* Header / Collapsed Summary Bar */}
      <div className="p-4 sm:p-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-[#E5E7EB] bg-[#F9FAFB]">
        <div className="flex items-start sm:items-center gap-3 min-w-0">
          <div
            className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
              activeLeg === 2
                ? 'bg-emerald-50 border border-emerald-200 text-emerald-600'
                : 'bg-indigo-50 border border-indigo-200 text-indigo-600'
            }`}
          >
            {nextStep ? renderManeuverIcon(nextStep.maneuverType, nextStep.maneuverModifier) : <Navigation className="w-5 h-5" />}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base sm:text-lg font-extrabold text-[#111827]">
                Turn-by-Turn 2-Leg Maneuver Guidance
              </h2>
              <span
                data-testid="turn-by-turn-step-count"
                className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#7567E8]/10 text-[#7567E8] border border-[#7567E8]/20"
              >
                {steps.length} {steps.length === 1 ? 'step' : 'steps'}
              </span>
            </div>

            {nextStep ? (
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs sm:text-sm text-[#374151]">
                <span className="text-[10px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-full bg-[#7567E8] text-white">
                  Next
                </span>
                <span
                  className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border ${
                    nextStep.leg === 2
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-indigo-50 text-indigo-700 border-indigo-200'
                  }`}
                >
                  Leg {nextStep.leg}
                </span>
                <span className="font-semibold text-[#111827]">{nextStep.instruction}</span>
                <span className="text-[#6B7280] font-mono text-xs">
                  ({formatStepDistance(nextStep.distanceMeters)})
                </span>
              </div>
            ) : (
              <p className="mt-1 text-xs text-[#6B7280]">
                {loading
                  ? 'Loading OpenStreetMap turn-by-turn directions...'
                  : errorMessage
                  ? errorMessage
                  : emptyMessage}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto shrink-0">
          {steps.length === 0 && onRetry && (
            <button
              type="button"
              data-testid="retry-directions-btn"
              onClick={onRetry}
              disabled={loading}
              className="flex-1 sm:flex-initial px-3.5 py-2.5 rounded-xl bg-[#7567E8] hover:bg-[#6050e0] disabled:opacity-60 text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-xs transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{loading ? 'Loading...' : 'Retry Directions'}</span>
            </button>
          )}

          <button
            type="button"
            data-testid="toggle-directions-btn"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            disabled={steps.length === 0}
            className="flex-1 sm:flex-initial px-4 py-2.5 rounded-xl bg-white hover:bg-[#F4F2FA] disabled:opacity-50 border border-[#E5E7EB] text-xs font-bold text-[#111827] flex items-center justify-center gap-1.5 shadow-xs transition-colors shrink-0"
          >
            <span>{expanded ? 'Hide Directions' : 'Show All Directions'}</span>
            {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Expanded Scrollable Directions List */}
      {expanded && steps.length > 0 && (
        <>
          {(hasBothLegs || leg1Completed) && (
            <div className="px-4 sm:px-5 py-2.5 bg-white border-b border-[#F3F4F6] flex flex-wrap items-center justify-between gap-2">
              {hasBothLegs ? (
                <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter directions by leg">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={legFilter === 'all'}
                    onClick={() => setLegFilter('all')}
                    className={`px-3 py-1 rounded-full text-[11px] font-bold transition-colors ${
                      legFilter === 'all'
                        ? 'bg-[#111827] text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    All ({steps.length})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={legFilter === 1}
                    onClick={() => setLegFilter(1)}
                    className={`px-3 py-1 rounded-full text-[11px] font-bold transition-colors ${
                      legFilter === 1
                        ? 'bg-indigo-600 text-white'
                        : 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
                    }`}
                  >
                    Leg 1: Pickup ({leg1Count})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={legFilter === 2}
                    onClick={() => setLegFilter(2)}
                    className={`px-3 py-1 rounded-full text-[11px] font-bold transition-colors ${
                      legFilter === 2
                        ? 'bg-emerald-600 text-white'
                        : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                    }`}
                  >
                    Leg 2: NGO ({leg2Count})
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Leg 1: Donor pickup completed — showing Leg 2 directions to Verified NGO</span>
                </div>
              )}
            </div>
          )}

          <div
            data-testid="turn-by-turn-steps-list"
            className="max-h-96 overflow-y-auto divide-y divide-[#F3F4F6]"
          >
            {visibleSteps.map(({ step, globalIndex }) => {
              const isActive = globalIndex === safeIndex;
              const isCompleted = globalIndex < safeIndex;
              const isLeg2 = step.leg === 2;

              return (
                <div
                  key={`${step.leg}-${step.stepNumber}-${globalIndex}`}
                  className={`px-4 sm:px-5 py-3 flex items-center gap-3 transition-colors ${
                    isActive
                      ? isLeg2
                        ? 'bg-emerald-50/70'
                        : 'bg-indigo-50/70'
                      : isCompleted
                      ? 'bg-slate-50/50 opacity-70'
                      : 'bg-white hover:bg-[#FAF8F5]'
                  }`}
                >
                  <div
                    className={`w-7 h-7 rounded-full text-xs font-extrabold flex items-center justify-center shrink-0 ${
                      isCompleted
                        ? 'bg-emerald-100 text-emerald-700'
                        : isActive
                        ? isLeg2
                          ? 'bg-emerald-600 text-white'
                          : 'bg-indigo-600 text-white'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {isCompleted ? <CheckCircle2 className="w-4 h-4" /> : step.stepNumber}
                  </div>

                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border ${
                      isLeg2
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                        : 'bg-indigo-50 border-indigo-200 text-indigo-700'
                    }`}
                  >
                    {renderManeuverIcon(step.maneuverType, step.maneuverModifier)}
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded border ${
                          isLeg2
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-indigo-50 text-indigo-700 border-indigo-200'
                        }`}
                      >
                        Leg {step.leg}
                      </span>
                      {isActive && (
                        <span className="text-[10px] font-extrabold uppercase tracking-wider px-1.5 py-0.5 rounded bg-[#7567E8] text-white">
                          Next
                        </span>
                      )}
                      <p className={`text-xs sm:text-sm font-semibold truncate ${isActive ? 'text-[#111827]' : 'text-[#374151]'}`}>
                        {step.instruction}
                      </p>
                    </div>
                    {step.streetName && (
                      <p className="text-[11px] text-[#6B7280] truncate mt-0.5">{step.streetName}</p>
                    )}
                  </div>

                  <div className="text-right shrink-0">
                    <span className="text-xs font-bold font-mono text-[#111827]">
                      {formatStepDistance(step.distanceMeters)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
};
