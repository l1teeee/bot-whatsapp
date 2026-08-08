export type ReservationStatus = 'pending' | 'confirmed' | 'seated' | 'completed' | 'cancelled' | 'no_show';

export const RESERVATION_STATUS_TRANSITIONS: Record<ReservationStatus, ReservationStatus[]> = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['seated', 'cancelled', 'no_show'],
  seated: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
  no_show: [],
};

export interface Reservation {
  id: number;
  tenant_id: number;
  phone_number: string | null;
  customer_name: string;
  party_size: number;
  reserved_at: Date;
  status: ReservationStatus;
  notes: string | null;
  source: 'whatsapp' | 'dashboard';
  google_event_id: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface ReservationLog {
  id: number;
  tenant_id: number;
  reservation_id: number;
  status_change: string;
  notes: string | null;
  changed_at: Date;
}

export interface CreateReservationInput {
  phone_number?: string;
  customer_name: string;
  party_size: number;
  reserved_at: Date;
  source: 'whatsapp' | 'dashboard';
  notes?: string;
}

export interface UpdateReservationInput {
  customer_name?: string;
  party_size?: number;
  reserved_at?: Date;
  notes?: string | null;
}

export interface UpdateReservationStatusInput {
  status: ReservationStatus;
  notes?: string;
}

export interface ListReservationsQuery {
  status?: ReservationStatus;
  phone_number?: string;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}

export interface ReservationWithLogs extends Reservation {
  logs: ReservationLog[];
}
