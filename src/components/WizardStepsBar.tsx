import React from 'react';
import { CheckCircle2 } from 'lucide-react';

export interface WizardStepsBarProps {
  wizardStep: 1 | 2 | 3 | 4 | 5;
  isStep1Completed: boolean;
  isStep2Completed: boolean;
  isStep3Completed: boolean;
  showResourcesStep: boolean;
  isStep4Completed: boolean;
  isStep5Completed?: boolean;
  descripcion?: string;
  espacio?: string;
  responsable?: string;
  equipamientoCount?: number;
  onSelectStep: (step: 1 | 2 | 3 | 4 | 5) => void;
}

export const WizardStepsBar: React.FC<WizardStepsBarProps> = React.memo(({
  wizardStep,
  isStep1Completed,
  isStep2Completed,
  isStep3Completed,
  showResourcesStep,
  isStep4Completed,
  isStep5Completed,
  descripcion,
  espacio,
  responsable,
  equipamientoCount = 0,
  onSelectStep
}) => {
  const steps = [
    {
      num: 1 as const,
      label: 'Actividad',
      sublabel: descripcion || 'Nombre y tipo',
      isCompleted: isStep1Completed
    },
    {
      num: 2 as const,
      label: 'Fecha y espacio',
      sublabel: espacio || 'Horario y lugar',
      isCompleted: isStep2Completed
    },
    {
      num: 3 as const,
      label: 'Solicitante',
      sublabel: responsable || 'Contacto',
      isCompleted: isStep3Completed
    },
    {
      num: 4 as const,
      label: 'Recursos',
      sublabel: equipamientoCount > 0 ? `${equipamientoCount} equipos` : 'Equipos y documentos',
      isCompleted: isStep4Completed
    },
    {
      num: 5 as const,
      label: 'Confirmación',
      sublabel: 'Revisión final',
      isCompleted: Boolean(isStep5Completed)
    }
  ].filter(step => step.num !== 4 || showResourcesStep);

  const currentStepObj = steps.find(s => s.num === wizardStep) || steps[0];

  return (
    <nav id="reservation-wizard-stepper" aria-label="Pasos del registro" className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
        <p className="font-semibold text-slate-800" aria-live="polite">Paso {steps.indexOf(currentStepObj) + 1} de {steps.length} <span className="text-slate-500">·</span> {currentStepObj.label}</p>
        <p className="text-slate-600">* Campo obligatorio</p>
      </div>
      <ol className={`grid gap-1 sm:gap-2 ${showResourcesStep ? "grid-cols-5" : "grid-cols-4"}`}>
        {steps.map((st, index) => {
          const isActive = wizardStep === st.num;
          const isDone = st.isCompleted && st.num < wizardStep;

          return (
            <li key={st.num} className="min-w-0">
            <button
              type="button"
              id={`wizard-step-tab-${st.num}`}
              onClick={() => onSelectStep(st.num)}
              aria-current={isActive ? 'step' : undefined}
              aria-label={`Paso ${index + 1}: ${st.label}`}
              title={st.sublabel}
              className={`flex h-full min-h-11 w-full flex-col items-center justify-center gap-1 rounded-lg border p-1 text-center transition-colors motion-reduce:transition-none cursor-pointer min-[380px]:min-h-16 sm:min-h-16 sm:flex-row sm:justify-start sm:gap-2 sm:p-2.5 sm:text-left ${
                isActive
                  ? 'bg-blue-600 border-blue-600 text-white shadow-xs'
                  : isDone
                  ? 'bg-white border-slate-300 text-slate-800 hover:bg-slate-50'
                  : 'bg-slate-50 border-slate-300 text-slate-700 hover:bg-slate-100'
              }`}
            >
              <div
                className={`h-6 w-6 rounded-full flex items-center justify-center shrink-0 font-semibold text-xs ${
                  isActive
                    ? 'bg-white/20 text-white'
                    : isDone
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-slate-200 text-slate-700'
                }`}
              >
                {isDone ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> : index + 1}
              </div>
              <div className="w-full min-w-0 sm:w-auto sm:flex-1">
                <span
                  className={`text-xs font-semibold block leading-tight ${
                    isActive ? 'text-white' : isDone ? 'text-slate-900' : 'text-slate-700'
                  }`}
                >
                  <span className="sm:hidden">{['Qué', 'Cuándo', 'Quién', 'Recursos', 'Revisar'][st.num - 1]}</span>
                  <span className="hidden sm:inline">{st.label}</span>
                </span>
                <span
                  className={`hidden text-[11px] sm:mt-0.5 sm:block truncate ${
                    isActive ? 'text-blue-50' : 'text-slate-600'
                  }`}
                >
                  {st.sublabel}
                </span>
              </div>
            </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
});
