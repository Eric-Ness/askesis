-- Askesis moved from akesisapp.com to askesisapp.org. Each push subscription remembers the address it was
-- made on, so one made on the new address can replace the same device's old one. NULL means the old address.
ALTER TABLE push_subscriptions ADD COLUMN origin TEXT;
