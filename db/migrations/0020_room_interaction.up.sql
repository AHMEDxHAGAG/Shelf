-- One current pose and short-lived speech bubble per existing presence lease.
ALTER TABLE shelf.presence_leases
  ADD COLUMN pose jsonb,
  ADD COLUMN message text CHECK (char_length(message) BETWEEN 1 AND 160),
  ADD COLUMN message_at timestamptz;
