-- ============================================================================
-- DonateConnect: Backward-compatible migration for Two-Leg Delivery Stages
-- Target: PostgreSQL (Production)
-- Purpose: Extend deliveries.status CHECK constraint (if present) in the
--          current schema to allow ARRIVED_AT_DONOR and ARRIVED_AT_NGO stages
--          alongside all existing DeliveryStatus enum values.
--          No column additions or destructive changes are required.
-- ============================================================================

DO $$
DECLARE
    constraint_rec RECORD;
BEGIN
    IF to_regclass(format('%I.deliveries', current_schema())) IS NULL THEN
        RAISE NOTICE 'Table %.deliveries does not exist; skipping status CHECK patch.', current_schema();
        RETURN;
    END IF;

    -- Inspect and drop only CHECK constraints referencing the status column
    -- on deliveries in the current schema (avoids touching other schemas).
    FOR constraint_rec IN
        SELECT c.conname
        FROM pg_constraint c
        JOIN pg_class t ON c.conrelid = t.oid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = current_schema()
          AND t.relname = 'deliveries'
          AND c.contype = 'c'
          AND pg_get_constraintdef(c.oid) ~* '\mstatus\M'
    LOOP
        EXECUTE format('ALTER TABLE %I.deliveries DROP CONSTRAINT %I', current_schema(), constraint_rec.conname);
    END LOOP;

    -- Recreate constraint allowing all current DeliveryStatus enum values.
    -- Use NOT VALID + VALIDATE CONSTRAINT to avoid holding an exclusive write
    -- lock while scanning existing rows on large tables.
    EXECUTE format(
        'ALTER TABLE %I.deliveries ADD CONSTRAINT deliveries_status_check CHECK (status IN (%L, %L, %L, %L, %L, %L, %L, %L)) NOT VALID',
        current_schema(),
        'ASSIGNED',
        'ACCEPTED_BY_VOLUNTEER',
        'EN_ROUTE_TO_PICKUP',
        'ARRIVED_AT_DONOR',
        'PICKED_UP',
        'EN_ROUTE_TO_NGO',
        'ARRIVED_AT_NGO',
        'DELIVERED'
    );

    EXECUTE format('ALTER TABLE %I.deliveries VALIDATE CONSTRAINT deliveries_status_check', current_schema());
END $$;
