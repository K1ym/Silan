-- A card stands among a line's words, as a picture does: each card paragraph
-- becomes a text line whose words are its card, its width going with it.
UPDATE blocks
SET data = json_set(
  json_remove(data, '$.embed', '$.width'),
  '$.kind', 'text',
  '$.content', json_array(json_object('embed', json_object('mention',
    CASE WHEN json_extract(data, '$.width') IS NULL
      THEN json_object('kind', 'card', 'embed', json(json_extract(data, '$.embed')))
      ELSE json_object('kind', 'card', 'embed', json(json_extract(data, '$.embed')), 'width', json_extract(data, '$.width'))
    END)))
)
WHERE json_extract(data, '$.kind') = 'embed' AND json_extract(data, '$.embed') IS NOT NULL;

-- One with no card, which no client writes, is an empty line.
UPDATE blocks
SET data = json_set(json_remove(data, '$.embed', '$.width'), '$.kind', 'text', '$.content', json('[]'))
WHERE json_extract(data, '$.kind') = 'embed';

-- A group is a block of its page, no longer a page of its own: each page
-- shown in place in the page it lives in (a line there holding nothing but
-- a link to it, shown and not locked) becomes a group on that line, its
-- lines the page's, and the page goes.
--
-- First each such page is marked with the line that shows it (the first,
-- where several do), so the statements after can find it once that line is
-- a group.
WITH shown(space_id, page_id, line_id, line_order, record_id) AS (
  SELECT line.space_id, page.id, json_extract(line.data, '$.id'), json_extract(line.data, '$.order'), line.id
  FROM blocks AS line
  JOIN pages AS page
    ON page.space_id = line.space_id
   AND json_extract(page.data, '$.parent_id') = json_extract(line.data, '$.page')
  WHERE json_extract(page.data, '$.kind') = 'document'
    AND coalesce(json_extract(page.data, '$.archived'), 0) = 0
    AND json_extract(line.data, '$.kind') = 'text'
    AND (SELECT count(*) FROM json_each(line.data, '$.content') AS run
         WHERE json_extract(run.value, '$.embed') IS NOT NULL) = 1
    AND EXISTS (SELECT 1 FROM json_each(line.data, '$.content') AS run
         WHERE json_extract(run.value, '$.embed.mention.kind') = 'page'
           AND json_extract(run.value, '$.embed.mention.page_id') = page.id
           AND json_extract(run.value, '$.embed.mention.expanded') = 1
           AND coalesce(json_extract(run.value, '$.embed.mention.locked'), 0) = 0)
    AND (SELECT coalesce(trim(group_concat(json_extract(run.value, '$.text'), '')), '')
         FROM json_each(line.data, '$.content') AS run
         WHERE json_extract(run.value, '$.embed') IS NULL) = ''
), first(space_id, page_id, line_id) AS (
  SELECT space_id, page_id, line_id FROM shown AS one
  WHERE NOT EXISTS (
    SELECT 1 FROM shown AS other
    WHERE other.space_id = one.space_id AND other.page_id = one.page_id
      AND (other.line_order < one.line_order OR (other.line_order = one.line_order AND other.record_id < one.record_id))
  )
)
UPDATE pages
SET data = json_set(pages.data, '$.__group_line', first.line_id)
FROM first
WHERE first.space_id = pages.space_id AND first.page_id = pages.id;

-- The line becomes the group: its name and icon the page's.
UPDATE blocks
SET data = (
  SELECT json_set(
    json_remove(blocks.data, '$.name', '$.icon', '$.color'),
    '$.kind', 'group',
    '$.content', json('[]'),
    '$.name', nullif(substr(trim(coalesce((
      SELECT group_concat(json_extract(run.value, '$.text'), '')
      FROM json_each(page.data, '$.title_content') AS run
    ), '')), 1, 120), ''),
    '$.icon', nullif(json_extract(page.data, '$.icon'), '')
  )
  FROM pages AS page
  WHERE page.space_id = blocks.space_id
    AND json_extract(page.data, '$.__group_line') = json_extract(blocks.data, '$.id')
    AND json_extract(page.data, '$.parent_id') = json_extract(blocks.data, '$.page')
)
WHERE EXISTS (
  SELECT 1 FROM pages AS page
  WHERE page.space_id = blocks.space_id
    AND json_extract(page.data, '$.__group_line') = json_extract(blocks.data, '$.id')
    AND json_extract(page.data, '$.parent_id') = json_extract(blocks.data, '$.page')
);

