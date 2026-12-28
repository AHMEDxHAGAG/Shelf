-- Separate from private rooms, invitations, Drive and member seats.
CREATE TABLE shelf.public_libraries (
  slug text PRIMARY KEY CHECK (slug = 'midnight-shelf'),
  visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','public')),
  owner_a text NOT NULL REFERENCES shelf.profiles(id),
  owner_b text NOT NULL REFERENCES shelf.profiles(id),
  CHECK (owner_a < owner_b),
  catalog jsonb NOT NULL CHECK (jsonb_typeof(catalog) = 'array' AND jsonb_array_length(catalog) > 0)
);
REVOKE ALL ON shelf.public_libraries FROM PUBLIC;

-- The two columns are an unordered pair stored in canonical order. No primary
-- owner, invitation, member row or implicit administrator is involved.
CREATE VIEW shelf.public_library_owners AS
  SELECT slug, owner_a AS user_id FROM shelf.public_libraries
  UNION ALL
  SELECT slug, owner_b AS user_id FROM shelf.public_libraries;
REVOKE ALL ON shelf.public_library_owners FROM PUBLIC;

-- Only the trusted backend can supply a verified session principal.
-- Visibility is metadata for release tooling. No visitor-facing write route.
CREATE FUNCTION shelf.set_library_visibility(library text, principal text, setting text)
RETURNS boolean LANGUAGE sql SECURITY INVOKER SET search_path = pg_catalog AS $$
  WITH changed AS (
    UPDATE shelf.public_libraries SET visibility = setting
    WHERE slug = library AND principal IN (owner_a, owner_b)
    RETURNING slug
  ) SELECT EXISTS (SELECT FROM changed)
$$;
REVOKE ALL ON FUNCTION shelf.set_library_visibility(text,text,text) FROM PUBLIC;
