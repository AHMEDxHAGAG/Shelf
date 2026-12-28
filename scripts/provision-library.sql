-- Run inside a transaction with three bound parameters. Only supply the
-- reviewed release manifest and verified profile IDs. No private data lookup
-- is needed by the reader. Return zero rows on any conflict or mismatch.
WITH input AS (
  SELECT LEAST($1::text,$2::text) AS a, GREATEST($1::text,$2::text) AS b,
         $3::jsonb AS books
), valid AS (
  SELECT * FROM input
  WHERE a <> b AND $1 IS NOT NULL AND $2 IS NOT NULL
    AND EXISTS (SELECT FROM shelf.profiles WHERE id=$1 AND lower(display_name)='mostafa mahmoud')
    AND EXISTS (SELECT FROM shelf.profiles WHERE id=$2 AND lower(display_name)='ahmed hagag')
    AND jsonb_array_length(books)>0
    AND NOT EXISTS (
      SELECT FROM jsonb_array_elements(books) e
      WHERE NOT (e ?& ARRAY['title','author','publisher','license','evidence','source','subject'])
        OR jsonb_typeof(e) <> 'object'
        OR (e - ARRAY['title','author','publisher','license','evidence','source','subject','description','chapters','art','size','format']) <> '{}'::jsonb
        OR coalesce(e->>'source','') !~ '^https://(raw\.githubusercontent\.com/standardebooks/|media\.githubusercontent\.com/media/sarabander/sicp-pdf/|assets\.openstax\.org/oscms-prodcms/media/documents/|leanprover-community\.github\.io/mathematics_in_lean/)'
        OR coalesce(e->>'evidence','') !~ '^https://'
        OR coalesce(e->>'license','') !~ '^(CC BY|US public domain)'
    )
)
INSERT INTO shelf.public_libraries AS target (slug,owner_a,owner_b,catalog)
SELECT 'midnight-shelf',a,b,books FROM valid
ON CONFLICT (slug) DO UPDATE SET catalog = target.catalog
WHERE target.owner_a=EXCLUDED.owner_a AND target.owner_b=EXCLUDED.owner_b
  AND target.catalog=EXCLUDED.catalog
RETURNING slug,visibility,jsonb_array_length(catalog) AS editions;
