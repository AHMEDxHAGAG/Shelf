-- Separate from private rooms, invitations, Drive and member seats.
CREATE TABLE shelf.public_libraries (
  slug text PRIMARY KEY CHECK (slug = 'midnight-shelf'),
  visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('private','public')),
  owner_a text NOT NULL REFERENCES shelf.profiles(id),
  owner_b text NOT NULL REFERENCES shelf.profiles(id),
  CHECK (owner_a < owner_b),
  name text NOT NULL DEFAULT 'Midnight Shelf',
  version bigint NOT NULL DEFAULT 1,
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

CREATE FUNCTION shelf.set_library_visibility(library text, principal text, setting text)
RETURNS boolean LANGUAGE sql SECURITY INVOKER SET search_path = pg_catalog AS $$
  WITH changed AS (
    UPDATE shelf.public_libraries SET visibility = setting
    WHERE slug = library AND principal IN (owner_a, owner_b)
    RETURNING slug
  ) SELECT EXISTS (SELECT FROM changed)
$$;
REVOKE ALL ON FUNCTION shelf.set_library_visibility(text,text,text) FROM PUBLIC;

-- Personal data never joins the catalog or private room tables.
CREATE TABLE shelf.library_reading (
  user_id text NOT NULL REFERENCES shelf.profiles(id) ON DELETE CASCADE,
  resource text NOT NULL CHECK (length(resource) BETWEEN 1 AND 120),
  version bigint NOT NULL DEFAULT 1,
  data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  PRIMARY KEY (user_id, resource)
);
REVOKE ALL ON shelf.library_reading FROM PUBLIC;
