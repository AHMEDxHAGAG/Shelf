-- Keep the recorded owner and preserve every other member's library and invite flags.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM shelf.drive_spaces d JOIN shelf.spaces s ON s.id=d.space_id
             WHERE d.owner_id<>s.owner_witness) THEN
    RAISE EXCEPTION 'Resolve Drive ownership mismatch before upgrading';
  END IF;
END $$;

WITH changed AS (
  UPDATE shelf.members m SET is_owner=false, version=m.version+1
    FROM shelf.spaces s WHERE s.id=m.space_id AND m.is_owner AND m.user_id<>s.owner_witness
    RETURNING m.space_id
)
UPDATE shelf.spaces SET revision=revision+1 WHERE id IN (SELECT space_id FROM changed);

-- Drain deferred owner-witness checks before indexing populated spaces.
SET CONSTRAINTS ALL IMMEDIATE;
CREATE UNIQUE INDEX one_space_owner ON shelf.members(space_id) WHERE is_owner;
SET CONSTRAINTS ALL DEFERRED;

-- A named member must consent before a Drive-backed transfer. The original
-- connection stays live until all copies have been verified.
CREATE TABLE shelf.drive_transfers (
  space_id uuid PRIMARY KEY REFERENCES shelf.spaces ON DELETE CASCADE,
  id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  target_id text NOT NULL,
  target_version bigint NOT NULL,
  previous_action text NOT NULL CHECK(previous_action IN ('reader','leave')),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours',
  google_id text, folder_id text, credential bytea,
  FOREIGN KEY (space_id,target_id) REFERENCES shelf.members(space_id,user_id) ON DELETE CASCADE
);
CREATE TABLE shelf.drive_copies (
  transfer_id uuid NOT NULL REFERENCES shelf.drive_transfers(id) ON DELETE CASCADE,
  pdf_id uuid NOT NULL REFERENCES shelf.edition_pdfs(id) ON DELETE CASCADE,
  original_etag text NOT NULL,
  file_id text NOT NULL UNIQUE,
  verified boolean NOT NULL DEFAULT false,
  PRIMARY KEY(transfer_id,pdf_id)
);
