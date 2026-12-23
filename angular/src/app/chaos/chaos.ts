/** A fault-injection flag, as served by the chaos service: /petclinic/api/chaos/flags */
export interface ChaosFlag {
  key: string;
  /** rest | visits | billing | notification | frontend */
  service: string;
  title: string;
  description: string;
  enabled: boolean;
  /** Value of the numeric parameter, null for flags without one */
  param: number | null;
  /** Name / unit of the parameter (e.g. "ms", "%"), null for flags without one */
  paramName: string | null;
  paramDefault: number | null;
  updatedAt: string;
}

export interface ChaosFlagList {
  flags: ChaosFlag[];
}

export interface ChaosFlagUpdate {
  enabled: boolean;
  param?: number;
}

/** Keys of the flags whose effect happens in the browser (see ChaosEffectsService) */
export const FRONTEND_JS_ERROR = 'frontend.js-error';
export const FRONTEND_SLOW_LOAD = 'frontend.slow-load';
