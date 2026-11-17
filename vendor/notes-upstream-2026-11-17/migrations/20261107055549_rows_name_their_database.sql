-- A row names its database (`database_id`): a window reads a database's
-- rows only while the database is open, so each row says whose it is where
-- a query can find it. Each set is read once (`IN`), so the statement costs
-- the pages and paragraphs there are, not their product.
UPDATE pages
SET data = json_set(data, '$.database_id', json_extract(data, '$.parent_id'))
WHERE (space_id, json_extract(data, '$.parent_id')) IN (
  SELECT space_id, id FROM pages WHERE json_extract(data, '$.kind') = 'database'
);

-- A row with anything in it is `listed`, as the page list shows it under its
-- database: an icon, a cover, a page under it not in the trash, or a body
-- that holds a paragraph of another kind than words, or any words.
UPDATE pages
SET data = json_set(data, '$.listed', json('true'))
WHERE json_extract(data, '$.database_id') IS NOT NULL
  AND (
    coalesce(json_extract(data, '$.icon'), '') <> ''
    OR json_extract(data, '$.cover') IS NOT NULL
    OR json_extract(data, '$.cover_image') IS NOT NULL
    OR (space_id, id) IN (
      SELECT space_id, json_extract(data, '$.parent_id') FROM pages
      WHERE coalesce(json_extract(data, '$.archived'), 0) = 0
    )
    OR (space_id, id) IN (
      SELECT space_id, json_extract(data, '$.page') FROM blocks AS line
      WHERE json_extract(data, '$.kind') <> 'text'
         OR EXISTS (
           SELECT 1 FROM json_each(line.data, '$.content') AS run
           WHERE json_extract(run.value, '$.embed') IS NOT NULL
              OR length(coalesce(json_extract(run.value, '$.text'), '')) > 0
         )
    )
  );
