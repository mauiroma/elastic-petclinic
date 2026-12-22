/** An invoice from the billing service (Python), one per visit. */
export interface Invoice {
  id: number;
  visitId: number;
  petId: number;
  petName: string;
  ownerName: string;
  vetId: number;
  vetName: string;
  visitDate: string;
  description: string;
  rule: string;
  amount: number;
  currency: string;
  status: 'issued' | 'paid';
  issuedAt: string;
  paidAt: string;
}

export interface VetSummary {
  vetId: number;
  vetName: string;
  invoices: number;
  issued: number;
  paid: number;
  outstanding: number;
}
