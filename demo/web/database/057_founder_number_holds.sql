-- Holds are not memberships. If a number is already in use, stop for
-- reconciliation instead of renumbering an issued pass.
CREATE FUNCTION founder_number_held(slot integer) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT slot BETWEEN 1 AND 74 OR slot IN (555, 777)
$$;

ALTER TABLE founding_members ADD CONSTRAINT founding_public_numbers
  CHECK (campaign_key <> 'FOUNDING_1000' OR NOT founder_number_held(founder_number));

-- Do not change the immutable predicate in place. To release or assign holds,
-- replace the constraint and function together in a reviewed migration.
CREATE FUNCTION founder_public_slots(campaign text, max_slot integer)
RETURNS TABLE(slot integer) LANGUAGE sql STABLE SECURITY INVOKER AS $$
  SELECT n FROM generate_series(1, least(max_slot, 1000)) AS numbers(n)
  WHERE (campaign <> 'FOUNDING_1000' OR NOT founder_number_held(n))
    AND NOT EXISTS (
      SELECT 1 FROM founding_members m
      WHERE m.campaign_key = campaign AND m.founder_number = n
    )
$$;
