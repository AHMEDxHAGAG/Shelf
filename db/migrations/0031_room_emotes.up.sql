-- Ephemeral room avatar emotes and per-lease opt-out for targeted effects (bonks).
ALTER TABLE shelf.presence_leases
  ADD COLUMN emote jsonb,
  ADD COLUMN emote_at timestamptz,
  ADD COLUMN block_targeted_emotes boolean NOT NULL DEFAULT false;
