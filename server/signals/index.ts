import type { ControlMode } from '../../shared/types.js';
import { actuatedController } from './actuated.js';
import type { SignalController } from './controller.js';
import { cycleClockController, sequentialController, type CycleSchedule } from './fixedTime.js';
import { maxPressureController } from './maxPressure.js';

export interface ControllerOptions {
  /** Cycle schedules by node id: own cycles (manual) or corridor cycles (green wave). */
  schedules?: Record<string, CycleSchedule>;
}

/** Signal controller of a control mode (R1, R9, R11). */
export function controllerFor(mode: ControlMode, options: ControllerOptions = {}): SignalController {
  switch (mode) {
    case 'actuated':
      return actuatedController;
    case 'adaptive':
      return maxPressureController;
    case 'green-wave':
      return cycleClockController(options.schedules ?? {});
    case 'manual':
      return options.schedules ? cycleClockController(options.schedules) : sequentialController;
    default:
      return sequentialController;
  }
}
