/** A "visit created" notification received by the visit-notification service (kept for the last hour only) */
export interface Notification {
  id: string;
  createdAt: string;
  vetId: number;
  vetName: string;
  petId: number;
  petName: string;
  visitDate: string;
  description: string;
  traceId?: string;
}

export interface NotificationList {
  retentionMinutes: number;
  notifications: Notification[];
}
