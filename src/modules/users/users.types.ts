export interface User {
  id: number;
  phone_number: string;
  restaurant_name: string;
  created_at: Date;
  updated_at: Date;
}

export interface UpsertUserInput {
  phone_number: string;
  restaurant_name: string;
}
