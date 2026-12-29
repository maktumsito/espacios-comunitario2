import { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react';

export interface ErrorBoundaryProps {
  children: ReactNode;
  fallbackTitle?: string;
  onReset?: () => void;
}

export interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  errorInfo: ErrorInfo | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      errorInfo: null
    };
  }

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error, errorInfo: null };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Uncaught React Error in ErrorBoundary:', error, errorInfo);
    this.setState({ errorInfo });
  }

  public handleReset = () => {
    const isChunkError =
      this.state.error?.message &&
      /dynamically imported module|failed to fetch|chunk/i.test(this.state.error.message);

    if (isChunkError) {
      window.location.reload();
      return;
    }

    this.setState({ hasError: false, error: null, errorInfo: null });
    if (this.props.onReset) {
      this.props.onReset();
    }
  };

  public handleReload = () => {
    window.location.reload();
  };

  public render() {
    if (this.state.hasError) {
      const isChunkError =
        this.state.error?.message &&
        /dynamically imported module|failed to fetch|chunk/i.test(this.state.error.message);

      return (
        <div className="min-h-screen bg-[#F4F6FA] text-slate-900 flex items-center justify-center p-4">
          <div className="max-w-lg w-full bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-sm space-y-6 text-center">
            <div className="w-14 h-14 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 mx-auto flex items-center justify-center">
              <AlertTriangle className="w-7 h-7" aria-hidden="true" />
            </div>

            <div className="space-y-2">
              <h2 className="text-xl font-bold tracking-tight text-slate-900">
                {isChunkError
                  ? 'Actualización disponible en el sistema'
                  : this.props.fallbackTitle || 'Ocurrió un problema al cargar esta vista.'}
              </h2>
              <p className="text-sm text-slate-600 leading-relaxed">
                {isChunkError
                  ? 'Se publicó una versión más reciente o cambió temporalmente la conexión. Recarga la página para continuar con normalidad.'
                  : 'Algo interrumpió esta sección. Puedes reintentar ahora mismo o recargar el sistema sin perder tu agenda guardada.'}
              </p>
            </div>

            <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
              <button
                id="btn-error-boundary-retry"
                type="button"
                onClick={this.handleReset}
                className="w-full sm:w-auto min-h-11 px-5 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold flex items-center justify-center space-x-2 transition-colors cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" aria-hidden="true" />
                <span>{isChunkError ? 'Recargar y continuar' : 'Intentar nuevamente'}</span>
              </button>

              <button
                id="btn-error-boundary-reload"
                type="button"
                onClick={this.handleReload}
                className="w-full sm:w-auto min-h-11 px-5 py-2.5 rounded-xl bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-sm font-semibold flex items-center justify-center space-x-2 transition-colors cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" aria-hidden="true" />
                <span>Recargar sistema</span>
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
