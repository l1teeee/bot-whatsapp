export interface ReservationExtraction {
  reserved_at: string | null;
  party_size: number | null;
  customer_name: string | null;
  special_requests: string | null;
}

export interface OpenAiChatMessage {
  role: 'system' | 'user';
  content: string;
}
