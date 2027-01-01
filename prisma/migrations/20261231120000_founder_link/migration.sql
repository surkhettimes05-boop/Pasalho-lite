-- Website allocates slots. No retroactive commission on manual code assignments.
CREATE TABLE "FounderLink" (
  slot integer PRIMARY KEY CHECK (slot BETWEEN 1 AND 1000),
  customer text UNIQUE NOT NULL REFERENCES "Customer"(id),
  creator text REFERENCES "Creator"(id),
  joined timestamp(3) NOT NULL
);
CREATE TRIGGER founder_link_fixed BEFORE UPDATE OR DELETE ON "FounderLink"
FOR EACH ROW EXECUTE FUNCTION prevent_creator_commission_change();
