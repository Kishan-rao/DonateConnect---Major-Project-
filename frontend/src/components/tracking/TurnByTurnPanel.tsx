import React, { useState } from 'react';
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
} from 'lucide-react';
import { RouteStepDto } from '../../types';
import { formatStepDistance } from '../../utils/trackingHelpers';

interface TurnByTurnPanelProps {
  steps: RouteStepDto[];
  activeStepIndex: number;
  activeLeg: number;
  loading?: boolean;
  emptyMessage?: string;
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

export const TurnByTurnPanel: React.FC<TurnByTurnPanelProps> = ({
  steps,
  activeStepIndex,
  activeLeg,
  loading = false,
  emptyMessage = 'Waiting for road routing directions...',
}) => {
  const [expanded, setExpanded] = useState(false);

  const safeIndex = steps.length > 0 ? Math.min(Math.max(activeStepIndex, 0), steps.length - 1) : 0;
  const nextStep = steps.length > 0 ? steps[safeIndex] : null;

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
                {loading ? 'Loading route directions...' : emptyMessage}
              </p>
            )}
          </div>
        </div>

        <button
          type="button"
          data-testid="toggle-directions-btn"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          disabled={steps.length === 0}
          className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-white hover:bg-[#F4F2FA] disabled:opacity-50 border border-[#E5E7EB] text-xs font-bold text-[#111827] flex items-center justify-center gap-1.5 shadow-xs transition-colors shrink-0"
        >
          <span>{expanded ? 'Hide Directions' : 'Show All Directions'}</span>
          {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </button>
      </div>

      {/* Expanded Scrollable Directions List */}
      {expanded && steps.length > 0 && (
        <div
          data-testid="turn-by-turn-steps-list"
          className="max-h-96 overflow-y-auto divide-y divide-[#F3F4F6]"
        >
          {steps.map((step, idx) => {
            const isActive = idx === safeIndex;
            const isCompleted = idx < safeIndex;
            const isLeg2 = step.leg === 2;

            return (
              <div
                key={`${step.leg}-${step.stepNumber}-${idx}`}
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
      )}
    </section>
  );
};