-- A nameless group or one with no icon keeps neither.
UPDATE blocks SET data = json_remove(data, '$.name') WHERE json_extract(data, '$.kind') = 'group' AND json_type(data, '$.name') = 'null';
UPDATE blocks SET data = json_remove(data, '$.icon') WHERE json_extract(data, '$.kind') = 'group' AND json_type(data, '$.icon') = 'null';

-- The page's own top lines go under its group.
UPDATE blocks
SET data = json_set(data, '$.parent_id', (
  SELECT json_extract(page.data, '$.__group_line') FROM pages AS page
  WHERE page.space_id = blocks.space_id AND page.id = json_extract(blocks.data, '$.page')
))
WHERE json_extract(data, '$.parent_id') IS NULL
  AND EXISTS (
    SELECT 1 FROM pages AS page
    WHERE page.space_id = blocks.space_id AND page.id = json_extract(blocks.data, '$.page')
      AND json_extract(page.data, '$.__group_line') IS NOT NULL
  );

-- Every line of a marked page moves to the page that holds it now: the
-- nearest page above it that is not marked itself (a group in a group
-- lands in the same page). A paragraph's record id names its page.
WITH RECURSIVE marked(space_id, id, host) AS (
  SELECT space_id, id, json_extract(data, '$.parent_id') FROM pages
  WHERE json_extract(data, '$.__group_line') IS NOT NULL
), up(space_id, id, host, depth) AS (
  SELECT space_id, id, host, 0 FROM marked
  UNION ALL
  SELECT up.space_id, up.id, marked.host, up.depth + 1 FROM up
  JOIN marked ON marked.space_id = up.space_id AND marked.id = up.host
  WHERE up.depth < 64
), holder(space_id, id, host) AS (
  SELECT space_id, id, host FROM up
  WHERE NOT EXISTS (SELECT 1 FROM marked WHERE marked.space_id = up.space_id AND marked.id = up.host)
)
UPDATE blocks
SET id = length(holder.host) || '_' || holder.host || '_' || json_extract(blocks.data, '$.id'),
    data = json_set(blocks.data, '$.page', holder.host)
FROM holder
WHERE holder.space_id = blocks.space_id AND holder.id = json_extract(blocks.data, '$.page');

-- A marked page's sub-pages, in its trash too, move to that page.
WITH RECURSIVE marked(space_id, id, host) AS (
  SELECT space_id, id, json_extract(data, '$.parent_id') FROM pages
  WHERE json_extract(data, '$.__group_line') IS NOT NULL
), up(space_id, id, host, depth) AS (
  SELECT space_id, id, host, 0 FROM marked
  UNION ALL
  SELECT up.space_id, up.id, marked.host, up.depth + 1 FROM up
  JOIN marked ON marked.space_id = up.space_id AND marked.id = up.host
  WHERE up.depth < 64
), holder(space_id, id, host) AS (
  SELECT space_id, id, host FROM up
  WHERE NOT EXISTS (SELECT 1 FROM marked WHERE marked.space_id = up.space_id AND marked.id = up.host)
)
UPDATE pages
SET data = json_set(pages.data, '$.parent_id', holder.host)
FROM holder
WHERE holder.space_id = pages.space_id
  AND holder.id = json_extract(pages.data, '$.parent_id')
  AND json_extract(pages.data, '$.__group_line') IS NULL;

-- A marked page's history goes with it, and so does the page.
DELETE FROM versions
WHERE EXISTS (
  SELECT 1 FROM pages AS page
  WHERE page.space_id = versions.space_id AND page.id = json_extract(versions.data, '$.page')
    AND json_extract(page.data, '$.__group_line') IS NOT NULL
);
DELETE FROM pages WHERE json_extract(data, '$.__group_line') IS NOT NULL;
