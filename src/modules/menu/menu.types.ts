export interface MenuItem {
  id: number;
  tenant_id: number;
  name: string;
  description: string | null;
  price: number;
  category: string | null;
  available: boolean;
  created_at: Date;
}

export interface CreateMenuItemInput {
  name: string;
  description?: string;
  price: number;
  category?: string;
  available?: boolean;
}

export interface UpdateMenuItemInput {
  name?: string;
  description?: string;
  price?: number;
  category?: string;
  available?: boolean;
}
