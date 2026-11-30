import type { InkNoteBridge } from '../../shared/bridge';
import type { CaptureBridge } from '../../shared/capture';
declare global { interface Window { inknote: InkNoteBridge; inknoteCapture?: CaptureBridge } }
