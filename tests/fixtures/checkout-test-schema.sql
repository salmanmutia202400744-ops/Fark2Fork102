-- A minimal disposable test schema inferred from application SQL.
-- It is for isolated tests and should never be applied to a merchant database.
DO $roles$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
END
$roles$;
CREATE TABLE public.users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), first_name text, last_name text, email text UNIQUE,
    password_hash text, phone text, role text, is_active boolean DEFAULT true, is_verified boolean DEFAULT false,
    created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
CREATE TABLE public.refresh_tokens(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid REFERENCES public.users(id),
    token_hash text NOT NULL UNIQUE, expires_at timestamptz NOT NULL, revoked_at timestamptz);
CREATE TABLE public.categories(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, description text, parent_id uuid);
CREATE TABLE public.seller_profiles(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, store_name text,
    description text, business_address text, verification_status text NOT NULL,
    created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
CREATE TABLE public.products(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), seller_id uuid NOT NULL REFERENCES public.seller_profiles(id), category_id uuid,
    name text NOT NULL, description text, price numeric(16,2) NOT NULL, stock_quantity integer NOT NULL, unit text NOT NULL,
    status text NOT NULL, origin text, harvest_date date, expiry_date date, is_organic boolean DEFAULT false,
    minimum_order_quantity integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.product_images(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), product_id uuid, image_url text, is_primary boolean, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.addresses(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL);
CREATE TABLE public.carts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL UNIQUE);
CREATE TABLE public.cart_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), cart_id uuid NOT NULL REFERENCES public.carts(id), product_id uuid NOT NULL REFERENCES public.products(id), quantity integer NOT NULL);
CREATE TABLE public.orders(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_number text NOT NULL UNIQUE, customer_id uuid NOT NULL,
    address_id uuid NOT NULL REFERENCES public.addresses(id), subtotal numeric(16,2) NOT NULL, discount_amount numeric(16,2) NOT NULL,
    delivery_fee numeric(16,2) NOT NULL, total_amount numeric(16,2) NOT NULL, status text NOT NULL, idempotency_key text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(customer_id,idempotency_key)
);
CREATE TABLE public.seller_orders(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL REFERENCES public.orders(id), seller_id uuid NOT NULL,
    subtotal numeric(16,2) NOT NULL, delivery_fee numeric(16,2) NOT NULL, total_amount numeric(16,2) NOT NULL, status text NOT NULL DEFAULT 'PENDING'
);
CREATE TABLE public.order_items(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), seller_order_id uuid NOT NULL REFERENCES public.seller_orders(id),
    product_id uuid NOT NULL, product_name text NOT NULL, unit text NOT NULL, quantity integer NOT NULL,
    unit_price numeric(16,2) NOT NULL, subtotal numeric(16,2) NOT NULL
);
CREATE TABLE public.inventory_reservations(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL, product_id uuid NOT NULL,
    quantity integer NOT NULL, status text NOT NULL, expires_at timestamptz NOT NULL
);
CREATE TABLE public.inventory_transactions(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), product_id uuid NOT NULL, user_id uuid, transaction_type text NOT NULL,
    quantity integer NOT NULL, previous_quantity integer NOT NULL, new_quantity integer NOT NULL, reference_id uuid NOT NULL, notes text
);
CREATE TABLE public.payments(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL, amount numeric(16,2) NOT NULL, status text NOT NULL, payment_method text NOT NULL
);
