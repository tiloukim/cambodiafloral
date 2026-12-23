-- Why a PayPal payment didn't go through
-- Run this in the Supabase SQL editor.
--
-- Orders are created as 'pending' when the customer clicks the PayPal button,
-- and only become 'confirmed' once PayPal captures the money. Without these
-- columns a stuck pending order says nothing about what happened. They record
-- the PayPal order we opened and the last thing that went wrong with it.

alter table cf_orders add column if not exists paypal_order_id    text;        -- PayPal order created for this attempt
alter table cf_orders add column if not exists payment_error      text;        -- last failure: cancelled, declined, PayPal error...
alter table cf_orders add column if not exists payment_error_at   timestamptz; -- when it happened

comment on column cf_orders.paypal_order_id  is 'PayPal order id from /v2/checkout/orders (look it up in the PayPal dashboard)';
comment on column cf_orders.payment_error    is 'Last payment failure reason, e.g. "cancelled by customer" or "INSTRUMENT_DECLINED"';
comment on column cf_orders.payment_error_at is 'When payment_error was recorded';
