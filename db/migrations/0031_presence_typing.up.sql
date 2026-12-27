-- Ephemeral typing indicator timestamp per presence lease (no typed content stored).
ALTER TABLE shelf.presence_leases
  ADD COLUMN typing_at timestamptz;
