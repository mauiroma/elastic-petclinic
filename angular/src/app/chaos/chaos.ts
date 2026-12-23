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

/** Minimum level a service logs; null = the level the service was configured with */
export type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';
export type LogLevels = { [service: string]: LogLevel | null };

export interface ChaosFlagList {
  flags: ChaosFlag[];
  /** Log level override of each service (rest, visits, billing, notification) */
  logLevels?: LogLevels;
}

/** Everything the chaos page shows: the flags and the log levels */
export interface ChaosState {
  flags: ChaosFlag[];
  logLevels: LogLevels;
}

/** Answer of PUT /log-levels/{service} */
export interface LogLevelUpdated {
  service: string;
  level: LogLevel | null;
  updatedAt: string;
}

/** Services whose log level can be changed at runtime, in display order */
export const LOG_LEVEL_SERVICES: { service: string, label: string }[] = [
  {service: 'rest', label: 'REST (Java)'},
  {service: 'visits', label: 'Visits (.NET)'},
  {service: 'billing', label: 'Billing (Python)'},
  {service: 'notification', label: 'Notification (Go)'}
];

export const LOG_LEVELS: LogLevel[] = ['DEBUG', 'INFO', 'WARN', 'ERROR'];

export interface ChaosFlagUpdate {
  enabled: boolean;
  param?: number;
}

/** Keys of the flags whose effect happens in the browser (see ChaosEffectsService) */
export const FRONTEND_JS_ERROR = 'frontend.js-error';
export const FRONTEND_SLOW_LOAD = 'frontend.slow-load';
