-- Pausing a store on Uber Eats needs a permission the saved access tokens don't have (eats.store.status.write). They last 30
-- days, so this makes the next call to Uber ask for new ones.
update public.uber_connection set token_expires_at = null;
