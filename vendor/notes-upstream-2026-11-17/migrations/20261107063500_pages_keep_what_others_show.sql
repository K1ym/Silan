-- A window reads only the paragraphs of the pages it shows, so what other
-- pages show of a page is kept on records (spec/notes-scale, decision 8).

-- A paragraph names the pages its words link to, each once.
UPDATE blocks
SET data = json_set(data, '$.links', json((
  SELECT json_group_array(target) FROM (
    SELECT DISTINCT json_extract(run.value, '$.embed.mention.page_id') AS target
    FROM json_each(blocks.data, '$.content') AS run
    WHERE json_extract(run.value, '$.embed.mention.kind') = 'page'
      AND json_extract(run.value, '$.embed.mention.page_id') IS NOT NULL
  )
)))
WHERE EXISTS (
  SELECT 1 FROM json_each(blocks.data, '$.content') AS run
  WHERE json_extract(run.value, '$.embed.mention.kind') = 'page'
);

-- A row's paragraph names the row's database (set on the rows by the
-- migration before), so a database's paragraphs are read at once.
UPDATE blocks
SET data = json_set(blocks.data, '$.database_id', row.database_id)
FROM (
  SELECT space_id, id, json_extract(data, '$.database_id') AS database_id
  FROM pages WHERE json_extract(data, '$.database_id') IS NOT NULL
) AS row
WHERE row.space_id = blocks.space_id AND row.id = json_extract(blocks.data, '$.page');

-- A page's first lines: the words of its top-level paragraphs in order, the
-- first its name while it has none of its own (cut at 80, as the window cuts
-- it), the first four a card's preview. The lines are read once.
WITH lines AS MATERIALIZED (
  SELECT space_id, page, words, row_number() OVER (PARTITION BY space_id, page ORDER BY place) AS n
  FROM (
    SELECT space_id, json_extract(data, '$.page') AS page, CAST(json_extract(data, '$.order') AS REAL) AS place,
      trim((SELECT group_concat(json_extract(run.value, '$.text'), '') FROM json_each(blocks.data, '$.content') AS run
            WHERE json_extract(run.value, '$.text') IS NOT NULL)) AS words
    FROM blocks
    WHERE json_extract(data, '$.parent_id') IS NULL
  )
  WHERE words <> ''
),
firsts AS MATERIALIZED (
  SELECT space_id, page,
    CASE WHEN instr(words, char(10)) > 0 THEN trim(substr(words, 1, instr(words, char(10)) - 1)) ELSE words END AS line
  FROM lines WHERE n = 1
),
previews AS MATERIALIZED (
  SELECT space_id, page, json_group_array(words) AS preview
  FROM (SELECT space_id, page, words FROM lines WHERE n <= 4 ORDER BY space_id, page, n)
  GROUP BY space_id, page
)
UPDATE pages
SET data = json_set(data,
  '$.first_line', (
    SELECT CASE WHEN length(line) > 80 THEN rtrim(substr(line, 1, 79)) || '…' ELSE line END
    FROM firsts WHERE firsts.space_id = pages.space_id AND firsts.page = pages.id
  ),
  '$.preview', json((SELECT preview FROM previews WHERE previews.space_id = pages.space_id AND previews.page = pages.id))
)
WHERE (space_id, id) IN (SELECT space_id, page FROM firsts);

-- A page something links to from outside where it lives — a paragraph of a
-- page not in the trash, neither the page itself nor its parent — wears the
-- page list's link mark. The pages in the trash and every page's parent are
-- each read once.
UPDATE pages
SET data = json_set(data, '$.linked', json('true'))
WHERE (space_id, id) IN (
  SELECT line.space_id, link.value
  FROM blocks AS line, json_each(line.data, '$.links') AS link
  WHERE link.value <> json_extract(line.data, '$.page')
    AND (line.space_id, json_extract(line.data, '$.page')) NOT IN (
      SELECT space_id, id FROM pages WHERE coalesce(json_extract(data, '$.archived'), 0) <> 0
    )
    AND (line.space_id, link.value, json_extract(line.data, '$.page')) NOT IN (
      SELECT space_id, id, json_extract(data, '$.parent_id') FROM pages WHERE json_extract(data, '$.parent_id') IS NOT NULL
    )
);
